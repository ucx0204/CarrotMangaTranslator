import { PNG } from "pngjs";
import { tryEchoInk, tryIsolateInk } from "../runtimeSupport/nativeInkEcho";
import { titleIslands } from "./ideogramLetteringNumeralShape";
import {
  clearedPoints,
  soundExtent,
  type SoundPoint,
} from "./ideogramLetteringSoundClusters";
import { brushFibres } from "./ideogramLetteringFibres";
import { printSoundInk, printWidths } from "./ideogramLetteringSoundInk";
import type { PressureBrush } from "./ideogramLetteringPressureSheet";

export function inkField(src: PNG, paper: PNG) {
  const { width: w, height: h, data } = src;
  if (w !== paper.width || h !== paper.height) return;
  const mask = new Uint8Array(w * h),
    white = new Uint8Array(w * h);
  let ink = 0,
    rim = 0,
    colour = 0,
    retained = 0;
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i + 1,
      v = data[k],
      delta = paper.data[k] - v;
    if (Math.abs(data[k - 1] - v) + Math.abs(data[k + 1] - v) > 48) colour++;
    if (v < 145) {
      if (delta > 48) {
        mask[i] = 255;
        ink++;
      } else retained++;
    } else white[i] = 255;
    if (v > 216 && delta < -52) rim++;
  }
  if (ink < 42 || ink > mask.length * 0.42 || colour > mask.length * 0.018)
    return;
  return { mask, white, ink, rim, retained };
}

// White paint surrounded by a narrow black line is easy to confuse
// with the holes in bold type. Require several long, noncompact interiors
// bordered by the actual removed strokes, independent of background tone.
export function outlined(
  src: PNG,
  field: NonNullable<ReturnType<typeof inkField>>,
) {
  const { white, mask, ink } = field;
  const { width: w, height: h } = src;
  const deltas = [1, -1, w, -w];
  function enclosed(
    indices: ReturnType<typeof titleIslands>[number]["indices"],
  ) {
    let contacts = 0,
      edges = 0,
      pale = 0;
    for (const i of indices) {
      if (src.data[4 * i + 1] > 210) pale++;
      for (const d of deltas)
        if (!white[i + d]) {
          edges++;
          contacts += Number(!!mask[i + d]);
        }
    }
    return contacts >= edges * 0.3 && pale >= indices.length * 0.49;
  }
  const parts = titleIslands(white, w, Math.max(5, mask.length * 0.0005));
  let total = 0,
    complex = 0,
    count = 0;
  function inBounds(p: (typeof parts)[number]) {
    return (
      p.x > 0 &&
      p.y > 0 &&
      p.x + p.w < w &&
      p.y + p.h < h &&
      p.indices.length <= mask.length * 0.14
    );
  }
  for (const p of parts) {
    if (!inBounds(p)) continue;
    if (!enclosed(p.indices)) continue;
    const ratio = p.indices.length / (p.w * p.h);
    if (ratio < 0.52 || Math.min(p.w, p.h) < 0.39 * Math.max(p.w, p.h))
      complex++;
    total += p.indices.length;
    count++;
  }
  return count >= 2 && complex >= 2 && total > ink * 0.38;
}

export function sampledDots(
  field: NonNullable<ReturnType<typeof inkField>>,
  width: number,
) {
  // Include ink cut off at the selection edge while filtering the tiny
  // distant islands from an earlier edit of the same page.
  const height = field.mask.length / width;
  const padded = new Uint8Array((width + 2) * (height + 2));
  for (let y = 0; y < height; y++)
    padded.set(
      field.mask.subarray(y * width, (y + 1) * width),
      (width + 2) * (y + 1) + 1,
    );
  const parts = titleIslands(padded, width + 2, Math.max(4, 0.005 * field.ink));
  const step = Math.max(1, Math.ceil(Math.sqrt(field.ink / 8100)));
  const points: SoundPoint[] = [];
  for (const part of parts)
    for (const i of part.indices) {
      const x = (i % (width + 2)) - 1,
        y = Math.floor(i / (width + 2)) - 1;
      if (x % step === 0 && y % step === 0) points.push({ x, y });
    }
  return points;
}

