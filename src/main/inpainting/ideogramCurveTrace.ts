import { median } from "./qwenSoundRim";
import {
  monochrome,
  type ColumnInk,
  type PrintedPart,
} from "./ideogramManualColumn";

type Point = { x: number; y: number };
type Stroke = Point & { ink: number; tone: number };
type Endpoint = Point & { slope: number };
type Piece = { samples: Stroke[]; start: Endpoint; end: Endpoint };
type Curve = { points: Point[]; gaps: Point[]; width: number; tone: number };

// A vertical window bar can meet the curve. Omit individual outliers
// here and interpolate a single missing sample later.
function center(m: ColumnInk, q: PrintedPart, x: number) {
  const { rect: r, data } = q;
  let total = 0,
    weighted = 0;
  for (let y = 0; y < r.h; y++)
    if (data[y * r.w + x]) {
      const value = 255 - m.raw[(y + r.y) * m.w + r.x + x];
      total += value;
      weighted += value * (r.y + y);
    }
  if (total > 255 * 0.022 * m.pitch && total < 255 * 0.063 * m.pitch)
    return weighted / total;
}
function sample(m: ColumnInk, x: number, y: number) {
  let ink = 0,
    weighted = 0,
    tone = 255;
  for (let v = Math.floor(y) - 2; v <= Math.ceil(y) + 2; v++) {
    const shade = m.raw[v * m.w + x],
      mass = (255 - shade) / 255;
    tone = Math.min(tone, shade);
    ink += mass;
    weighted += v * mass;
  }
  return { x, y: weighted / ink, ink, tone };
}
// Fit the local tangent in coordinates relative to the visible endpoint.
function end(points: Point[]) {
  const n = Math.min(9, points.length),
    x0 = points[0].x;
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (const p of points.slice(0, n)) {
    const x = p.x - x0;
    sx += x;
    sy += p.y;
    sxx += x * x;
    sxy += x * p.y;
  }
  const slope = (sxy - (sx * sy) / n) / (sxx - (sx * sx) / n);
  return { x: x0, y: (sy - slope * sx) / n, slope };
}
function inspect(m: ColumnInk, q: PrintedPart) {
  const samples: Stroke[] = [];
  for (let x = 0; x < q.rect.w; x++) {
    const y = center(m, q, x);
    if (y !== undefined) samples.push(sample(m, q.rect.x + x, y));
  }
  if (samples.length < Math.max(5, 0.72 * q.rect.w)) return;
  const start = end(samples),
    stop = end([...samples].reverse());
  if (Math.max(Math.abs(start.slope), Math.abs(stop.slope)) > 0.9) return;
  return { samples, start, end: stop };
}
function visible(samples: Point[], points: Point[]) {
  for (const [i, p] of samples.entries()) {
    const last = samples[i - 1];
    if (last) {
      const gap = p.x - last.x;
      if (gap > 2 || Math.abs(last.y - p.y) > 1.2 * gap) return false;
      if (gap === 2) points.push({ x: last.x + 1, y: (p.y + last.y) / 2 });
    }
    points.push(p);
  }
  return true;
}
// Require a continuous pencil stroke past each side of the selection.
// External samples are evidence only, never part of the restored bitmap.
function room(m: ColumnInk, endpoint: Endpoint, left: boolean, n: number) {
  const {
    w,
    h,
    image: { width, box: b },
  } = m;
  const mid = Math.round(endpoint.y);
  return (
    (left ? b.x : width - b.x - w) >= n &&
    endpoint.x === (left ? 0 : w - 1) &&
    mid >= n &&
    mid + n < h
  );
}
function exterior(m: ColumnInk, endpoint: Endpoint, left: boolean) {
  const {
    at,
    w,
    pitch,
    image: { source },
  } = m;
  const n = Math.ceil(pitch / 8),
    mid = Math.round(endpoint.y);
  if (!room(m, endpoint, left, n)) return false;
  let last = endpoint.y;
  for (let d = 1; d <= n; d++) {
    const x = left ? -d : w - 1 + d;
    let lastInk: number | undefined;
    let y = 0,
      count = 0;
    for (let v = mid - n; v <= mid + n; v++) {
      const i = at(x, v);
      if (!monochrome(source, i)) return false;
      if (source[4 * i + 1] >= 85) continue;
      if (lastInk !== undefined && v !== lastInk + 1) return false;
      lastInk = v;
      y += v;
      count++;
    }
    if (!count || count > 0.1 * pitch || Math.abs(y / count - last) > 1.5)
      return false;
    last = y / count;
  }
  return true;
}
// Cubic interpolation honors both observed directions. The covered
// interval must be short and actually contain lettering removed by the model.
function bridge(m: ColumnInk, a: Endpoint, b: Endpoint, gaps: Point[]) {
  const n = b.x - a.x,
    rate = (b.y - a.y) / n;
  if (
    n < 0.08 * m.w ||
    n > m.w / 2 ||
    Math.abs(rate) > 0.8 ||
    Math.max(Math.abs(rate - a.slope), Math.abs(rate - b.slope)) > 0.5
  )
    return false;
  let cover = 0,
    previous = a.y;
  for (let x = a.x; x <= b.x; x++) {
    const t = (x - a.x) / n,
      r = 1 - t;
    const y =
      a.y * (1 + 2 * t) * r * r +
      a.slope * n * t * r * r +
      b.y * (1 + 2 * r) * t * t -
      b.slope * n * t * t * r;
    if (y < 4 || y > m.h - 5 || Math.abs(y - previous) > 1) return false;
    if (x !== a.x && x !== b.x) cover += m.erased[Math.round(y) * m.w + x];
    gaps.push({ x, y });
    previous = y;
  }
  return cover >= 0.18 * n;
}
export function traceCurve(
  m: ColumnInk,
  parts: PrintedPart[],
): Curve | undefined {
  const pieces: Piece[] = [];
  const points: Point[] = [],
    gaps: Point[] = [];
  for (const q of parts) {
    const next = inspect(m, q);
    if (!next || !visible(next.samples, points)) return;
    const prior = pieces.at(-1);
    if (prior && !bridge(m, prior.end, next.start, gaps)) return;
    pieces.push(next);
  }
  if (
    !exterior(m, pieces[0].start, true) ||
    !exterior(m, pieces[pieces.length - 1].end, false)
  )
    return;
  const samples = pieces.flatMap((p) => p.samples);
  const tone = median(samples.map((p) => p.tone));
  const width = median(samples.map((p) => p.ink)) / (1 - tone / 255);
  if (width >= 0.035 * m.pitch && width <= 0.075 * m.pitch)
    return { points, gaps, width, tone };
}
// Keep the observed ink byte-for-byte. Under the removed text, match the
// line weight and let any darker crossing in the reconstruction show through.
function stroke(
  m: ColumnInk,
  { gaps, width, tone }: Curve,
  saved: Set<number>,
) {
  const { result } = m.image;
  for (const { x, y } of gaps)
    for (let v = Math.floor(y) - 3; v <= Math.ceil(y) + 3; v++) {
      const k = m.at(x, v);
      const coverage = Math.max(
        0,
        Math.min(1, (width * 0.5 + 0.8 - Math.abs(v - y)) / 1.6),
      );
      const level = Math.round(255 - (255 - tone) * coverage);
      if (level >= result[4 * k + 1]) continue;
      result.fill(level, 4 * k, 4 * k + 3);
      saved.delete(k);
    }
}
export function paintCurve(m: ColumnInk, curve: Curve) {
  const { source, result, mask } = m.image,
    saved = new Set<number>();
  for (const { x, y } of curve.points)
    for (let v = Math.floor(y) - 2; v <= Math.ceil(y) + 2; v++) {
      if (Math.abs(y - v) > 2.6) continue;
      const k = m.at(x, v);
      source.copy(result, 4 * k, 4 * k, 4 * k + 4);
      saved.add(k);
    }
  stroke(m, curve, saved);
  for (const k of saved) mask[k] = 0;
}
