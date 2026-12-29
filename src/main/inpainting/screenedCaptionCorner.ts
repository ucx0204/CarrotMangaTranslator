import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { pointInRect, type PixelRect as Rect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { measureBalloonEdgeReading } from "./qwenBalloonEdgeReading";

type Reading = Parameters<typeof measureBalloonEdgeReading>[0];
type Corner = { x: number; y: number; sx: number; sy: number };
type Grid = {
  b: Rect;
  corner: Corner;
  read: (u: number, v: number) => number;
  gutter: number;
  uMax: number;
  vMin: number;
  vMax: number;
};

// Local (u,v) axes point into the caption. These are evidence coordinates,
// not a replacement for the page's original image grid.
function corners(b: Rect, layout: KoharuTypographySegmentation) {
  const found: Corner[] = [];
  for (const label of layout.detections) {
    if (label.label !== "bubble" || label.score < 0.8) continue;
    const [l, t, r, bottom] = label.box;
    if ((r - l) * (bottom - t) < b.w * b.h) continue;
    for (const [sx, sy] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ]) {
      const x = Math.round(sx > 0 ? l : r),
        y = Math.round(sy > 0 ? t : bottom);
      if (Math.min(x - b.x, b.x + b.w - x, y - b.y, b.y + b.h - y) > 20)
        found.push({ x, y, sx, sy });
    }
  }
  return found;
}

function profile(start: number, size: number, sample: (i: number) => number) {
  const a = [];
  for (let i = 0; i < size; i++) a.push(sample(start + i));
  a.sort((v, w) => v - w);
  return {
    low: a[Math.floor(0.12 * size)],
    high: a[Math.floor(0.87 * size)],
    mid: a[Math.floor(0.5 * size)],
  };
}

// The detector can be a few pixels off. Require a straight black edge,
// white paper inside and a visibly different material outside the frame.
function rail(at: (n: number, i: number) => number) {
  const line = (n: number) => profile(3, 24, (i) => at(n, i));
  let best,
    low = 255;
  for (let n = -6; n <= 6; n++) {
    const p = line(n);
    if (
      p.high > 98 ||
      p.mid >= low ||
      line(n + 5).low < 239 ||
      line(n - 6).mid > 231
    )
      continue;
    best = n;
    low = p.mid;
  }
  return best;
}

function pen(o: Reading, c: Corner) {
  const { bitmap, page } = o;
  return (u: number, v: number) => {
    const x = c.x + c.sx * u,
      y = c.y + c.sy * v;
    if (x < 0 || y < 0 || x >= page.width || y >= page.height) return -1;
    const p = (y * page.width + x) * 4;
    if (
      bitmap[p + 3] !== 255 ||
      bitmap[p] !== bitmap[p + 1] ||
      bitmap[p] !== bitmap[p + 2]
    )
      return -1;
    return bitmap[p + 1];
  };
}

function gutterPen(read: Grid["read"], min: number, max: number, lo: number) {
  let best,
    low = 255;
  for (let n = lo + 4; n < -12; n++) {
    const a = profile(max + 4, 20, (v) => read(n, v)),
      b = profile(min - 8, 7, (v) => read(n, v));
    if (a.low < 0 || b.low < 0 || Math.max(a.high, b.high) > 81 || a.mid >= low)
      continue;
    if (
      read(n - 5, max + 8) < 245 ||
      read(n - 5, min - 3) < 245 ||
      read(n + 5, max + 8) < 85
    )
      continue;
    best = n;
    low = a.mid;
  }
  return best;
}

function grid(o: Reading, b: Rect, c: Corner): Grid | undefined {
  const { sx, sy } = c;
  const p = pen(o, c);
  const u = sx > 0 ? b.x + b.w - 1 : b.x,
    v = sy > 0 ? b.y + b.h - 1 : b.y;
  const du = rail((n, i) => p(n, (v - c.y) * sy + i)),
    dv = rail((n, i) => p((u - c.x) * sx + i, n));
  if (du === undefined || dv === undefined) return;
  const corner = { ...c, x: c.x + du * sx, y: c.y + dv * sy };
  const read = pen(o, corner);
  const uMax = (u - corner.x) * sx,
    vMax = (v - corner.y) * sy,
    vMin = vMax - b.h + 1;
  const gutter = gutterPen(read, vMin, vMax, uMax - b.w + 1);
  if (gutter === undefined) return;
  return { b, corner, read, gutter, uMax, vMin, vMax };
}

// Independent exposed samples determine both dot pitch and phase. We
// can continue a screen along either axis but never across the gutter.
type Field = {
  data: Int16Array;
  w: number;
  h: number;
  left: number;
  bottom: number;
};
function screen(g: Grid, selected: Uint8Array) {
  const left = g.gutter + 3,
    bottom = g.vMin - 5;
  const w = g.uMax + 21 - left,
    h = g.vMax + 35 - bottom;
  const data = new Int16Array(w * h).fill(-1);
  let n = 0,
    sum = 0;
  const { b, corner: c } = g;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = left + x,
        v = bottom + y;
      if (u >= -2 && v >= -1) continue;
      const dx = c.x + c.sx * u - b.x,
        dy = c.y + c.sy * v - b.y;
      if (inside(b, dx, dy) && selected[dy * b.w + dx]) continue;
      const tone = g.read(u, v);
      if (tone < 55) continue;
      data[y * w + x] = tone;
      n++;
      sum += tone;
    }
  if (n >= 1600 && sum > n * 86 && sum < n * 235)
    return { data, w, h, left, bottom };
}

