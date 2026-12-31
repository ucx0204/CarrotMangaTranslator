import type { PNG } from "pngjs";
import { tryBadgeBrush, tryBrushStats } from "../runtimeSupport/nativeInkShape";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import {
  difference,
  toneAt,
  sampleLetteringEdges,
  type InkSample,
} from "./ideogramLetteringEdges";
import { percentile } from "./ideogramLetteringPixels";

// Subpixel transition between the measured ink and flank. A saturated or
// ambiguous window must not vote for a false horizontal stroke.
function cross(data: Uint8Array, i: number, across: number, s: InkSample) {
  const d = (j: number) =>
    difference(toneAt(data, j), s.color) - difference(toneAt(data, j), s.flank);
  let end = 0,
    v = d(i);
  if (v > 0) {
    while (end > -10 && v > 0) {
      end--;
      v = d(i + end * across);
    }
    if (v > 0) return NaN;
    const external = d(i + (end + 1) * across);
    return end + v / (v - external);
  }
  while (end < 10 && v <= 0) {
    end++;
    v = d(i + end * across);
  }
  if (v <= 0) return NaN;
  const inside = d(i + (end - 1) * across);
  return end - v / (v - inside);
}
function side(src: PNG, ray: InkSample, sign: number) {
  const { width: w, height: h, data } = src;
  const i =
    ray.x +
    w * ray.y +
    (sign > 0 ? Math.ceil(ray.width / 2) : -Math.floor(ray.width / 2)) *
      ray.step;
  if (
    Math.min(
      i % w,
      w - 1 - (i % w),
      Math.floor(i / w),
      h - 1 - Math.floor(i / w),
    ) < 10
  )
    return;
  const across = sign * ray.step,
    along = ray.step === 1 ? w : 1;
  const mid = cross(data, i, across, ray),
    left = cross(data, i - along * 5, across, ray),
    right = cross(data, i + along * 5, across, ray);
  const slope = ((right - left) * sign) / 10;
  const curvature = Math.abs(mid - (left + right) / 2);
  if (!(Math.abs(slope) < 1.25 && curvature < 4)) return;
  const l = cross(data, i - along * 2, across, ray),
    r = cross(data, i + along * 2, across, ray);
  const jitter = Math.abs(mid - (l + r) / 2);
  if (!Number.isFinite(jitter)) return;
  let first = 0,
    length = 0;
  for (let j = 2; j <= Math.min(11, Math.max(10, ray.width)); j++) {
    const c = toneAt(data, i + across * j);
    if (difference(c, ray.color) > 60) {
      if (first) break;
      continue;
    }
    if (!first) first = j;
    length++;
  }
  return { slope, jitter, paired: first <= 9 && length >= 3 };
}
function dominant(angles: Uint32Array) {
  let highest = 0,
    peak = 0,
    total = 0;
  for (let i = 0; i < angles.length; i++) {
    total += angles[i];
    let smoothed = 0;
    for (let d = -12; d <= 12; d++)
      smoothed += (angles[d + i] ?? 0) * (1 - Math.abs(d / 12));
    if (smoothed > highest) {
      peak = i;
      highest = smoothed;
    }
  }
  return { angle: peak - 55, concentration: highest / Math.max(1, total) };
}
export function measureBrush(
  src: PNG,
  p: Pick<LetteringPalette, "samples">,
  outlined?: InkSample[],
) {
  const native = tryBrushStats(src, p.samples, outlined);
  if (native) return native;
  const width = new Uint32Array(256),
    taper = new Uint32Array(256);
  const angles = [new Uint32Array(111), new Uint32Array(111)];
  let total = 0,
    rough = 0,
    paired = 0,
    steep = 0;
  function record(edge: ReturnType<typeof side>, ray: InkSample, m: number) {
    if (!edge) return;
    const angle =
      Math.round((Math.atan(edge.slope) * 180) / Math.PI) *
      (ray.step === 1 ? -1 : 1);
    angles[Number(ray.step === 1)][angle + 55] += m;
    if (edge.jitter > 0.52) rough += m / 2;
    if (edge.paired) paired += m / 2;
    if (Math.abs(angle) >= 21) steep += m / 2;
  }

  // Bound the cost on large captions and evenly cover the source runs.
  for (
    let n = 0;
    n < p.samples.length;
    n += Math.ceil(p.samples.length / 1800)
  ) {
    const ray = p.samples[n];
    const left = side(src, ray, -1),
      right = side(src, ray, 1);
    const m = Math.round(240 * ray.weight);
    total += m;
    record(left, ray, m);
    record(right, ray, m);
    if (!left || !right) continue;
    if (left.paired && right.paired) outlined?.push(ray);
    const slope = (left.slope + right.slope) * 0.5;
    const spread = Math.abs(left.slope - right.slope) / (1 + slope * slope);
    if (spread > 0.72) continue;
    const actual = ray.width / Math.sqrt(1 + slope * slope);
    taper[Math.round(255 * spread)] += m;
    width[Math.min(255, Math.round(actual))] += m;
  }
  const [hx, vy] = angles.map(dominant);
  return {
    hx,
    vy,
    width: percentile(width, 0.5),
    taper: percentile(taper, 0.5) / 255,
    spread: percentile(taper, 0.85) / 255,
    rough: rough / total,
    paired: paired / total,
    steep: steep / total,
  };
}

/** Measure a fine inner shadow from paired samples within the ink itself. */
function printedRim(src: PNG, samples: InkSample[]) {
  const byAxis = [
    { n: 0, light: 0, dark: 0 },
    { n: 0, light: 0, dark: 0 },
  ];
  for (const { x, y, width, step, color } of samples) {
    if (width < 10 || width > 56) continue;
    const stats = byAxis[Number(step > 1)];
    const i = y * src.width + x,
      d = Math.round((width - 1) * 0.41);
    const left = src.data[4 * (i - step * (d + 1 - (width % 2))) + 1],
      right = src.data[4 * (i + d * step) + 1];
    const center = (color >> 8) & 255;
    if (Math.max(left, right) > center + 25) continue;
    stats.n++;
    if (left - right > 11) stats.dark++;
    if (right - left > 11) stats.light++;
  }
  const tones = byAxis.map(({ n, light, dark }) =>
    n < 60 ? 0 : (dark - light) / n,
  );
  return Math.min(...tones) > 0.14
    ? Math.min(0.48, Math.min(...tones) * 1.21)
    : 0;
}

// Isolate the erased strokes from the illustration and retained ornaments
// before measuring the hand. The original paper can be uniform white.
export function measurePrintedBrush(
  src: PNG,
  parts: readonly Uint32Array[] | Uint8Array,
) {
  if (parts instanceof Uint8Array) {
    const native = tryBadgeBrush(src, parts);
    if (native !== undefined) return native ?? undefined;
  }
  const edges = sampleLetteringEdges(src, false, false, true);
  if (!edges) return;
  const strokes =
    parts instanceof Uint8Array
      ? parts
      : new Uint8Array(src.width * src.height);
  if (!(parts instanceof Uint8Array))
    for (const indices of parts) for (const i of indices) strokes[i] = 1;
  const samples = edges.samples.filter((s) => strokes[s.y * src.width + s.x]);
  if (samples.length < 96) return;
  const brush = measureBrush(src, { samples });
  if (brush.rough >= 0.074 || brush.spread >= 0.56) return;
  return { width: brush.width, shade: printedRim(src, samples) };
}
