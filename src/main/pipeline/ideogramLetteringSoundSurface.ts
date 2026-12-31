import type { PNG } from "pngjs";
import { keylineSound, insetSound } from "./ideogramLetteringSoundKeyline";
import {
  handDrawnSound,
  motionCells,
  raisedSoundCells,
  motionSound,
} from "./ideogramLetteringSoundMotion";
import { hatchFill, type Hatch } from "./ideogramLetteringHatching";
import { soundNib } from "./ideogramLetteringSoundNib";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  measureRelief,
  shadow,
  type Relief,
} from "./ideogramLetteringSoundRelief";
import {
  dryPrint,
  dryGrain,
  grainBrush,
  type Grain,
} from "./ideogramLetteringSoundGrain";
import { soundPressure } from "./ideogramLetteringSoundPen";
import { clearedPoints, soundExtent } from "./ideogramLetteringSoundClusters";
import {
  reviewedSoundInk,
  printSoundInk,
  type SoundInk,
} from "./ideogramLetteringSoundInk";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";

type Size = { width: number; height: number };
function surfaceInk(
  ink: SoundInk,
  cast: Relief | undefined,
  grain: Grain | undefined,
  unit: number,
  hatch?: Hatch,
) {
  return (layer: PNG, model?: PNG) => {
    const scale = layer.width / (model?.width ?? layer.width);
    const pen =
      (hatch
        ? Math.min(
            unit * (hatch.dots?.radius ? 0.033 : 0.038),
            hatch.line * 2.05,
          )
        : (cast?.pen ?? ink.pen)) * scale;
    const rim = Math.min(ink.rim, unit * 0.023) * scale;
    const printed = printSoundInk(soundPressure(layer, model), {
      ...ink,
      hollow: ink.hollow || !!hatch,
      pattern: hatch ? hatchFill(hatch, layer.width, scale) : undefined,
      pen,
      rim,
    });
    if (cast) return shadow(layer, printed, cast, scale * unit);
    return grain ? dryPrint(printed, layer, grain, model) : printed;
  };
}

function anchors(
  src: PNG,
  clean: PNG,
  target: Size,
  text: string,
  follow: boolean,
) {
  const n = text.length;
  const { width: w, height: h } = src;
  const field = clearedPoints(src, clean, target);
  const points = field?.points;
  const fit = points && soundExtent(points);
  const vertical = n > 1 && target.height > target.width * (n > 2 ? 1.1 : 1.29);
  if (follow && field) {
    const cells = motionCells(
      src,
      field,
      text,
      vertical,
      soundNib(src, clean, field),
      Math.min(w, h) * 0.042,
    );
    if (cells)
      return {
        cells,
        vertical,
        unit: Math.min(...cells.map((c) => Math.min(c.w, c.h))),
      };
  }
  return surfaceCells(src, n, vertical, fit);
}
function surfaceCells(
  { width: w, height: h }: Size,
  n: number,
  vertical: boolean,
  fit?: ReturnType<typeof soundExtent>,
) {
  const width = w * (n === 1 ? 0.74 : 0.87),
    height = h * (n === 1 ? 0.74 : 0.84);
  const slotW = width / (vertical ? 1 : n),
    slotH = height / (vertical ? n : 1);
  const a = Math.min(slotW * 0.88, slotH * 1.25),
    b = Math.min(slotH * 0.87, slotW * 1.29);
  const x = fit ? fit.x + fit.w / 2 : w / 2,
    y = fit ? fit.y + fit.h / 2 : h / 2;
  const cx = Math.max(width / 2, Math.min(w - width / 2, x));
  const cy = Math.max(height / 2, Math.min(h - height / 2, y));
  const cells = Array.from({ length: n }, (_, i) => {
    const offset = i - (n - 1) / 2;
    return {
      x: cx + (vertical ? 0 : offset * slotW) - a / 2,
      y: cy + (vertical ? offset * slotH : 0) - b / 2,
      w: a,
      h: b,
    };
  });
  return { cells, vertical, unit: Math.min(a, b) };
}

