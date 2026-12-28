import type { PNG } from "pngjs";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { RGB } from "./ideogramLetteringPixels";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Point = { x: number; y: number };
type Disc = Point & { r: number; color: RGB };
type Star = Disc & { eight: boolean; score: number; contrast: number };
type Crescent = Disc & { angle: number };
type Shape = Point & { w: number; h: number; ink: number };

// The profile is normalized to the longest rays. The second pair of rays
// on an eight-point star rises from the shoulder of each long point.
export function starProfile(a: number, b: number, eight: boolean) {
  const x = Math.max(Math.abs(a), Math.abs(b)),
    y = Math.min(Math.abs(a), Math.abs(b));
  return eight
    ? Math.min(x + 6.28 * y, (x - 0.32 * y) / 0.244)
    : Math.pow(x ** 0.65 + y ** 0.65, 1 / 0.65);
}
function shape(q: Uint32Array, n: number, w: number) {
  let left = w,
    right = 0,
    top = Infinity,
    bottom = 0,
    x = 0,
    y = 0;
  for (let j = 0; j < n; j++) {
    const i = q[j],
      u = i % w,
      v = Math.floor(i / w);
    x += u;
    y += v;
    left = Math.min(left, u);
    right = Math.max(right, u);
    top = Math.min(top, v);
    bottom = Math.max(bottom, v);
  }
  return {
    w: right - left + 1,
    h: bottom - top + 1,
    x: x / n,
    y: y / n,
    ink: n,
  };
}
function tint(src: PNG, q: Uint32Array, s: Shape, r: number) {
  const { width: w, data: p } = src;
  const color: RGB = [0, 0, 0];
  let total = 0;
  for (let j = 0; j < s.ink; j++) {
    const i = q[j];
    if (Math.abs((i % w) - s.x) > r || Math.abs(Math.floor(i / w) - s.y) > r)
      continue;
    for (let k = 0; k < 3; k++) color[k] += p[i * 4 + k];
    total++;
  }
  if (total < 5) return;
  for (let k = 0; k < 3; k++) color[k] = Math.round(color[k] / total);
  return color;
}
function fit(s: Shape, w: number, q: Uint32Array, eight: boolean) {
  const { x, y, ink } = s,
    base = (s.w + s.h) * 0.25;
  let score = 0,
    r = 0;
  const samples = new Float32Array(ink);
  for (let j = 0; j < ink; j++)
    samples[j] = starProfile((q[j] % w) - x, Math.floor(q[j] / w) - y, eight);
  for (let d = 0.95 * base; d < 1.25 * base; d += 0.08 * base) {
    let ideal = 0,
      common = 0;
    for (let a = Math.ceil(x - d); a <= x + d; a++)
      for (let b = Math.ceil(y - d); b <= y + d; b++)
        ideal += Number(starProfile(a - x, b - y, eight) <= d);
    for (const v of samples) if (v <= d) common++;
    const hit = common / (ink + ideal - common);
    if (hit > score) {
      score = hit;
      r = d;
    }
  }
  return { score, r, eight };
}
function rim(src: PNG, s: Shape, r: number) {
  let lit = 0;
  for (let j = 0; j < 20; j++) {
    const a = j * Math.PI * 0.1;
    const x = Math.round(s.x + 1.18 * r * Math.cos(a)),
      y = Math.round(s.y + 1.18 * r * Math.sin(a));
    const k = 4 * (y * src.width + x),
      p = src.data;
    if (Math.min(p[k], p[k + 1], p[k + 2]) >= 189) lit++;
  }
  return lit >= 13;
}
function sparkle(
  src: PNG,
  q: Uint32Array,
  s: Shape,
  f: InkFrame,
): Star | undefined {
  if (
    Math.min(s.w, s.h) < 7 ||
    Math.max(s.w, s.h) > f.h * 0.125 ||
    s.w / s.h < 0.74 ||
    s.w / s.h > 1.31 ||
    s.ink < 21
  )
    return;
  const color = tint(src, q, s, 0.075 * (s.w + s.h));
  if (!color) return;
  const four = fit(s, src.width, q, false),
    eight = fit(s, src.width, q, true);
  const best = eight.score > four.score ? eight : four;
  if (best.score <= 0.69 || !rim(src, s, best.r)) return;
  return {
    x: s.x,
    y: s.y,
    ...best,
    color,
    contrast: Math.abs(eight.score - four.score),
  };
}
// Fit a circle to the ink itself. A crescent is a thin annulus covering
// roughly half a turn, with both ends tapering away from the heaviest side.
function circle(q: Uint32Array, w: number, s: Shape) {
  let xx = 0,
    yy = 0,
    xy = 0,
    xr = 0,
    yr = 0;
  for (let j = 0; j < s.ink; j++) {
    const u = (q[j] % w) - s.x,
      v = Math.floor(q[j] / w) - s.y,
      d = u * u + v * v;
    xx += u * u;
    xy += u * v;
    yy += v * v;
    xr += u * d;
    yr += v * d;
  }
  const det = 2 * (xx * yy - xy * xy);
  if (det < 1) return;
  const x = s.x + (xr * yy - xy * yr) / det,
    y = s.y + (yr * xx - xy * xr) / det;
  return { x, y, angle: Math.atan2(s.y - y, s.x - x) };
}
function crescent(src: PNG, q: Uint32Array, s: Shape): Crescent | undefined {
  const axis = circle(q, src.width, s);
  if (!axis) return;
  const { x, y, angle } = axis,
    n = s.ink;
  const radii = new Float32Array(n),
    arcs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = (q[i] % src.width) - x,
      v = Math.floor(q[i] / src.width) - y;
    const theta = Math.atan2(v, u) - angle;
    radii[i] = Math.hypot(u, v);
    arcs[i] = Math.atan2(Math.sin(theta), Math.cos(theta));
  }
  radii.sort();
  arcs.sort();
  const r = radii[Math.floor(n * 0.5)];
  const lo = arcs[Math.floor(n * 0.01)],
    hi = arcs[Math.floor(n * 0.99)];
  if (hi - lo < 2.5 || hi - lo > 3.4 || Math.abs(hi + lo) > 0.42) return;
  if (
    radii[0] < r * 0.8 ||
    radii[n - 1] > r * 1.18 ||
    Math.hypot(s.x - x, s.y - y) < r * 0.65
  )
    return;
  if (radii[Math.floor(n * 0.975)] - radii[Math.floor(n * 0.025)] > 0.28 * r)
    return;
  const color = tint(src, q, s, Infinity);
  if (color) return { ...axis, r, color };
}
function isolated(s: Shape, f: InkFrame, q: Uint32Array, w: number) {
  const ratio = s.ink / (s.w * s.h);
  if (ratio < 0.08 || ratio > 0.52 || Math.max(s.w, s.h) > f.h * 0.22)
    return false;
  for (let j = 0; j < s.ink; j++) {
    const x = (q[j] % w) - f.x,
      y = Math.floor(q[j] / w) - f.y;
    if (Math.min(x, y, f.w - 1 - x, f.h - 1 - y) < 3) return false;
  }
  return true;
}
function shapes(src: PNG, f: InkFrame) {
  const { width: w, height: h, data: p } = src;
  const marks = new Uint8Array(w * h);
  marks.fill(1);
  for (let y = f.y; y < f.y + f.h; y++)
    for (let i = y * w + f.x; i < y * w + f.x + f.w; i++) {
      if (
        p[4 * i + 3] >= 180 &&
        Math.max(p[4 * i], p[4 * i + 1], p[4 * i + 2]) <= 145
      )
        marks[i] = 0;
    }
  const stars: Star[] = [],
    moons: Crescent[] = [];
  let count = 0;
  visitLetteringCounters(marks, w, (q, n) => {
    if (n < 21 || n > f.h * f.h * 0.01) return;
    const s = shape(q, n, w);
    if (!isolated(s, f, q, w)) return;
    if (++count > 64) return;
    const star = sparkle(src, q, s, f);
    if (star) {
      stars.push(star);
      return;
    }
    if (Math.min(s.w, s.h) < 15 || s.ink > 0.26 * s.w * s.h) return;
    const moon = crescent(src, q, s);
    if (moon) moons.push(moon);
  });
  if (count <= 64) return { stars, moons };
}
// One glyph that resembles a star is insufficient. Require a matching
// family of distinct, isolated shapes before considering any ornament.
export function titleEmblems(src: PNG, f: InkFrame, text: string) {
  const rows = text.split("\n").length;
  if (rows < 2 || rows > 4 || f.h < 144 || f.w < 250) return;
  const list = shapes(src, f);
  if (!list) return;
  return matchingEmblems(src, f, rows, list);
}
function matchingEmblems(
  src: PNG,
  f: InkFrame,
  rows: number,
  list: NonNullable<ReturnType<typeof shapes>>,
) {
  const strong = list.stars.filter(
    (v) => v.r >= 6 && v.score > 0.8 && v.contrast > 0.09,
  );
  if (strong.length < 3 || strong.length > 12) return;
  const { eight, color } = strong[0];
  const matches = (s: Disc) =>
    s.color.every((v, i) => Math.abs(v - color[i]) < 30);
  if (strong.some((s) => s.eight !== eight || !matches(s))) return;
  const stars = list.stars
    .filter((s) => matches(s) && (s.eight === eight || s.r < 6))
    .sort((a, b) => b.r - a.r);
  const moons = list.moons.filter(
    (s) => matches(s) && s.r > stars[0].r * 2.3 && s.r < f.h * 0.1,
  );
  const lines = eight ? [] : horizontalRules(src, f, rows);
  if (!lines) return;
  const crescents =
    lines.length && moons.length >= 2 && moons.length <= rows ? moons : [];
  return { stars, moons: crescents, color, eight, lines, f };
}

