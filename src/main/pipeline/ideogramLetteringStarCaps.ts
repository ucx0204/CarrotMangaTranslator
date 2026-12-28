import { interpolateInk } from "./ideogramLetteringColors";
import { measureLetteringEffects } from "./ideogramLetteringEffects";
import { measureLetteringTrim } from "./ideogramLetteringTrim";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import {
  starProfile,
  type TitleEmblems,
} from "./ideogramLetteringTitleEmblems";
import type { PNG } from "pngjs";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { RGB } from "./ideogramLetteringPixels";

type Point = { x: number; y: number; r: number };
type Cap = Point & { color: RGB; score: number };
type Space = {
  w: number;
  h: number;
  d: Uint16Array;
  marks: Point[];
  rules: { y: number }[];
};
type Brush = (size: number, eight: boolean) => (x: number, y: number) => number;

// A printed star is joined to a fine rule on the right and blank on the left.
// Exclude that continuation when measuring the three free points.
function leadingRule(m: Uint8Array, w: number, at: number, r: number) {
  const step = Math.round(1.2 * r);
  let continuation = 0;
  for (let j = step; j < step + 5; j++) {
    if (m[at - j] || m[at - j - w] || m[at - j + w]) return;
    continuation += Number(m[at + j] || m[at + j - w] || m[at + j + w]);
  }
  return continuation >= 4;
}
// A shaft is 9 to 24 pixels across at its vertical peak. Precompute
// the symmetric four-point profile for pixel and half-pixel centers.
function stencil() {
  const values = new Float32Array(15 * 30);
  for (let y = 0; y < 30; y++)
    for (let x = 0; x < 15; x++)
      values[15 * y + x] = starProfile(x, y / 2, false);
  return values;
}
function score(
  m: Uint8Array,
  w: number,
  at: number,
  r: number,
  pattern: Float32Array,
  radius: number,
) {
  const step = Math.round(1.2 * r),
    half = Number(r % 1 === 0);
  let hit = 0,
    total = 0;
  for (let v = -step; v <= step; v++) {
    const row = 15 * Math.abs(2 * v + half);
    for (let u = -step; u <= step; u++) {
      if (u > 0 && Math.abs(v) <= 1) continue;
      const active = m[at + u + v * w];
      const inside = pattern[row + Math.abs(u)] <= radius;
      if (active || inside) total++;
      if (active && inside) hit++;
    }
  }
  return hit / total;
}
function sourceTip(
  m: Uint8Array,
  w: number,
  at: number,
  r: number,
  pattern: Float32Array,
) {
  let best = 0,
    size = 0;
  for (const k of [1.05, 1.2, 1.35]) {
    const hit = score(m, w, at, r, pattern, k * r);
    if (hit > best) {
      best = hit;
      size = k * r;
    }
  }
  if (best >= 0.76) return { r: size, score: best };
}
function plausible(m: Uint8Array, w: number, at: number, r: number) {
  return (
    r >= 4.5 &&
    r <= 12 &&
    m[at + 3] &&
    m[at - 3] &&
    !m[at - 14] &&
    leadingRule(m, w, at, r)
  );
}
function retain(accepted: Cap[], item: Cap) {
  const old = accepted.find(
    (c) => Math.hypot(item.x - c.x, item.y - c.y) < c.r,
  );
  if (!old) accepted.push(item);
  else if (old.score < item.score) Object.assign(old, item);
}
// Consume the temporary color field before the next ink overwrites it.
export function attachedStars(
  m: Uint8Array,
  w: number,
  f: InkFrame,
  color: RGB,
  ratio: number,
) {
  const accepted: Cap[] = [];
  if (ratio <= 3) return accepted;
  const pattern = stencil();
  let cost = 0;
  for (let x = f.x + 19; x < f.x + f.w - 20; x++)
    for (let y = f.y + 16; y < f.y + f.h - 16; y++) {
      if (!m[y * w + x]) continue;
      const top = y;
      while (y < f.y + f.h && m[y * w + x]) y++;
      if (y >= f.y + f.h - 14) continue;
      const r = (y - top) / 2,
        v = top + Math.floor(r),
        at = v * w + x;
      if (!plausible(m, w, at, r)) continue;
      if (++cost > 64) return [];
      const hit = sourceTip(m, w, at, r, pattern);
      if (hit) retain(accepted, { x, y: v, color, ...hit });
    }
  return accepted;
}
type Target = Point & { color: RGB };
function belongs(data: Uint8Array, i: number, rgb: RGB, limit = 76) {
  const j = i * 4;
  return (
    data[j + 3] === 255 &&
    Math.max(
      Math.abs(data[j] - rgb[0]),
      Math.abs(data[j + 1] - rgb[1]),
      Math.abs(data[j + 2] - rgb[2]),
    ) < limit
  );
}
function horizontal(p: Uint8Array, w: number, i: number, color: RGB) {
  for (let t = -6; t <= 17; t++) {
    let count = 0;
    for (let j = -2; j <= 2; j++) if (belongs(p, i + j * w + t, color)) count++;
    if ((t < -2 && count) || (t >= -1 && !count)) return false;
  }
  return true;
}

