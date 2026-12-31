import { tryBalloonMark } from "../runtimeSupport/nativeOwnership";
import { possibleClippedReading } from "./clippedReading";
import { consumeMaskRuns } from "../maskRowRuns";
import type { ComicPageDetection, ComicPageDetectionResult } from "./contracts";

type Point = { x: number; y: number };
type Arc = Point & { dx: number; dy: number; area: number };

function farthest(points: Point[], p: Point) {
  let value = -1,
    best = p;
  for (const pt of points) {
    const d = (pt.x - p.x) ** 2 + (pt.y - p.y) ** 2;
    if (d > value) {
      value = d;
      best = pt;
    }
  }
  return best;
}

function mean(points: Point[]) {
  let x = 0,
    y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

// Three or four separate bent strokes all bow towards the same empty
// center. A diagonal speed line has almost no displacement from its chord.
function arc(runs: readonly number[], w: number, h: number): Arc | undefined {
  const points: Point[] = [];
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++)
      points.push({ x: i % w, y: Math.floor(i / w) });
  const center = mean(points),
    a = farthest(points, center),
    b = farthest(points, a),
    c = farthest(points, b);
  const length = Math.hypot(c.x - b.x, c.y - b.y);
  if (length < Math.min(w, h) * 0.31 || length > Math.max(w, h) * 0.79) return;
  const dx = (b.y - c.y) / length,
    dy = (c.x - b.x) / length;
  const offset = (p: Point) => dx * (p.x - b.x) + dy * (p.y - b.y);
  const bend = offset(center);
  if (Math.abs(bend) < length * 0.05) return;
  let side = 0;
  for (const p of points) if (offset(p) * bend > 0) side++;
  if (side < points.length * 0.68) return;
  return {
    ...center,
    dx: dx * Math.sign(bend),
    dy: dy * Math.sign(bend),
    area: points.length,
  };
}

function inward(p: Arc, mid: Point, size: number) {
  const x = mid.x - p.x,
    y = mid.y - p.y,
    d = Math.hypot(x, y);
  return d > size * 0.11 && d < size * 0.4 && x * p.dx + y * p.dy > d * 0.68;
}

function curvedMark(ink: Uint8Array, w: number, h: number) {
  const area = w * h,
    parts: Arc[] = [];
  let other = 0;
  consumeMaskRuns(ink, w, h, 8, Math.max(5, area * 0.009), (runs, n) => {
    const p = arc(runs, w, h);
    if (p) parts.push(p);
    else other = Math.max(other, n);
  });
  if (parts.length < 3 || parts.length > 4) return false;
  const mid = mean(parts),
    weights = parts.map((p) => p.area);
  const min = Math.min(...weights);
  return (
    min > area * 0.018 &&
    min > Math.max(...weights) * 0.4 &&
    other < min * 0.64 &&
    Math.abs(mid.x / w - 0.5) < 0.21 &&
    Math.abs(mid.y / h - 0.5) < 0.21 &&
    parts.every((p) => inward(p, mid, Math.min(w, h)))
  );
}

type Ray = Point & {
  slope: number;
  length: number;
  thickness: number;
  area: number;
};

// Fit each dash along the short axis. The outer two strokes of an emphasis
// mark point in opposite directions. Actual print such as 三 or ミ generally
// has parallel strokes, even after rotating the page.
function ray(
  runs: readonly number[],
  area: number,
  w: number,
  h: number,
  leading: boolean,
): Ray | undefined {
  const tall = h > w,
    short = Math.min(w, h);
  let x = 0,
    y = 0,
    xx = 0,
    xy = 0,
    first = short,
    last = 0;
  for (let k = 0; k < runs.length; k += 2) {
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      const u = tall ? i % w : Math.floor(i / w),
        v = tall ? Math.floor(i / w) : i % w;
      x += u;
      y += v;
      xx += u * u;
      xy += u * v;
      first = Math.min(first, u);
      last = Math.max(last, u);
    }
  }
  const length = last - first + 1,
    thickness = area / length;
  if (
    length < 0.3 * short ||
    length > 0.88 * short ||
    thickness < (leading ? 0.18 : 0.26) * length ||
    thickness > 0.78 * length
  )
    return;
  const variance = xx - (x * x) / area;
  if (variance < 0.047 * area * length * length) return;
  return {
    x: x / area,
    y: y / area,
    slope: (xy - (x * y) / area) / variance,
    length,
    thickness,
    area,
  };
}

