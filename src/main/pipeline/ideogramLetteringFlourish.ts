import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { clamp } from "./sourceFontSizeMath";
import type { InkFrame } from "./ideogramLetteringEdges";
type Tip = {
  x: number;
  y: number;
  vertical: boolean;
  sign: number;
  wide: number;
};
// Locate caps only when the shaft, shoulder and terminal all agree. A
// crossbar or a neighboring stem should not become a new ornament.
function span(mask: Uint8Array, pos: number, step: number, limit: number) {
  let lo = 0,
    hi = 0;
  while (mask[pos + step * (lo - 1)] >= 128 && lo > -limit) lo--;
  while (mask[pos + step * (hi + 1)] >= 128 && hi < limit) hi++;
  return [hi - lo + 1, (lo + hi) / 2];
}
function detect(
  mask: Uint8Array,
  w: number,
  vertical: boolean,
  unit: number,
  tips: Tip[],
) {
  const height = mask.length / w;
  const step = vertical ? w : 1,
    across = vertical ? 1 : w,
    len = vertical ? height : w,
    count = vertical ? w : height;
  const base = Math.round(unit * 0.65);
  function candidate(j: number, u: number, sign: number) {
    const pos = j * across + u * step;
    const [wide, off] = span(mask, pos - step * sign * base, across, unit * 2);
    if (Math.abs(off) > 2 || wide < unit * 0.45 || wide > unit * 2.1) return;
    const [inner, drift] = span(
      mask,
      pos - step * sign * Math.round(base * 2),
      across,
      unit * 2,
    );
    if (
      Math.abs(drift) > wide * 0.36 ||
      inner < wide * 0.55 ||
      inner > wide * 1.55
    )
      return;
    const [cap, tipOffset] = span(
      mask,
      pos - step * sign * 2,
      across,
      unit * 2,
    );
    if (
      Math.abs(tipOffset) > wide * 0.24 ||
      cap < 0.6 * wide ||
      cap > 1.4 * wide
    )
      return;
    const x = pos % w,
      y = Math.floor(pos / w);
    const conflict = tips.some(
      (t) => (t.x - x) ** 2 + (t.y - y) ** 2 < unit ** 2,
    );
    if (conflict) return;
    tips.push({ x, y, vertical, sign, wide });
  }
  for (let j = 1; j < count - 1; j++)
    for (let a = 1; a < len - 1; a++) {
      if (mask[j * across + a * step] < 128) continue;
      const start = a;
      while (a < len && mask[j * across + a * step] >= 128) a++;
      const end = a - 1;
      if (end - start < 1.75 * unit) continue;
      candidate(j, start, -1);
      candidate(j, end, 1);
      if (tips.length > 96) return;
    }
}
function sample(data: Uint8Array, x: number, y: number, w: number) {
  const a = Math.floor(x),
    b = Math.floor(y),
    t = x - a,
    u = y - b;
  const i = a + b * w;
  if (a < 0 || a >= w - 1 || b < 0 || b >= data.length / w - 1) return 0;
  const upper = data[i] + t * (data[i + 1] - data[i]),
    lower = data[i + w] + t * (data[i + w + 1] - data[i + w]);
  return Math.round(upper + u * (lower - upper));
}
// A wide cap with ink extending past its center already has a serif or fork.
// Tapering again can split the terminal or put a barb in the fork.
function keepTerminal(mask: Uint8Array, w: number, t: Tip) {
  if (!clearTip(t, w, mask.length / w, t.wide, t.wide)) return false;
  const pos = t.y * w + t.x,
    step = t.sign * (t.vertical ? w : 1),
    across = t.vertical ? 1 : w;
  const [width] = span(mask, pos - 2 * step, across, t.wide);
  if (width < t.wide * 1.15) return false;
  const nose = pos + step * Math.round(t.wide * 0.15),
    d = across * Math.round(t.wide * 0.4);
  if (Math.max(mask[nose - d], mask[nose + d]) < 128) return false;
  if (!t.vertical) t.x += t.sign * Math.round(t.wide / 4);
  return true;
}
function clearTip(tip: Tip, w: number, h: number, n: number, r: number) {
  const { x, y, sign, vertical: v } = tip;
  const transverse = v ? Math.min(x, w - 1 - x) : Math.min(y, h - 1 - y);
  const front = v ? h - 1 - y : w - 1 - x,
    rear = v ? y : x;
  if (transverse < r) return false;
  return sign > 0
    ? front >= n * 0.38 && rear >= n
    : rear >= n * 0.38 && front >= n;
}
function taper(
  src: Uint8Array,
  dst: Uint8Array,
  w: number,
  unit: number,
  tip: Tip,
) {
  const { x: x0, y: y0, vertical: v, sign, wide } = tip;
  const axis = v ? w : 1,
    cross = v ? 1 : w;
  const n = Math.round(1.95 * unit),
    r = Math.floor(wide * 0.82);
  if (wide > 1.65 * unit) return;
  if (!clearTip(tip, w, dst.length / w, n, r)) return;
  const bend = (v ? -sign : sign) * unit * 0.18;
  for (let j = -n; j < n * 0.38; j++)
    for (let k = -r; k <= r; k++) {
      const i = x0 + y0 * w + axis * sign * j + cross * k;
      if (!src[i] && j > unit * 0.45) continue;
      const f =
        clamp(1 + j / n, 0, 1) ** 2 *
        clamp(3.3 - Math.abs(k / wide) * 4.1, 0, 1);
      const dx = j - (0.36 * unit - Math.abs(k) * 1.17) * f;
      const dy = k * (1 + 0.4 * f) + bend * f;
      const x = x0 + (v ? dy : sign * dx),
        y = y0 + (v ? sign * dx : dy);
      dst[i] = sample(src, x, y, w);
    }
}
function dot(dst: Uint8Array, w: number, x: number, y: number, r: number) {
  const rad = Math.ceil(r + 1);
  for (let j = Math.round(y) - rad; j <= y + rad; j++)
    for (let i = Math.round(x) - rad; i <= x + rad; i++) {
      const d = Math.sqrt((i - x) ** 2 + (j - y) ** 2),
        k = j * w + i;
      dst[k] = Math.max(dst[k], Math.round(255 * clamp(0.5 + r - d, 0, 1)));
    }
}
// A tapering spiral fits only if its full path and the surrounding
// clearance remain inside the display frame, away from other ink.
function swirl(
  dst: Uint8Array,
  w: number,
  f: InkFrame,
  tip: Tip,
  u: number,
  lean: number,
  fine = false,
) {
  const { x, y, sign } = tip;
  if (tip.wide > 1.44 * u) return false;
  const path = [];
  function blocked(a: number, b: number, r: number) {
    for (let j = 0; j < 9; j++) {
      const distance = j ? r + u * 0.3 : 0;
      const k =
        Math.round(a + Math.cos((j * Math.PI) / 4) * distance) +
        w * Math.round(b + Math.sin((j * Math.PI) / 4) * distance);
      if (dst[k] > 20) return true;
    }
    return false;
  }
  const density = fine ? Math.max(64, Math.ceil(u * 4)) : 64;
  const scale = fine ? Math.min(1, tip.wide / (0.59 * u)) : 1;
  for (let t = 0; t <= 1.001; t += 1 / density) {
    const theta = 1.8 * Math.PI * t,
      rad = u * (0.7 - 0.5 * t);
    const along =
      sign * (rad * Math.sin(theta) + u * (0.65 - 0.89 * Math.exp(-t * 11)));
    const cross = lean * (rad * Math.cos(theta) - u * 0.7);
    const a = x + along,
      b = y + cross;
    const r =
      u *
      scale *
      (0.05 + 0.205 * (1 - t) ** 2 + 0.047 * Math.exp(-((t - 1) ** 2) * 930));
    const margin = Math.min(
      a - f.x,
      b - f.y,
      f.x + f.w - 1 - a,
      f.y + f.h - 1 - b,
    );
    if (margin < r + 0.72 * u) return false;
    if (t > 0.13 && blocked(a, b, r)) return false;
    path.push({ a, b, r });
  }
  for (const p of path) dot(dst, w, p.a, p.b, p.r);
  return true;
}
// Tabulate separable sine waves per axis. Both the subpixel silhouette and
// the model color lookup must follow the same bend. Keeping only these small
// tables avoids a full-resolution displacement field.
function waves(
  length: number,
  u: number,
  a: number,
  b: number,
  c: number,
  d: number,
) {
  const v = new Float64Array(length * 8);
  for (let i = 0; i < length; i++) {
    const k = i * 8,
      t = i / u;
    v[k] = Math.cos(t * a);
    v[k + 1] = Math.sin(t * a);
    v[k + 2] = Math.cos(t * b);
    v[k + 3] = Math.sin(t * b);
    v[k + 4] = Math.cos(t * c);
    v[k + 5] = Math.sin(t * c);
    v[k + 6] = Math.cos(t * d);
    v[k + 7] = Math.sin(t * d);
  }
  return v;
}
function bow(
  dst: Uint8Array,
  src: Uint8Array,
  f: InkFrame,
  w: number,
  u: number,
) {
  const h = waves(w, u, 0.1, 0.54, 0.54, 0.22);
  const v = waves(src.length / w, u, 0.46, 0.1, 0.17, -0.58);
  const point = new Float64Array(2);
  function project(x: number, y: number) {
    const edge = Math.min(x - f.x, y - f.y, f.x + f.w - x, f.y + f.h - y);
    const fade = clamp((edge - 4) / u, 0, 1) * u;
    const a = x * 8,
      b = y * 8;
    const dx =
      (h[a + 1] * v[b] + h[a] * v[b + 1]) * 0.422 +
      (h[a + 2] * v[b + 2] - h[a + 3] * v[b + 3]) * 0.11;
    const dy =
      (h[a + 5] * v[b + 4] + h[a + 4] * v[b + 5]) * 0.208 +
      (h[a + 6] * v[b + 6] - h[a + 7] * v[b + 7]) * 0.092;
    point[0] = x + fade * dx;
    point[1] = y + fade * dy;
  }
  for (let y = f.y + 2; y < f.y + f.h - 2; y++)
    for (let x = f.x + 2; x < f.x + f.w - 2; x++) {
      project(x, y);
      dst[y * w + x] = sample(src, point[0], point[1], w);
    }
  return (i: number) => {
    project(i % w, Math.floor(i / w));
    return Math.round(point[0]) + w * Math.round(point[1]);
  };
}