// Reject nearby rules, other ink, clipped tips and transparent gaps.
function room(p: Uint8Array, a: Space, pos: Point) {
  const { x, y, r } = pos,
    lim = Math.ceil(r + 3);
  if (
    a.marks.some((m) => Math.hypot(x - m.x, y - m.y) < r + m.r + 10) ||
    a.rules.some((l) => Math.abs(l.y - y) < r + 7)
  )
    return false;
  for (let u = -lim; u <= lim; u++)
    for (let v = -lim; v <= lim; v++) {
      if (u * u + v * v > lim * lim) continue;
      const k = (y + v) * a.w + x + u;
      if ((u < -3 || Math.abs(v) > 4) && a.d[k] === 0) return false;
      if (
        p[k * 4 + 3] < 148 &&
        starProfile(
          Math.max(0, Math.abs(u) - 0.5),
          Math.max(0, Math.abs(v) - 0.5),
          false,
        ) <= r
      )
        return false;
    }
  return true;
}
function ends(layer: PNG, a: Space, color: RGB, r: number) {
  const p = layer.data,
    w = a.w,
    h = a.h,
    pts: Target[] = [];
  for (let x = 16; x < w - 20; x++)
    for (let y = 16; y < h - 16; y++) {
      if (!belongs(p, x + y * w, color)) continue;
      const top = y;
      while (y < h && belongs(p, x + y * w, color)) y++;
      if (y - top < 2 || y - top > 8) continue;
      const mid = Math.floor((top + y) / 2);
      if (mid >= h - 16 || !horizontal(p, w, x + mid * w, color)) continue;
      const pos = { x, y: mid, r, color };
      if (room(p, a, pos)) pts.push(pos);
    }
  return pts;
}
function render(p: Uint8Array, w: number, t: Target, sample: Brush) {
  const lim = Math.ceil(t.r);
  const ink = sample(t.r, false);
  // Keep the solid center of a stroke. Only its pale edge can meet the new serif.
  const core = (255 - Math.min(...t.color)) / 3;
  for (let u = -lim; u <= lim; u++)
    for (let v = -lim; v <= lim; v++) {
      const k = ((t.y + v) * w + t.x + u) * 4,
        amount = ink(u, v);
      if (!amount || belongs(p, k / 4, t.color, core)) continue;
      for (let j = 0; j < 3; j++)
        p[k + j] = Math.round(p[k + j] + amount * (t.color[j] - p[k + j]));
    }
}