function fan(rays: Ray[], short: number, long: number, leading: boolean) {
  const [a, b, c] = rays;
  const start = b.slope - a.slope,
    end = c.slope - b.slope;
  const up = b.y - a.y,
    down = c.y - b.y;
  const spread = Math.max(...rays.map((r) => Math.abs(r.x - b.x)));
  return (
    Math.abs(b.slope) < (leading ? 0.46 : 0.26) &&
    start * end > 0.08 &&
    Math.min(Math.abs(start), Math.abs(end)) >= 0.26 &&
    Math.abs(a.slope - c.slope) < 1.75 &&
    Math.abs(a.slope + c.slope - 2 * b.slope) < 0.5 &&
    Math.min(up, down) > 0.16 * long &&
    Math.abs(up - down) < 0.11 * long &&
    spread < 0.17 * short
  );
}

function radiatingMark(ink: Uint8Array, w: number, h: number, leading = false) {
  const rays: Ray[] = [];
  const short = Math.min(w, h),
    long = Math.max(w, h);
  let other = 0;
  consumeMaskRuns(ink, w, h, 8, Math.max(4, 0.005 * w * h), (runs, n) => {
    const r = ray(runs, n, w, h, leading);
    if (r) rays.push(r);
    else other += n;
  });
  if (rays.length !== 3) return false;
  rays.sort((a, b) => a.y - b.y);
  const weights = rays.map((r) => r.thickness),
    lengths = rays.map((r) => r.length);
  const small = Math.min(...rays.map((r) => r.area));
  return (
    other < 0.35 * small &&
    Math.min(...weights) > 0.63 * Math.max(...weights) &&
    Math.min(...lengths) > 0.66 * Math.max(...lengths) &&
    rays.every((r) => Math.abs(r.x / short - 0.5) < (leading ? 0.29 : 0.23)) &&
    fan(rays, short, long, leading)
  );
}

// Paired blossom doodles are sometimes read as a single kana. Each white
// centre must split into separate petals outside the central disk. A loop
// in a letter, a dotted pause or an open pen stroke has no such pattern.
function flowerCenter(
  runs: readonly number[],
  w: number,
  h: number,
  r: Point & { w: number; h: number },
  area: number,
) {
  const size = Math.min(r.w, r.h),
    cx = r.x + r.w / 2,
    cy = r.y + r.h / 2;
  const lobes = new Uint8Array(w * h);
  for (let i = 0; i < runs.length; i += 2) {
    for (let j = runs[i]; j < runs[i + 1]; j++) {
      const dx = (j % w) + 0.5 - cx,
        dy = Math.floor(j / w) + 0.5 - cy;
      if (dx * dx + dy * dy > (size * 0.35) ** 2) lobes[j] = 1;
    }
  }
  let petals = 0;
  consumeMaskRuns(lobes, w, h, 4, Math.max(4, area * 0.018), () => {
    petals++;
  });
  return petals >= 5 && petals <= 7;
}

function flowerPair(ink: Uint8Array, w: number, h: number) {
  const short = Math.min(w, h),
    area = w * h;
  if (short < 32) return false;
  let letters = 0;
  consumeMaskRuns(ink.slice(), w, h, 8, Math.max(4, area * 0.002), () => {
    letters++;
  });
  if (letters !== 2) return false;
  const petals: (Point & { area: number })[] = [];
  consumeMaskRuns(
    ink.map((v) => 1 - v),
    w,
    h,
    4,
    0.045 * area,
    (runs, n, r) => {
      if (!r.x || !r.y || r.x + r.w >= w || r.y + r.h >= h) return;
      const size = Math.min(r.w, r.h);
      if (
        size < short * 0.24 ||
        size < Math.max(r.w, r.h) * 0.72 ||
        n >= area * 0.24
      )
        return;
      if (flowerCenter(runs, w, h, r, n))
        petals.push({ x: r.x + r.w / 2, y: r.y + r.h / 2, area: n });
    },
  );
  if (petals.length !== 2) return false;
  const [a, b] = petals;
  return (
    Math.abs(a.x - b.x) > w * 0.24 &&
    Math.abs(a.y - b.y) > h * 0.24 &&
    Math.min(a.area, b.area) > 0.45 * Math.max(a.area, b.area)
  );
}

