import { tryTitleIslands } from "../runtimeSupport/nativeLetterIslands";
import type { InkFrame } from "./ideogramLetteringEdges";
import { letteringDistances } from "./ideogramLetteringEffects";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

export type TitleIsland = InkFrame & {
  indices: Uint32Array;
  cx: number;
  cy: number;
};

function island(q: Uint32Array, size: number, w: number) {
  let x = w,
    y = Infinity,
    right = 0,
    bottom = 0,
    sx = 0,
    sy = 0;
  for (let j = 0; j < size; j++) {
    const dx = q[j] % w,
      dy = Math.floor(q[j] / w);
    x = Math.min(x, dx);
    y = Math.min(y, dy);
    right = Math.max(right, dx);
    bottom = Math.max(bottom, dy);
    sx += dx;
    sy += dy;
  }
  return {
    x,
    y,
    w: right - x + 1,
    h: bottom - y + 1,
    cx: sx / size,
    cy: sy / size,
    indices: q.slice(0, size),
  };
}

// The outer edge of the selection is never part of a transferable character.
export function titleIslands(mask: Uint8Array, w: number, min: number) {
  const native = tryTitleIslands(mask, w, min);
  if (native) return native;
  const marks = new Uint8Array(mask.length),
    parts: TitleIsland[] = [];
  for (let i = 0; i < mask.length; i++) marks[i] = mask[i] >= 128 ? 0 : 1;
  visitLetteringCounters(marks, w, (q, n) => {
    if (n >= min) parts.push(island(q, n, w));
  });
  return parts.sort((a, b) => a.x - b.x);
}

// Compare the axes of counters. A slash in a zero divides its interior
// diagonally and can otherwise match a pair of stacked round holes.
function counter(q: Uint32Array, n: number) {
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  for (let j = 0; j < n; j++) {
    const u = q[j] % 48,
      v = Math.floor(q[j] / 48);
    x += u;
    y += v;
    xx += u * u;
    yy += v * v;
    xy += u * v;
  }
  const span = Math.sqrt((n * xx - x * x) * (n * yy - y * y));
  return { x: x / n, y: y / n, angle: span ? (n * xy - x * y) / span : 1 };
}
function center(m: Uint8Array, row: number) {
  let n = 0,
    total = 0;
  for (let i = row * 48; i < (row + 3) * 48; i++) {
    if (!m[i]) continue;
    n++;
    total += i % 48;
  }
  return total / n;
}

// Compare the selected print with the guide and the model separately.
// Normalized occupancy allows a different face, weight and display size.
export function numeralShape(m: Uint8Array, w: number, b: InkFrame) {
  const a = new Uint8Array(48 * 64);
  let n = 0;
  for (let j = 0; j < a.length; j++) {
    const x = b.x + Math.floor((((j % 48) + 0.5) * b.w) / 48);
    const y = b.y + Math.floor(((Math.floor(j / 48) + 0.5) * b.h) / 64);
    if (m[x + y * w] < 128) continue;
    a[j] = 255;
    n++;
  }
  if (n < 0.09 * a.length || n > 0.86 * a.length) return;
  const holes: ReturnType<typeof counter>[] = [];
  visitLetteringCounters(a.slice(), 48, (q, size) => {
    if (size >= 25) holes.push(counter(q, size));
  });
  if (
    holes.length > 2 ||
    (holes.length > 1 && holes.some((c) => Math.abs(c.angle) > 1 / 3))
  )
    return;
  // Three adjacent slices around each third distinguish opposing openings.
  const axis = [17, 20, 23, 37, 40, 43].map((row) => center(a, row));
  if (!axis.every(Number.isFinite)) return;
  const padded = new Uint8Array(50 * 66);
  for (let i = 0; i < 64; i++)
    padded.set(a.subarray(i * 48, i * 48 + 48), 51 + i * 50);
  return {
    a: padded,
    axis,
    holes,
    n,
    aspect: b.w / b.h,
    d: letteringDistances(padded, 50),
  };
}
type Shape = NonNullable<ReturnType<typeof numeralShape>>;
function near(a: Shape, b: Shape) {
  let sum = 0;
  for (let j = 0; j < a.a.length; j++) if (a.a[j]) sum += b.d[j];
  return sum / (a.n * 12);
}
function countersAgree(a: Shape, b: Shape) {
  return (
    a.holes.length === b.holes.length &&
    a.holes.every((p, i) => {
      const t = b.holes[i];
      return (
        Math.abs(t.x - p.x) <= 6 &&
        Math.abs(t.y - p.y) <= 8 &&
        Math.abs(t.angle - p.angle) <= 1 / 3
      );
    })
  );
}
export function matchedNumeral(a: Shape, b: Shape) {
  if (Math.max(a.aspect, b.aspect) > 1.55 * Math.min(a.aspect, b.aspect))
    return false;
  if (!countersAgree(a, b)) return false;
  let total = 0;
  for (let j = 0; j < a.axis.length; j++) {
    const shift = Math.abs(a.axis[j] - b.axis[j]);
    if (shift > 6) return false;
    total += shift;
  }
  return total <= 3 * a.axis.length && near(a, b) + near(b, a) <= 3;
}

