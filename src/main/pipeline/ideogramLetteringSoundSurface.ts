import type { PNG } from "pngjs";
import { keylineSound, insetSound } from "./ideogramLetteringSoundKeyline";
import {
  handDrawnSound,
  motionCells,
  raisedSoundCells,
  motionSound,
} from "./ideogramLetteringSoundMotion";
import {
  measureHatching,
  hatchFill,
  type Hatch,
} from "./ideogramLetteringHatching";
import { soundNib } from "./ideogramLetteringSoundNib";
import type { TranslationBlock } from "../../shared/textTypes";
import { byte } from "./ideogramLetteringColors";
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
type Relief = { dx: number; dy: number; pen: number };
// Opposite faces of a broad white stroke reveal the direction and depth
// of its solid ink shadow. Ignore the contour of the surrounding page.
function measureEdge(mask: Uint8Array, i: number, step: number) {
  if (mask[i + step] !== 255 || mask[i - step] === 255) return 0;
  let n = 1;
  while (n < 64 && mask[i + n * step] === 255) n++;
  return n === 64 ? 0 : n - 1;
}
function median(counts: Uint32Array) {
  let half = counts.reduce((a, n) => a + n, 0) / 2;
  if (half < 10) return 0;
  let i = 0;
  while (half > 0) half -= counts[i++];
  return i - 1;
}
function castDepth(a: number, b: number) {
  if (!a || !b || Math.max(a, b) < Math.min(a, b) * 1.8 || Math.abs(a - b) < 3)
    return 0;
  return b - a;
}
// A connected bubble can form a white pocket with a thick black stroke.
// Verify that the sides of the pocket were actually part of the erasure.
function attachedArt(
  src: PNG,
  clean: PNG,
  q: Uint32Array,
  n: number,
  mask: Uint8Array,
) {
  const { width: w, data } = src;
  let replaced = 0,
    edges = 0;
  for (let i = 0; i < n; i++) {
    for (const d of [1, -1, w, -w]) {
      const at = q[i] + d;
      if (mask[at] !== 255) continue;
      edges++;
      const k = at * 4 + 1;
      if (
        clean.data[k] - data[k] > 42 ||
        clean.data[k + 4 * d] - data[k + 4 * d] > 42
      )
        replaced++;
    }
  }
  return replaced < edges * 0.64;
}

function measureRelief(src: PNG, clean?: PNG) {
  const { data, width: w } = src;
  const dirs = [-1, 1, -w, w],
    faces = dirs.map(() => new Uint32Array(64));
  // Sample each enclosed face during the existing paper/ink traversal.
  const hatching = measureHatching(src, clean);
  const observe = (
    mask: Uint8Array,
    q: Uint32Array,
    n: number,
  ): void | false => {
    hatching.observe(q, n);
    if (n < mask.length * 0.006) return;
    let bright = 0;
    for (let i = 0; i < n; i++) if (data[q[i] * 4 + 1] > 235) bright++;
    if (bright < n * 0.53) return;
    if (
      clean &&
      clean !== src &&
      n > mask.length * 0.021 &&
      attachedArt(src, clean, q, n, mask)
    )
      return false;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < 4; j++) {
        const t = measureEdge(mask, q[i], dirs[j]);
        if (t) faces[j][t]++;
      }
  };
  const result = (): Relief | undefined => {
    const [l, r, t, b] = faces.map(median);
    const dx = castDepth(l, r),
      dy = castDepth(t, b);
    if (!dx && !dy) return;
    return { dx, dy, pen: Math.max(1.5, Math.min(l, r, t, b)) };
  };
  return { observe, result, hatching: hatching.result };
}

function shadow(mask: PNG, layer: PNG, cast: Relief, unit: number) {
  const { width: w, height: h, data } = layer;
  const n = Math.max(Math.abs(cast.dx), Math.abs(cast.dy));
  const steps = Math.min(n, Math.max(1, Math.round(unit * 0.083)));
  const shade = new Uint8Array(w * h);
  for (let j = 1; j <= steps; j++) {
    const dx = Math.round((j * cast.dx) / n),
      dy = Math.round((j * cast.dy) / n);
    for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y++)
      for (let x = Math.max(0, dx); x < Math.min(w, w + dx); x++) {
        const i = y * w + x;
        shade[i] = Math.max(shade[i], mask.data[(i - dy * w - dx) * 4 + 3]);
      }
  }
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    if (!shade[i]) continue;
    const covered = ((1 - mask.data[k + 3] / 255) * shade[i]) / 255;
    for (let c = 0; c < 3; c++) data[k + c] = byte(data[k + c] * (1 - covered));
    data[k + 3] = Math.max(data[k + 3], shade[i]);
  }
  return layer;
}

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
  const ink = reviewedSoundInk(block, style, target, relief.observe);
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