export function possibleBalloonMark({ box, label, score }: ComicPageDetection) {
  const w = box[2] - box[0],
    h = box[3] - box[1];
  return (
    label === "text" &&
    score < 0.52 &&
    Math.min(w, h) >= 16 &&
    Math.max(w, h) <= 96 &&
    Math.min(w, h) > 0.35 * Math.max(w, h)
  );
}

function isExpressiveMark(ink: Uint8Array, w: number, h: number) {
  const ratio = Math.min(w, h) / Math.max(w, h);
  if (ratio <= 0.82 && radiatingMark(ink.slice(), w, h)) return true;
  return ratio > 0.68 && (flowerPair(ink, w, h) || curvedMark(ink, w, h));
}

function markInside(
  box: ComicPageDetection["box"],
  pixels: Uint8Array,
  width: number,
  height: number,
) {
  const [left, top, right, bottom] = box.map(Math.round),
    w = right - left,
    h = bottom - top;
  if (
    left < 0 ||
    top < 0 ||
    right > width ||
    bottom > height ||
    Math.max(w, h) > 0.085 * Math.min(width, height)
  )
    return false;
  const native = tryBalloonMark(pixels, width, left, top, w, h);
  if (native !== undefined) return native === 1;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = 4 * ((top + y) * width + left + x);
      if (Math.max(pixels[k], pixels[k + 1], pixels[k + 2]) < 125)
        ink[y * w + x] = 1;
    }
  }
  return isExpressiveMark(ink, w, h);
}

// For the automatic, opaque-page pass only. Keep the detector ID and its
// mask for the effects picker. A manual crop can still be read as text.
export function reviewBalloonMarks(
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
): ComicPageDetectionResult {
  const { imageWidth: w, imageHeight: h, detections } = page;
  let copy: ComicPageDetection[] | undefined;
  for (const [i, item] of detections.entries()) {
    const initial = leadingRays(page, item, bitmap);
    if (initial !== undefined) {
      copy ??= detections.slice();
      copy[i] = { ...item, firstGlyph: initial };
      continue;
    }
    if (!possibleBalloonMark(item) || !markInside(item.box, bitmap, w, h))
      continue;
    copy ??= detections.slice();
    copy[i] = { ...item, reviewAsDrawing: true };
  }
  return copy ? { ...page, detections: copy } : page;
}

// A small fan of emphasis marks sometimes shares the detector box with
// handwritten dialogue. Require a gap before the actual text. Only the
// automatic joined-column pass may use this offset, never a raw crop.
function leadingRays(
  page: ComicPageDetectionResult,
  d: ComicPageDetection,
  bitmap: Uint8Array,
) {
  if (!possibleClippedReading(d)) return;
  const [left, top, right, bottom] = d.box.map(Math.round),
    w = right - left,
    W = page.imageWidth;
  if (w < 28 || left < 1 || top < 1 || right >= W || bottom > page.imageHeight)
    return;
  const offset = readingOffset(bitmap, W, top, left, w);
  if (offset !== undefined && offset < (bottom - top) * 0.47)
    return top + offset - Math.ceil(0.075 * w);
}

function readingOffset(
  bitmap: Uint8Array,
  W: number,
  top: number,
  left: number,
  w: number,
) {
  const width = Math.round(w * 0.5),
    height = Math.round(w * 0.77),
    start = left + Math.floor((w - width) / 2);
  const native = tryBalloonMark(
    bitmap,
    W,
    start,
    top,
    width,
    Math.round(w * 1.25),
    w,
  );
  if (native !== undefined) return native || undefined;
  return scanLeadingRays(bitmap, W, start, top, w, width, height);
}
function scanLeadingRays(
  bitmap: Uint8Array,
  W: number,
  start: number,
  top: number,
  w: number,
  width: number,
  height: number,
) {
  const ink = new Uint8Array(width * height);
  let next = -1,
    last = -1;
  for (let y = 0; y < Math.round(w * 1.25); y++) {
    let count = 0;
    for (let x = 0; x < width; x++) {
      const k = 4 * ((top + y) * W + start + x);
      if (Math.max(bitmap[k], bitmap[k + 1], bitmap[k + 2]) >= 144) continue;
      count++;
      if (y >= height) continue;
      if (x === 0 || x === width - 1) return;
      ink[y * width + x] = 1;
      last = y;
    }
    if (y >= height && count >= 2) {
      next = y;
      break;
    }
  }
  if (last < 0 || next - last < w * 0.29) return;
  if (!radiatingMark(ink, width, height, true)) return;
  return next;
}