type Rule = { y: number; first: number; last: number; color: RGB };
function brightRule(src: PNG, frame: InkFrame, y: number): Rule | undefined {
  const { width: w, data: a } = src,
    gap = Math.max(4, Math.round(frame.h * 0.013));
  const value = (k: number) =>
    (a[k * 4] + a[k * 4 + 1] * 2 + a[k * 4 + 2]) * 0.25;
  const isLine = (v: number, light: number) =>
    v >= 87 && v < 190 && light >= 218 && light - v >= 55;
  let first = Infinity,
    last = 0,
    n = 0,
    longest = 0,
    run = 0;
  const color: RGB = [0, 0, 0];
  for (let x = frame.x; x < frame.x + frame.w; x++) {
    const k = y * w + x,
      v = value(k),
      light = Math.min(value(k - w * gap), value(k + w * gap));
    const thin = isLine(v, light);
    if (!thin || value(k - w) < v || value(k + w) < v) {
      run = 0;
      continue;
    }
    first = Math.min(first, x);
    last = x;
    n++;
    longest = Math.max(longest, ++run);
    for (let c = 0; c < 3; c++) color[c] += a[k * 4 + c];
  }
  if (n < frame.w * 0.4 || longest < frame.w * 0.1) return;
  if (Math.min(first - frame.x, frame.x + frame.w - 1 - last) < 0.045 * frame.w)
    return;
  for (let i = 0; i < 3; i++) color[i] = Math.round(color[i] / n);
  return { y, first, last, color };
}
function horizontalRules(src: PNG, f: InkFrame, rows: number) {
  const lines: Rule[] = [];
  for (let y = f.y + Math.floor(0.16 * f.h); y < f.y + 0.84 * f.h; y++) {
    const line = brightRule(src, f, y);
    if (line) lines.push(line);
  }
  if (lines.length < 2 || lines.length !== rows - 1) return;
  const step = f.h / rows;
  for (const [i, l] of lines.entries()) {
    if (Math.abs(l.y - f.y - step * (i + 1)) > step * 0.24) return;
    if (l.color.some((c, j) => Math.abs(c - lines[0].color[j]) > 18)) return;
  }
  return lines;
}

export type TitleEmblems = NonNullable<ReturnType<typeof titleEmblems>>;