// Before painting, the distance buffer can hold two alpha planes and the
// untouched RGBA layer can serve as a flood-fill queue. Do not keep a bend
// that joins strokes, loses a jamo or closes its counter.
export function flourish(
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  u: number,
  buffer: Uint16Array,
  pixels: Uint8Array,
  preserveCaps?: boolean,
) {
  if (
    mask.length * 4 !== pixels.length ||
    pixels.byteOffset % 4 ||
    u < 9 ||
    3 * u > Math.min(f.h, f.w)
  )
    return;
  const tips: Tip[] = [];
  detect(mask, w, false, u, tips);
  detect(mask, w, true, u, tips);
  if (!tips.length || tips.length > 96) return;
  const dst = new Uint8Array(buffer.buffer, buffer.byteOffset, mask.length);
  dst.set(mask);
  for (const t of tips)
    if (!preserveCaps || !keepTerminal(mask, w, t)) taper(mask, dst, w, u, t);
  curl(tips, dst, w, f, u);
  const second = new Uint8Array(
    buffer.buffer,
    buffer.byteOffset + mask.length,
    mask.length,
  );
  second.fill(0);
  const locate = bow(second, dst, f, w, u);
  const todo = new Uint32Array(pixels.buffer, pixels.byteOffset, mask.length);
  const keep = safe(mask, second, dst, w, todo);
  if (keep) mask.set(second);
  pixels.fill(0);
  return keep ? locate : undefined;
}