export type CapColors = Parameters<typeof interpolateInk>[0];
export type CapInput = { caps?: Cap[][]; p: LetteringPalette };
function halo(
  src: PNG,
  p: LetteringPalette,
  effects: ReturnType<typeof measureLetteringEffects>,
) {
  const result = measureLetteringTrim(src, p, 1, effects);
  if (!result || !("shoulder" in result) || typeof result.shoulder !== "number")
    return 0;
  return Math.min(result.bloom, result.shoulder ** 1.5);
}
export function prepareStarCaps(
  src: PNG,
  plan: TitleEmblems,
  { caps, p }: CapInput,
) {
  if (
    !caps ||
    caps.length !== 2 ||
    plan.eight ||
    plan.moons.length < 2 ||
    !plan.lines.length ||
    caps.some((q) => q.length < 3 || q.length > 10)
  )
    return;
  const effects = measureLetteringEffects(src, p, 1);
  if (!effects.white || !effects.soft) return;
  const one = halo(src, p, effects);
  const two = halo(src, { ...p, inks: [p.inks[1], p.inks[0]] }, effects);
  if (!one || !two) return;
  return { caps, plan, amount: [one, two] };
}
type Details = NonNullable<ReturnType<typeof prepareStarCaps>>;
function nearby(
  pts: Target[],
  placed: Target[],
  x: number,
  y: number,
  r: number,
) {
  let best: Target | undefined,
    dist = r * 8.5;
  for (const t of pts) {
    if (placed.some((p) => Math.hypot(p.x - t.x, p.y - t.y) < 5 * r)) continue;
    const d = Math.hypot(x - t.x, 1.35 * (y - t.y));
    if (d < dist) {
      best = t;
      dist = d;
    }
  }
  return best;
}
// Match each source mark to at most one well separated horizontal start.
function place(a: Space, layer: PNG, details: Details) {
  const { caps, plan } = details;
  const placed: Target[] = [];
  for (const set of caps) {
    const previous = placed.length;
    const sorted = set.slice().sort((left, right) => right.score - left.score);
    const r = Math.min(9, sorted[0].r);
    const pts = ends(layer, a, set[0].color, r);
    for (const src of sorted) {
      const x = ((src.x - plan.f.x) * a.w) / plan.f.w,
        y = ((src.y - plan.f.y) * a.h) / plan.f.h;
      const best = nearby(pts, placed, x, y, r);
      if (best) placed.push(best);
    }
    if (placed.length === previous) return [];
  }
  return placed;
}
// Only strengthen the measured white shoulder already present in the
// preview. Leave the stroke, tight gaps, pale fringe and bare paper intact.
function light(p: Uint8Array, a: Space, details: Details, colors: CapColors) {
  const rgb = new Float64Array(3),
    { w, h } = a;
  for (let i = 0; i < a.d.length; i++) {
    const k = i * 4,
      level = p[k + 3] / 255;
    if (level <= 0.25 || level >= 1 || a.d[i] <= 48 || a.d[i] > 180) continue;
    if (Math.min(p[k], p[k + 1], p[k + 2]) < 236) continue;
    interpolateInk(
      colors,
      ((i % w) + 0.5) / w,
      (Math.floor(i / w) + 0.5) / h,
      rgb,
    );
    for (let c = 0; c < 2; c++) {
      const base = details.caps[c][0].color;
      if (
        Math.max(
          Math.abs(rgb[0] - base[0]),
          Math.abs(rgb[1] - base[1]),
          Math.abs(rgb[2] - base[2]),
        ) > 56
      )
        continue;
      const t = Math.min(1, (level - 0.25) / 0.42);
      const rise = t * t * (3 - 2 * t);
      p[k + 3] = Math.round(
        255 * (level + details.amount[c] * (1 - level) * rise),
      );
      break;
    }
  }
}
export function printStarCaps(
  layer: PNG,
  a: Space,
  details: Details,
  sample: Brush,
  colors: CapColors,
) {
  const placed = place(a, layer, details);
  if (placed.length < 3) return;
  light(layer.data, a, details, colors);
  for (const t of placed) render(layer.data, a.w, t, sample);
}
