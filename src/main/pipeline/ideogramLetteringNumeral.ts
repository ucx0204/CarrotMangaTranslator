import type { PNG } from "pngjs";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { drawCell } from "./ideogramLetteringLayout";
import { contain, type LetteringLayout } from "./ideogramLetteringPlacement";
import { letteringDistances } from "./ideogramLetteringEffects";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import {
  exclamation,
  numeralCells,
  numeralShape,
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { numeralInk, printNumeralInk } from "./ideogramLetteringNumeralInk";

type MetallicPalette = {
  frame: InkFrame;
  inks: Pick<LetteringPalette["inks"][number], "hue" | "spread" | "width">[];
};

// A warm reflective face can have both brown shadows and yellow
// highlights. The white surround and connected components below are
// independent checks before any original ink is retained.
function warm(src: PNG) {
  const { data, width, height } = src,
    mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i,
      r = data[k],
      g = data[k + 1],
      b = data[k + 2];
    if (r > b + 20 && g < 240 && r > 53 && data[k + 3] > 250) mask[i] = 255;
  }
  return mask;
}

function separated(parts: TitleIsland[], width: number, unit: number) {
  if (parts.length !== 5) return false;
  const [head, a, b, last, other] = parts;
  const [dot, stem] = [last, other].sort((p, q) => q.y - p.y);
  return (
    a.x - head.x - head.w > unit * 0.7 &&
    last.x - b.x - b.w > unit * 0.7 &&
    a.x + a.w - b.x < unit * 0.25 &&
    head.h > 1.4 * Math.max(a.h, b.h) &&
    a.h > unit * 2 &&
    a.w < b.w * 1.6 &&
    b.w < a.w * 1.6 &&
    a.y > b.y &&
    Math.abs(a.y + a.h - b.y - b.h) < unit &&
    exclamation(stem, dot, width)
  );
}

function clearBorder(src: PNG, mask: Uint8Array) {
  // Mark one anti-aliased pixel, then require white paper all the way
  // around all three printed parts. No nearby artwork can fill a gap.
  const radius = letteringDistances(mask, src.width);
  const data = src.data;
  for (let i = 0; i < mask.length; i++) {
    if (!radius[i] || radius[i] > 48) continue;
    const k = i * 4;
    const low = Math.min(data[k], data[k + 1], data[k + 2], data[k + 3]);
    if (radius[i] <= 17) {
      if (low < 128 || data[k + 2] - data[k] > 16 || data[k + 3] < 250)
        return false;
      mask[i] = 1;
    } else if (low < 218) return false;
  }
  return true;
}

function uncut(src: PNG, p: TitleIsland, unit: number) {
  const dx = Math.min(p.x, src.width - p.x - p.w);
  const dy = Math.min(p.y, src.height - p.y - p.h);
  return Math.min(dx, dy) > unit * 0.42;
}
function assess(src: PNG, p: MetallicPalette) {
  const { inks, frame: f } = p;
  if (
    inks.length !== 1 ||
    inks[0].spread < 0.1 ||
    inks[0].hue < 0 ||
    inks[0].hue > 4
  )
    return;
  const unit = inks[0].width;
  if (f.w < 1.8 * f.h || unit < 12 || unit > 0.15 * f.h) return;
  const parts = titleIslands(
    warm(src),
    src.width,
    Math.ceil(unit * unit * 0.72),
  );
  if (
    !separated(parts, src.width, unit) ||
    !parts.every((b) => uncut(src, b, unit))
  )
    return;
  return { parts, unit };
}

function active(layout: LetteringLayout) {
  if (
    !layout.numbered ||
    !layout.title ||
    layout.vertical ||
    layout.balloon ||
    !layout.brush?.auto ||
    layout.brush.ink !== undefined
  )
    return false;
  return true;
}
export function titleNumeral(
  src: PNG,
  p: MetallicPalette,
  layout: LetteringLayout,
  placed: Uint8Array,
) {
  if (!active(layout) || placed.length !== src.width * src.height) return;
  return plan(src, p, placed);
}
function plan(src: PNG, p: MetallicPalette, placed: Uint8Array) {
  const spec = assess(src, p);
  if (!spec) return;
  const { parts, unit } = spec;
  const [head, a, b, last, other] = parts;
  const w = src.width,
    metal = new Uint8Array(placed.length),
    center = metal.slice();
  for (const island of [head, last, other])
    for (const j of island.indices) metal[j] = 255;
  if (!clearBorder(src, metal)) return;
  const signature = numeralShape(metal, w, head);
  if (!signature || !numeralCells(placed, w, signature)) return;
  for (const island of [a, b])
    for (const j of island.indices)
      if (src.data[j * 4 + 1] < 207) center[j] = 255;
  const span = b.x + b.w - a.x;
  const base = (a.y + a.h + b.y + b.h) / 2;
  const pigment = numeralInk(src, center, {
    x: a.x,
    y: b.y,
    w: span,
    h: a.y + a.h - b.y,
  });
  if (!pigment) return;
  const tilt = Math.max(
    -0.05,
    Math.min(0.05, ((b.cy - a.cy) / (b.cx - a.cx)) * 0.25),
  );
  return { src, unit, signature, metal, pigment, span, base, tilt, left: a.x };
}