function curl(tips: Tip[], dst: Uint8Array, w: number, f: InkFrame, u: number) {
  const used: Tip[] = [];
  for (const tip of tips.sort(
    (a, b) => room(b, dst, w, f, u) - room(a, dst, w, f, u),
  )) {
    if (used.length >= Math.max(1, Math.round(f.w / (u * 12)))) break;
    const v = tip.sign;
    if (
      tip.vertical ||
      Math.min(tip.x - f.x, f.x + f.w - tip.x) < u * 2.05 ||
      used.some(
        (k) => Math.abs(tip.x - k.x) < u * 7 && Math.abs(tip.y - k.y) < u * 5,
      )
    )
      continue;
    const width = u * (0.98 + 0.12 * Math.sin(tip.x / u));
    if (swirl(dst, w, f, tip, width, v) || swirl(dst, w, f, tip, width, -v)) {
      used.push(tip);
    }
  }
}
function room(t: Tip, mask: Uint8Array, w: number, f: InkFrame, u: number) {
  let space = 0;
  for (let a = 0; a < 50; a++) {
    const x = Math.round(t.x + t.sign * u * (0.6 + 0.24 * (a % 5))),
      y = Math.round(t.y + u * 0.38 * (Math.floor(a / 5) - 4.5));
    if (
      x < f.x + u * 0.65 ||
      y < f.y + u * 0.65 ||
      x > f.x + f.w - u * 0.65 ||
      y > f.y + f.h - u * 0.65
    )
      continue;
    if (mask[y * w + x] < 32) space++;
  }
  return space;
}
export function letteringEnclosures(
  mask: Uint8Array,
  marks: Uint8Array,
  w: number,
  todo: Uint32Array,
  ink: boolean,
) {
  for (let i = 0; i < mask.length; i++)
    marks[i] = Number(mask[i] >= 128 !== ink);
  let count = 0,
    min = Infinity;
  visitLetteringCounters(
    marks,
    w,
    (_, n) => {
      if (n < 14) return;
      count++;
      min = Math.min(min, n);
    },
    todo,
  );
  return { count, min };
}
function safe(
  src: Uint8Array,
  next: Uint8Array,
  marks: Uint8Array,
  w: number,
  todo: Uint32Array,
) {
  for (const ink of [true, false]) {
    const before = letteringEnclosures(src, marks, w, todo, ink),
      after = letteringEnclosures(next, marks, w, todo, ink);
    if (before.count !== after.count || after.min < before.min * 0.72)
      return false;
  }
  return true;
}

export function flourishTitle(
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  arc: { x: number; y: number; size: number },
  buffer: Uint16Array,
  pixels: Uint8Array,
) {
  if (mask.length * 4 !== pixels.length || pixels.byteOffset % 4) return;
  const u = Math.round(f.w * arc.size);
  if (u < 24) return;
  const x = f.x + arc.x * f.w + u * 1.44,
    y = f.y + arc.y * f.h - u * 0.85;
  const tips: Tip[] = [];
  detect(mask, w, false, u * 0.37, tips);
  const near = tips.filter(
    (t) => t.sign === -1 && Math.hypot(t.x - x, t.y - y) < 0.35 * u,
  );
  if (near.length !== 1) return;
  const dst = new Uint8Array(buffer.buffer, buffer.byteOffset, mask.length);
  dst.set(mask);
  if (!swirl(dst, w, f, near[0], u, -1, true)) return;
  const marks = new Uint8Array(
    buffer.buffer,
    buffer.byteOffset + mask.length,
    mask.length,
  );
  const todo = new Uint32Array(pixels.buffer, pixels.byteOffset, mask.length);
  if (safe(mask, dst, marks, w, todo)) mask.set(dst);
  pixels.fill(0);
}