// Reserve the whole rotated silhouette plus the cast shadow, including
// when the rightmost cell sits close to the edge of the selection.
function raisedCells(
  cells: SoundCell[],
  src: Size,
  cast: Relief,
  angle: number,
  unit: number,
) {
  const c = Math.abs(Math.cos(angle)),
    s = Math.abs(Math.sin(angle));
  const extent = Math.max(1, Math.round(unit * 0.083));
  if (cells.length > 1) {
    const spaced = raisedSoundCells(
      src,
      cells,
      angle,
      extent * 1.38 + unit * 0.038,
    );
    if (spaced) return spaced;
  }
  const pad = (delta: number) =>
    Math.min(extent, Math.max(delta, 0)) + unit * 0.04;
  const left = pad(-cast.dx);
  const right = pad(cast.dx);
  const top = pad(-cast.dy);
  const bottom = pad(cast.dy);
  return cells.map((cell) => {
    const { w, h, x, y } = cell;
    const rw = c * w + s * h,
      rh = c * h + s * w;
    const scale = Math.min(
      1,
      (src.width - left - right) / rw,
      (src.height - top - bottom) / rh,
    );
    const cx = Math.max(
      left + (rw * scale) / 2,
      Math.min(src.width - right - (rw * scale) / 2, x + w / 2),
    );
    const cy = Math.max(
      top + (rh * scale) / 2,
      Math.min(src.height - bottom - (rh * scale) / 2, y + h / 2),
    );
    return {
      x: cx - (w * scale) / 2,
      y: cy - (h * scale) / 2,
      w: w * scale,
      h: h * scale,
      angle,
    };
  });
}
function finishFor(
  style: PNG,
  relief: ReturnType<typeof measureRelief>,
  ink: SoundInk,
): { hatch?: Hatch; cast?: Relief; grain?: Grain } | undefined {
  const hatch = relief.hatching();
  if (hatch) return { hatch };
  if (ink.hollow) {
    const cast = relief.result();
    return cast && { cast };
  }
  const grain = dryGrain(style);
  return grain && { grain };
}
function followPrint(
  { hatch, cast }: NonNullable<ReturnType<typeof finishFor>>,
  text: string,
) {
  return !!(hatch?.dots || hatch?.checker || (cast && text.length > 1));
}
function surfaceFace(hatch?: Hatch) {
  if (hatch?.checker) return "black-han-sans";
  if (hatch?.dots) return "dohyeon";
  return hatch ? "jua" : "dohyeon";
}
export function texturedSound(
  block: TranslationBlock,
  src: PNG,
  style: PNG,
  text: string,
  target: Size,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  if (!/^[가-힣]{1,4}[!?]?$/u.test(text)) return;
  const bordered = keylineSound(
    block,
    src,
    style,
    text,
    target,
    clean,
    styleClean,
  );
  if (bordered) return bordered;
  const relief = measureRelief(style, style === src ? clean : styleClean);
  const ink = reviewedSoundInk(
    block,
    style,
    target,
    relief.observe,
    relief.read,
  );
  if (!ink) return;
  if (ink.pattern)
    return motionSound(ink, src, style, text, target, clean, styleClean);
  if (ink.hollow) {
    const inset = insetSound(ink, src, style, text, target, clean, styleClean);
    if (inset) return inset;
  }
  const finish = finishFor(style, relief, ink);
  if (!finish)
    return handDrawnSound(ink, src, style, text, target, clean, styleClean);
  if (/[!?]$/u.test(text)) return;
  const { hatch, cast, grain } = finish;
  const { cells, vertical, unit } = anchors(
    src,
    clean,
    target,
    text,
    followPrint(finish, text),
  );
  if (grain) {
    const brush = motionSound(ink, src, style, text, target, clean, styleClean);
    if (brush)
      return { ...brush, display: surfaceInk(ink, cast, grain, unit, hatch) };
  }
  return surfacePlan({ cells, vertical, unit }, src, ink, text, finish);
}
function surfacePlan(
  { cells, vertical, unit }: ReturnType<typeof anchors>,
  src: PNG,
  ink: SoundInk,
  text: string,
  { hatch, cast, grain }: NonNullable<ReturnType<typeof finishFor>>,
): SoundComposition {
  const angle = Math.max(-0.12, Math.min(0.12, ink.stats.theta * 0.013));
  return {
    cells: cast ? raisedCells(cells, src, cast, angle, unit) : cells,
    keepText: true,
    arrangement: vertical
      ? "one upright column, top to bottom"
      : "the same positions, left to right",
    fontFamily: surfaceFace(hatch),
    shape: grain ? grainBrush(ink, text, grain) : undefined,
    display: surfaceInk(ink, cast, grain, unit, hatch),
  };
}