type Numeral = NonNullable<ReturnType<typeof titleNumeral>>;
function project(mask: Uint8Array, box: InkFrame, b: Numeral, second: boolean) {
  const { src, span, base, left, tilt } = b;
  const w = src.width,
    h = src.height,
    unit = span / 2;
  const x = left + unit * (second ? 1.43 : 0.44),
    y = base - unit * (second ? 0.48 : 0.4);
  const target = {
    width: unit * (second ? 0.94 : 0.84),
    height: unit * (second ? 0.985 : 0.84),
  };
  const frame = { x: 0, y: 0, w, h };
  const glyph = contain(
    frame,
    x - w / 2,
    y - h / 2,
    second ? tilt / 2 : tilt,
    target,
    box,
    0.485,
  );
  const a = new Uint8Array(mask.length);
  drawCell(glyph, mask, a, w, h, { x: 1, y: 1 });
  return a;
}

// Refuse pressure that would bridge separate jamo or close an aperture.
function topology(
  a: Uint8Array,
  w: number,
  threshold: number,
  q: Uint32Array,
  marked: Uint8Array,
) {
  let n = 0;
  for (let i = 0; i < a.length; i++) marked[i] = Number(a[i] < threshold);
  visitLetteringCounters(
    marked,
    w,
    (_, size) => {
      if (size >= 5) n++;
    },
    q,
  );
  let holes = 0;
  for (let i = 0; i < a.length; i++) marked[i] = Number(a[i] >= threshold);
  visitLetteringCounters(
    marked,
    w,
    (_, size) => {
      if (size >= 5) holes++;
    },
    q,
  );
  return [n, holes];
}
function stable(first: Uint8Array, final: Uint8Array, width: number) {
  let x = width,
    y = final.length / width,
    end = 0,
    bottom = 0;
  for (let i = 0; i < final.length; i++) {
    if (!final[i] && !first[i]) continue;
    const u = i % width,
      v = Math.floor(i / width);
    x = Math.min(x, u);
    y = Math.min(y, v);
    end = Math.max(end, u);
    bottom = Math.max(bottom, v);
  }
  if (
    x <= 0 ||
    y <= 0 ||
    end >= width - 1 ||
    bottom >= final.length / width - 1 ||
    x > end
  )
    return false;
  const w = end - x + 3,
    n = w * (bottom - y + 3),
    before = new Uint8Array(n),
    after = new Uint8Array(n);
  for (let j = y; j <= bottom; j++) {
    const p = j * width + x,
      at = (j - y + 1) * w + 1;
    before.set(first.subarray(p, p + w - 2), at);
    after.set(final.subarray(p, p + w - 2), at);
  }

  const q = new Uint32Array(after.length),
    m = new Uint8Array(after.length);
  const [parts, holes] = topology(before, w, 128, q, m);
  return [48, 128, 208].every((t) => {
    const [n, k] = topology(after, w, t, q, m);
    return parts === n && holes === k;
  });
}
function press(
  a: Uint8Array,
  b: Uint8Array,
  w: number,
  unit: number,
  d: Uint16Array,
) {
  const result = new Uint8Array(a.length);
  for (const m of [a, b]) {
    letteringDistances(m, w, d);
    const width = unit * (m === a ? 0.12 : 0.114);
    for (let i = 0; i < m.length; i++) {
      const value = Math.round((width + 1 - d[i] / 12) * 255);
      result[i] = Math.max(result[i], m[i], Math.min(255, value));
    }
  }
  for (let i = 0; i < a.length; i++) a[i] = Math.max(a[i], b[i]);
  if (stable(a, result, w)) return result;
}
export function printNumeral(
  layer: PNG,
  mask: Uint8Array,
  s: Numeral,
  d: Uint16Array,
) {
  const { width: w, height: h } = s.src;
  if (layer.width !== w || layer.height !== h || w * h !== mask.length)
    return false;
  const cells = numeralCells(mask, w, s.signature);
  if (!cells) return false;
  const first = project(mask, cells[0], s, false);
  const second = project(mask, cells[1], s, true);
  const next = press(first, second, w, s.unit, d);
  if (!next || next.some((v, i) => v && s.metal[i])) return false;
  printNumeralInk(layer, s.src, next, d, s.metal, s.pigment, s.unit);
  return true;
}
