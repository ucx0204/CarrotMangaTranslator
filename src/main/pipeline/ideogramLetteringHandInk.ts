import type { PNG } from "pngjs";
import type { SoundInk } from "./ideogramLetteringSoundInk";
import { printSoundInk } from "./ideogramLetteringSoundInk";
import { checkedPen, soundPressure } from "./ideogramLetteringSoundPen";
import type {
  SoundComposition,
  SoundCell,
} from "./ideogramLetteringSoundLayout";
import {
  clearedPoints,
  soundExtent,
  soundClusters,
} from "./ideogramLetteringSoundClusters";

type Field = NonNullable<ReturnType<typeof clearedPoints>>;
type Size = { width: number; height: number };

function clamp(x: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, x));
}

// Measure the width of the ink which was actually lifted off the page.
// Constant felt-tip strokes and a pointed brush leave different ratios
// between the lower and upper parts of their width histograms.
export function penFor(field: Field, text: string, angle: number) {
  const tone = clamp(field.pen * Math.sqrt(text.length) * 180, 6.5, 16);
  const brisk = clamp((0.45 - field.uniformity) / 0.19, 0, 1);
  return checkedPen(
    text,
    {
      thickness: tone,
      round: 0.95 - brisk * 0.6,
      sharp: brisk * 0.46,
      lean: -angle * 0.45 - brisk * 0.047,
      tilt: angle * 0.26 - brisk * 0.078,
      bend: 0.35 + brisk * 0.42,
      taper: 0.13 + brisk * 0.64,
      rough: 0.055 + brisk * 0.24,
      dry: 0.06 + brisk * 0.07,
    },
    tone,
  );
}

function insetStroke(
  src: Size,
  box: ReturnType<typeof soundExtent>,
  angle: number,
  rim: number,
): SoundCell {
  const { width: W, height: H } = src;
  const a = clamp(box.w * 1.09, W * 0.56, W * 0.82);
  const b = clamp(box.h * 0.99, H * 0.53, H * 0.8);
  const width = Math.min(a, b * 1.3),
    height = Math.min(b, a * 1.35);
  const c = Math.abs(Math.cos(angle)),
    s = Math.abs(Math.sin(angle));
  const halfX = (width * c + height * s) / 2,
    halfY = (height * c + width * s) / 2;
  const scale = Math.min(1, (W * 0.48 - rim) / halfX, (H * 0.48 - rim) / halfY);
  const w = scale * width,
    h = scale * height;
  const dx = scale * halfX + rim + 1,
    dy = scale * halfY + rim + 1;
  const cx = clamp(box.x + box.w / 2, dx, W - dx);
  const cy = clamp(box.y + box.h / 2, dy, H - dy);
  return { x: cx - w / 2, y: cy - h / 2, w, h, angle };
}

function outlinedCells(src: PNG, field: Field, n: number, vertical: boolean) {
  const main = vertical ? src.height : src.width,
    short = vertical ? src.width : src.height;
  const slots = soundClusters(field.points, n, vertical, src);
  const pitch = (main * 0.87) / n;
  const cross = Math.min(short * 0.74, pitch * 1.25);
  const span = Math.min(pitch * 0.86, short * 1.12);
  return Array.from({ length: n }, (_, i) => {
    const box = slots?.[i];
    const center = box && (vertical ? box.x + box.w / 2 : box.y + box.h / 2);
    const at = main * 0.5 + (i - (n - 1) / 2) * pitch - span / 2;
    const start =
      short * 0.5 -
      cross / 2 +
      clamp((center ?? short / 2) - short * 0.5, -short * 0.086, short * 0.086);
    return vertical
      ? { x: start, y: at, w: cross, h: span }
      : { x: at, y: start, w: span, h: cross };
  });
}
export function pressureFace(pen: number) {
  if (pen < 0.043) return "nanum-brush-script";
  if (pen < 0.066) return "gaegu";
  if (pen < 0.1) return "kkubulim";
  if (pen < 0.14) return "griun-pol-sensibility";
  return "black-han-sans";
}

function press(field: Field, text: string, size: Size) {
  if (field.density < 0.026 || field.density > 0.28 || field.pen <= 0)
    return false;
  const b = soundExtent(field.points);
  if (b.w * b.h < size.width * size.height * field.density * 1.27) return false;
  if (field.outlined) return true;
  return text.length === 1 && (field.pen < 0.049 || field.uniformity >= 0.32);
}
function sample(
  src: PNG,
  clean: PNG,
  style: PNG,
  target: Size,
  styleClean?: PNG,
) {
  const fit = clearedPoints(src, clean, target);
  const field =
    style === src
      ? fit
      : styleClean && clearedPoints(style, styleClean, target);
  if (fit && field) return { fit, field };
}
export function handInk(
  ink: SoundInk,
  src: PNG,
  style: PNG,
  text: string,
  target: Size,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  if (ink.hollow || text.length > 3) return;
  const source = sample(src, clean, style, target, styleClean);
  if (!source || !press(source.field, text, style)) return;
  const { fit, field } = source;
  const vertical = text.length > 1 && target.height > target.width;
  const angle = clamp(-ink.stats.theta * 0.014, -0.48, 0.48);
  const pitch = Math.min(
    src.width / (vertical ? 1 : text.length),
    src.height / (vertical ? text.length : 1),
  );
  const rim = Math.min(
    pitch * 0.08,
    Math.max(ink.rim, field.outlined ? pitch * 0.071 : 0),
  );
  const cells =
    text.length === 1
      ? [insetStroke(src, soundExtent(fit.points), angle, rim)]
      : outlinedCells(src, fit, text.length, vertical);
  const shape = penFor(field, text, angle);
  return {
    cells,
    shape,
    keepText: true,
    fontFamily: field.pen < 0.049 ? "gaegu" : "jua",
    arrangement: vertical
      ? "one column, top to bottom"
      : "the same positions, left to right",
    display: (layer, model) =>
      printSoundInk(soundPressure(layer, model), {
        ...ink,
        rim: (rim * layer.width) / src.width,
      }),
  };
}