function inside(b: Rect, x: number, y: number) {
  return x >= 0 && x < b.w && y >= 0 && y < b.h;
}

function lag(f: Field, dx: number, dy: number) {
  const { data, w, h } = f,
    step = dy * w + dx;
  let error = 0,
    n = 0;
  for (let y = 0; y < h - dy; y++)
    for (let x = 0; x < w - dx; x++) {
      const i = y * w + x;
      if (data[i] < 0 || data[i + step] < 0) continue;
      error += Math.abs(data[i] - data[i + step]);
      n++;
    }
  return n >= 800 ? error / n : Infinity;
}

function shifts(f: Field) {
  const modes = [];
  for (let period = 3; period <= 40; period++) {
    for (const [dx, dy] of [
      [0, period],
      [period, 0],
    ]) {
      const error = lag(f, dx, dy);
      if (error < 19) modes.push({ dx, dy, error });
    }
  }
  const best = modes.sort((a, b) => a.error - b.error).slice(0, 7);
  if (!best.some((p) => p.dx) || !best.some((p) => p.dy)) return;
  if (Math.min(lag(f, 1, 0), lag(f, 0, 1)) < 1.4 * best[0].error + 4) return;
  return best;
}
type Shifts = NonNullable<ReturnType<typeof shifts>>;

function sample(f: Field, x: number, y: number, dx: number, dy: number) {
  for (let k = 1; k < 64; k++) {
    const u = x + k * dx,
      v = y + k * dy;
    if (u < 0 || v < 0 || u >= f.w || v >= f.h) return;
    const tone = f.data[v * f.w + u];
    if (tone >= 0) return { tone, d: k * (Math.abs(dx) + Math.abs(dy)) };
  }
}

function extrapolate(f: Field, modes: Shifts, u: number, v: number) {
  let sum = 0,
    total = 0;
  for (const { dx, dy, error } of modes)
    for (const dir of [-1, 1]) {
      const match = sample(f, u - f.left, v - f.bottom, dx * dir, dy * dir);
      if (!match) continue;
      const weight = 1 / ((error + 1) ** 2 * Math.sqrt(match.d + 10));
      sum += weight * match.tone;
      total += weight;
    }
  if (total) return Math.round(sum / total);
}

function template(g: Grid, f: Field, modes: Shifts) {
  const post = (u: number) => profile(g.vMax + 3, 19, (v) => g.read(u, v)).mid;
  const line = (v: number) => profile(g.uMax + 3, 19, (u) => g.read(u, v)).mid;
  return (u: number, v: number) => {
    if (u < g.gutter - 2) return 255;
    if (u < g.gutter + 3) return post(u);
    if (u >= -2 && v >= -1)
      return Math.min(u < 3 ? post(u) : 255, v < 3 ? line(v) : 255);
    return extrapolate(f, modes, u, v);
  };
}

type Permit = (r: Rect, x: number, y: number) => boolean;
function reconstruct(o: Reading, g: Grid, edge: Mask, permit?: Permit) {
  const { b, corner: c } = g;
  const data = dilateBinaryMaskDisk(edge.data, b.w, b.h, 5);
  const f = screen(g, data),
    modes = f && shifts(f);
  if (!f || !modes) return;
  const tone = template(g, f, modes),
    pixels = new Uint8Array(3 * data.length);
  let screened = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w);
    if (o.peers.some((r) => pointInRect({ x, y }, r) && !permit?.(r, x, y))) {
      data[i] = 0;
      continue;
    }
    const u = (x - c.x) * c.sx,
      v = (y - c.y) * c.sy;
    const g0 = tone(u, v);
    if (g0 === undefined || g0 < 0) return;
    if (g0 > 60 && g0 < 232) screened++;
    pixels.fill(g0, 3 * i, 3 * i + 3);
  }
  if (screened > 750) return { bounds: b, pixels, data };
}

/** A reading printed across the corner of a caption has three substrates.
 * Register both frame edges and an intact gutter before continuing the
 * screen. Ambiguous, coloured and unregistered examples use the model. */
export function screenedCaptionCorner(
  o: Reading,
  layout: KoharuTypographySegmentation,
  edge: Mask,
  permit?: () => Permit | undefined,
) {
  const b = edge.bounds;
  if (Math.min(b.w, b.h) < 72 || b.w * b.h > 76000) return;
  const points = corners(b, layout);
  if (points.length !== 1) return;
  const g = grid(o, b, points[0]);
  if (g) return reconstruct(o, g, edge, permit?.());
}