// For a thin, doubled contour the local normals on the two edges
// cancel. Accumulate supporting segments along the visible ink instead.
function traceSlope(
  mask: Uint8Array,
  w: number,
  points: SoundPoint[],
  vertical: boolean,
) {
  const h = mask.length / w;
  const size = Math.max(6, Math.min(21, Math.round(Math.min(w, h) * 0.1)));
  function strength(p: SoundPoint, i: number) {
    let hits = 0;
    for (let j = 1; j <= size; j++) {
      const shift = Math.round(j * i * 0.05);
      const x = p.x + (vertical ? shift : j),
        y = p.y + (vertical ? j : shift);
      if (x < 0 || y < 0 || x >= w || y >= h) break;
      if (mask[y * w + x]) hits++;
    }
    return hits / size;
  }
  let best = 0,
    slope = 0,
    total = 0;
  for (let i = -12; i <= 12; i++) {
    let score = 0;
    for (let k = 0; k < points.length; k += Math.ceil(points.length / 1600)) {
      const p = points[k];
      const v = strength(p, i);
      score += v * v * v * v * v;
    }
    if (score > best) {
      best = score;
      slope = i * 0.05;
    }
    total += score;
  }
  if (best > Math.max(18, total * 0.06)) return slope;
}

export function measureEchoInk(src: PNG, clean: PNG, local: boolean) {
  const native = tryEchoInk(src, clean, local);
  if (native !== undefined) return native ?? undefined;
  const field = inkField(src, clean);
  if (!field) return;
  const points = sampledDots(field, src.width);
  if (points.length < 28) return;
  const extent = local ? undefined : soundExtent(points, 0.014);
  const reading = local ? clearedPoints(src, clean, src) : undefined;
  if (local && !reading) return;
  const hollow = outlined(src, field);
  const { mask, ink, rim, retained } = field;
  const slope = (vertical: boolean) =>
    hollow ? traceSlope(mask, src.width, points, vertical) : undefined;
  return {
    field: { mask, ink, rim, retained },
    hollow,
    points,
    side: extent ? Math.min(extent.w, extent.h) : 0,
    nib: reading && {
      pen: reading.pen,
      uniformity: reading.uniformity,
      through: slope(true),
      across: slope(false),
    },
  };
}

// Remove unrelated linework from the style reference without carrying
// over its aspect or its source order into the target's placement.
export function isolatedSample(
  src: PNG,
  mask: Uint8Array,
  { width, height }: { width: number; height: number },
) {
  const paper = new PNG({ width, height });
  paper.data.fill(255);
  return { source: isolatedInk(src, mask, paper), paper };
}

export function isolatedInk(
  source: PNG,
  mask: Uint8Array,
  { width, height }: { width: number; height: number },
) {
  const ref = new PNG({ width, height });
  if (tryIsolateInk(source, mask, ref)) return ref;
  ref.data.fill(255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i =
        Math.floor(((y + 0.5) * source.height) / height) * source.width +
        Math.floor(((x + 0.5) * source.width) / width);
      if (!mask[i]) continue;
      const v = source.data[4 * i + 1],
        k = (y * width + x) * 4;
      ref.data[k] = ref.data[k + 1] = ref.data[k + 2] = v;
    }
  return ref;
}

export type StyleInk = {
  reference: PNG;
  brush: PressureBrush;
  paint: (drawing: PNG, scale?: number) => PNG;
};

export function sharedPen(source: PNG, clean?: PNG): StyleInk | undefined {
  if (!clean) return;
  const sample = measureEchoInk(source, clean, false);
  if (!sample) return;
  const { field, hollow, side } = sample;
  if (side < 12) return;
  const fibres = !hollow ? brushFibres(source, field.mask) : undefined;
  const measure = printWidths(field.mask, source.width);
  const width = measure(0.93);
  const swing = Math.min(1, 1 - measure(0.4) / Math.max(1, width));
  const weight = hollow
    ? 16
    : Math.min(15, Math.max(6.25, (92 * width) / side));
  const brush = {
    weight,
    hollow,
    swing,
    dry: fibres ? 0.88 : 0,
    sharp: fibres ? 0.21 : swing * 0.74,
    energy: swing,
  };
  const rim = field.rim > field.ink * 0.067 ? 1.7 : 0;
  const paint = (drawing: PNG, scale = 1) => {
    const ink = printSoundInk(drawing, {
      rim: rim * scale,
      tone: 5,
      hollow,
      pen: 1.45 * scale,
    });
    return fibres?.(ink, scale) ?? ink;
  };
  return { reference: isolatedInk(source, field.mask, source), brush, paint };
}