// A detached point on the same axis distinguishes an exclamation mark
// from a stem, a slash, and a pair of unrelated ornaments.
function axes(stem: TitleIsland, w: number) {
  const n = stem.indices.length;
  let yy = 0,
    xy = 0;
  for (const i of stem.indices) {
    const y = Math.floor(i / w) - stem.cy;
    yy += y * y;
    xy += y * ((i % w) - stem.cx);
  }
  const slope = xy / yy;
  let radius = 0;
  for (const i of stem.indices) {
    const y = Math.floor(i / w) - stem.cy;
    radius = Math.max(radius, Math.abs((i % w) - stem.cx - y * slope));
  }
  if (Math.abs(slope) > 0.25 || radius > (n / stem.h) * 0.89) return;
  return slope;
}
export function exclamation(stem: TitleIsland, dot: TitleIsland, w: number) {
  const gap = (dot.y - stem.y - stem.h) / stem.h;
  if (gap < 0.035 || gap > 0.32 || stem.w > stem.h * 0.5) return false;
  const tilt = axes(stem, w);
  if (tilt === undefined) return false;
  const ratio = dot.indices.length / stem.indices.length;
  return (
    ratio > 0.07 &&
    ratio < 0.4 &&
    dot.w < dot.h * 1.9 &&
    dot.h < dot.w * 1.5 &&
    dot.indices.length > 0.58 * dot.w * dot.h &&
    Math.abs(stem.cx + tilt * (dot.cy - stem.cy) - dot.cx) < dot.w * 0.4
  );
}

function rows(m: Uint8Array, w: number, start: number, end: number) {
  let top = m.length / w,
    bottom = -1;
  for (let y = 0; y < m.length / w; y++) {
    for (let x = start; x < end; x++) {
      if (m[y * w + x] < 40) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { x: start, y: top, w: end - start, h: bottom - top + 1 };
}
function cells(m: Uint8Array, w: number) {
  const p = new Uint32Array(w),
    boxes: InkFrame[] = [];
  for (let i = 0; i < m.length; i++) if (m[i] >= 40) p[i % w]++;
  for (let x = 0; x < w; x++) {
    if (!p[x]) continue;
    const start = x;
    while (p[x]) x++;
    boxes.push(rows(m, w, start, x));
  }
  if (boxes.length !== 4) return;
  return boxes;
}
export function numeralCells(mask: Uint8Array, w: number, source: Shape) {
  const boxes = cells(mask, w);
  if (!boxes) return;
  const [n, a, b, last] = boxes;
  if (a.w < w * 0.15 || b.w < w * 0.15 || n.w >= a.w || last.w >= b.w * 0.5)
    return;
  const parts = titleIslands(mask, w, 1);
  const left = parts.filter((q) => q.x < a.x),
    right = parts.filter((q) => q.x >= last.x);
  if (left.length !== 1 || right.length !== 2) return;
  const [dot, stem] = right.sort((p, q) => q.y - p.y);
  if (!exclamation(stem, dot, w)) return;
  const printed = numeralShape(mask, w, left[0]);
  if (printed && matchedNumeral(source, printed)) return [a, b];
}
