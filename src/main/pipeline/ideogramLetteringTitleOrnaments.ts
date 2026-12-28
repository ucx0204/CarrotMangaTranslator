import {
  printStarCaps,
  prepareStarCaps,
  type CapInput,
  type CapColors,
} from "./ideogramLetteringStarCaps";
type Caps = ReturnType<typeof prepareStarCaps>;
import type { InkFrame } from "./ideogramLetteringEdges";
import type { PNG } from "pngjs";
import { letteringDistances } from "./ideogramLetteringEffects";
import {
  titleEmblems,
  starProfile,
  type TitleEmblems,
} from "./ideogramLetteringTitleEmblems";
import type { RGB } from "./ideogramLetteringPixels";

type Point = { x: number; y: number };
type Mark = Point & { r: number; angle?: number };
type Rule = TitleEmblems["lines"][number];
type Field = {
  w: number;
  h: number;
  d: Uint16Array;
  marks: Mark[];
  rules: Rule[];
};
function room(a: Field, x: number, y: number) {
  return a.d[y * a.w + x] / 12;
}
function frame(a: Field, x: number, y: number) {
  return Math.min(x, y, a.w - 1 - x, a.h - 1 - y);
}
// Reject counters and tight pockets. A star in the center of a closed
// Hangul consonant would change the shape of the letter.
function open(a: Field, x: number, y: number, r: number) {
  if (a.marks.some((m) => Math.hypot(x - m.x, y - m.y) < r + m.r + 5))
    return false;
  const { d, w } = a,
    last = d.length - w;
  rays: for (const step of [-1, 1, -w, w, w - 1, w + 1, -w + 1, -w - 1]) {
    let k = y * w + x;
    while (k > w && k < last && k % w > 0 && k % w < w - 1) {
      if (d[k] < 24) continue rays;
      k += step;
    }
    return true;
  }
  return false;
}
function clearRule(a: Field, line: Rule) {
  const { first, last, y } = line;
  const reach = Math.round(a.h * 0.057);
  let row = y,
    score = 5;
  for (let j = Math.max(3, y - reach); j <= Math.min(a.h - 4, y + reach); j++) {
    let distance = Infinity;
    for (let x = first; x <= last; x++)
      distance = Math.min(distance, room(a, x, j));
    if (
      distance > score ||
      (distance === score && Math.abs(j - y) < Math.abs(row - y))
    ) {
      row = j;
      score = distance;
    }
  }
  if (score > 5) return { ...line, y: row };
}
function crescentClear(a: Field, m: Mark, angle: number) {
  for (let j = -14; j <= 14; j++) {
    const t = angle + (Math.PI * j) / 26,
      x = Math.round(m.x + m.r * Math.cos(t)),
      y = Math.round(m.y + m.r * Math.sin(t));
    if (room(a, x, y) < 9.5 + m.r * 0.15) return false;
  }
  return open(a, m.x, m.y, m.r);
}
function moon(a: Field, u: number, v: number, radius: number, angle: number) {
  const max = radius * 2.1;
  let best: Mark | undefined,
    score = Infinity;
  function consider(shrink: number) {
    const r = radius * shrink;
    for (let y = v - Math.floor(max); y <= v + max; y += 2) {
      const aligned = Math.min(0, ...a.rules.map((q) => Math.abs(q.y - y) - r));
      for (let x = u - Math.floor(max); x <= u + max; x += 2) {
        const shift = Math.sqrt((x - u) ** 2 + (y - v) ** 2);
        const cost = shift + radius * (1 - shrink) * 1.2 + aligned * 0.86;
        if (cost >= score || shift > max || frame(a, x, y) < r * 1.17 + 10)
          continue;
        const m = { x, y, r, angle };
        if (!crescentClear(a, m, angle)) continue;
        best = m;
        score = cost;
      }
    }
  }
  for (const shrink of [1, 0.88, 0.76]) consider(shrink);
  if (best) a.marks.push(best);
}
function sparkle(a: Field, u: number, v: number, radius: number) {
  const span = Math.round(Math.min(a.h * 0.1, 2.72 * radius));
  let high = -Infinity,
    best: Mark | undefined;
  for (let y = v - span; y <= v + span; y++)
    for (let x = u - span; x <= u + span; x++) {
      const shift = Math.sqrt((x - u) ** 2 + (y - v) ** 2);
      if (shift > span || frame(a, x, y) < 12) continue;
      const clear = Math.min(frame(a, x, y) - 8, room(a, x, y) - 6.3);
      const r = Math.min(radius, clear);
      if (r < radius * 0.76 || r < 5) continue;
      const score =
        (r - radius) * 2.35 - shift * 0.66 + Math.min(4, clear - radius) * 0.22;
      if (score < high || !open(a, x, y, r)) continue;
      high = score;
      best = { x, y, r };
    }
  if (best) a.marks.push(best);
}
// Fit the separators into the current layer. An obscured line or an
// abbreviated fragment at the end of a crescent is omitted as a unit.
function shortenRules(a: Field) {
  for (const l of a.rules)
    for (const m of a.marks) {
      if (Math.abs(l.y - m.y) >= m.r) continue;
      if (m.x - l.first < 3.6 * m.r) l.first = Math.max(l.first, m.x);
      if (l.last - m.x < 3.6 * m.r) l.last = Math.min(l.last, m.x);
    }
}
function place(a: Field, plan: TitleEmblems) {
  const { f, stars, lines, moons, eight } = plan;
  const scale = Math.min(a.w / f.w, a.h / f.h);
  const x = (n: number) => Math.round(((n - f.x) * a.w) / f.w),
    y = (n: number) => Math.round(((n - f.y) * a.h) / f.h);
  for (const l of lines) {
    const line = clearRule(a, {
      ...l,
      first: x(l.first),
      last: x(l.last),
      y: y(l.y),
    });
    if (!line) return false;
    a.rules.push(line);
  }
  for (const m of moons) moon(a, x(m.x), y(m.y), 0.88 * m.r * scale, m.angle);
  shortenRules(a);
  for (const s of stars)
    if (eight || s.r >= 6)
      sparkle(a, x(s.x), y(s.y), s.r * scale * (eight ? 1.08 : 1.22));
  return a.marks.length >= 2;
}
function fade(distance: number, reach: number) {
  if (distance <= 0) return 1;
  return distance >= reach ? 0 : 1 - distance / reach;
}
function paint(
  p: Uint8Array,
  k: number,
  color: RGB,
  fill: number,
  halo: number,
) {
  const i = k * 4,
    alpha = p[i + 3] / 255;
  const light = (1 - alpha) * halo,
    weight = fill + (1 - fill) * (alpha + light);
  if (!weight) return;
  for (let c = 0; c < 3; c++)
    p[i + c] = Math.round(
      ((1 - fill) * (p[i + c] * alpha + 255 * light) + fill * color[c]) /
        weight,
    );
  p[i + 3] = Math.round(weight * 255);
}
function rule(p: Uint8Array, a: Field, line: Rule) {
  const { first, last, y, color } = line;
  for (let x = first; x <= last; x++)
    for (let j = y - 8; j <= y + 8; j++) {
      const k = x + j * a.w;
      if (a.d[k] < 39) continue;
      let space = Infinity;
      for (const m of a.marks)
        space = Math.min(
          space,
          Math.sqrt((m.x - x) ** 2 + (m.y - j) ** 2) - m.r,
        );
      if (j === y && space < 2) continue;
      const edge = Math.min(x - first, last - x);
      const fill =
        (j === y ? 0.89 : Math.abs(j - y) === 1 ? 0.13 : 0) *
        fade(7 - edge, 6) *
        fade(5 - space, 3);
      const halo =
        0.83 *
        fade(15 - edge, 15) *
        fade(3 - space, 8) *
        fade(Math.abs(j - y), 9) ** 1.35;
      paint(p, k, color, fill, halo);
    }
}
// Octagonal symmetry limits supersampling to one eighth of a star.
// A small lookup table stores the number of covered subpixels plus one.
function starInk(r: number, eight: boolean) {
  const w = Math.ceil(r) + 2,
    values = new Uint8Array(w * w);
  return (x: number, y: number) => {
    const a = Math.max(Math.abs(x), Math.abs(y)),
      b = Math.min(Math.abs(x), Math.abs(y)),
      k = a * w + b;
    if (values[k]) return (values[k] - 1) / 25;
    let hits = 0;
    for (let u = -2; u <= 2; u++)
      for (let v = -2; v <= 2; v++)
        hits += Number(starProfile(a + u / 5, b + v / 5, eight) <= r);
    values[k] = hits + 1;
    return hits / 25;
  };
}
function mark(p: Uint8Array, a: Field, m: Mark, plan: TitleEmblems) {
  const { x, y, r, angle } = m;
  const sample = starInk(r, plan.eight);
  const halo = angle === undefined ? Math.min(13, 4 + r * 0.7) : 13;
  const limit = Math.ceil(r * (angle === undefined ? 1 : 1.16) + halo);
  for (let v = Math.max(3, y - limit); v <= Math.min(a.h - 4, y + limit); v++)
    for (
      let u = Math.max(3, x - limit);
      u <= Math.min(a.w - 4, x + limit);
      u++
    ) {
      const k = v * a.w + u,
        distance = Math.hypot(u - x, v - y);
      if (distance > limit || a.d[k] < 39) continue;
      let fill: number, light: number;
      if (angle === undefined) {
        fill = distance <= r + 1 ? sample(u - x, v - y) : 0;
        light = fade(distance - r * 0.74, halo);
      } else {
        const t =
          (Math.cos(angle) * (u - x) + Math.sin(angle) * (v - y)) /
          Math.max(0.1, distance);
        const width = fade(1 - t, 1.21) * r * 0.121;
        const edge = Math.abs(distance - r) - width;
        fill = fade(edge + 0.5, 1) * fade(1 - (t + 0.19) * 7, 1);
        light = Math.max(
          fade(edge - 0.2 * halo, halo) * fade(1 - (t + 0.48) * 4, 1),
          0.46 * fade(distance, r),
        );
      }
      paint(p, k, plan.color, fill, light * fade(7 - frame(a, u, v), 4));
    }
}
// Both previews use their own final ink. No neighboring pixels, Japanese
// strokes, erased page, or guide bitmap are carried into a generated layer.
function printTitleOrnaments(
  layer: PNG,
  plan: TitleEmblems,
  caps: Caps,
  colors?: CapColors,
) {
  const { width: w, height: h, data: p } = layer;
  // The distance pass reads byte i before writing word i. The upper
  // half therefore remains available until its last input has been read.
  const distances = new Uint16Array(w * h);
  const mask = new Uint8Array(distances.buffer, w * h, w * h);
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    if (p[k + 3] >= 64 && Math.min(p[k], p[k + 1], p[k + 2]) < 221)
      mask[i] = 255;
  }
  if (!mask.includes(255)) return;
  const a: Field = {
    w,
    h,
    d: letteringDistances(mask, w, distances),
    marks: [],
    rules: [],
  };
  if (!place(a, plan)) return;
  for (const l of a.rules) rule(p, a, l);
  for (const m of a.marks) mark(p, a, m, plan);
  if (caps && colors) printStarCaps(layer, a, caps, starInk, colors);
}

export function titleDecoration(
  src: PNG,
  f: InkFrame,
  text: string,
  input?: CapInput,
) {
  const plan = titleEmblems(src, f, text);
  if (!plan) return;
  const caps = input && prepareStarCaps(src, plan, input);
  return (layer: PNG, paint?: { colors: CapColors }) =>
    printTitleOrnaments(layer, plan, caps, paint?.colors);
}
