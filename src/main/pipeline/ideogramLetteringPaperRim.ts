import { PNG } from "pngjs";
import { median } from "./sourceFontSizeMath";
import { letteringDistances } from "./ideogramLetteringEffects";

// Dark strokes can interrupt a pair of thin rules on white stock.
// Require repeated clearances on both sides of the printed strokes.
function tracks(src: PNG, span: number) {
  const { data, width: w, height: h } = src;
  const lines: Rule[] = [];
  for (let x = Math.floor(w * 0.15); x < w * 0.85; x++) {
    let hits = 0;
    const rows = new Uint8Array(h);
    for (let y = 0; y < h; y++) {
      const k = 4 * (y * w + x);
      const v = data[k + 1];
      if (
        v < 65 ||
        v > 200 ||
        data[k - 4 * span + 1] <= 218 ||
        data[k + 4 * span + 1] <= 218
      )
        continue;
      rows[y] = 1;
      hits++;
    }
    if (hits < h * 0.18) continue;
    const prev = lines.at(-1);
    if (prev && x - prev.x < span) {
      if (hits > prev.hits) lines.pop();
      else continue;
    }
    lines.push({ x, hits, rows });
  }
  return lines;
}
type Rule = { x: number; hits: number; rows: Uint8Array };
function gap(src: PNG, line: Rule, y: number, d: number, span: number) {
  const { width: w, height: h, data } = src;
  let found = 0;
  for (let j = 0; j < span; j++) found += line.rows[y - d * j];
  if (found < span - 0.25 * span) return 0;
  return clearance(data, w, h, line.x, y, d, span);
}
function clearance(
  data: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  d: number,
  span: number,
) {
  const v = (row: number) => data[(row * w + x) * 4 + 1];
  let at = y + d;
  while (at > 3 && at < h - 4 && v(at) > 200) at += d;
  if (at <= 3 || at >= h - 4 || Math.abs(at - y) > span * 4 + 1) return 0;
  if (v(y + d * Math.floor(Math.abs(at - y) * 0.5)) < 232) return 0;
  for (let i = 0; i < Math.floor(span / 2) && v(at) >= 50; i++) at += d;
  // A nearby gray mark is not a continuation of a black stroke.
  const solid = (i: number) =>
    i > 2 && i < h - 3 && v(i) < 50 && v(i + d) < 65 && v(i + 2 * d) < 65;
  if (!solid(at)) return 0;
  return Math.abs(at - y) - 1;
}
function interruption(src: PNG, line: Rule, span: number) {
  const { rows } = line,
    values: number[] = [];
  for (const d of [-1, 1]) {
    const n = values.length;
    for (let y = span; y < rows.length - span; y++) {
      if (!rows[y] || rows[y + d]) continue;
      const space = gap(src, line, y, d, span);
      if (space >= span && space <= span * 4) values.push(space);
    }
    if (values.length - n < 3) return;
  }
  const m = median(values);
  if (
    values.filter((v) => Math.abs(v - m) <= m * 0.2).length >=
    values.length * 0.8
  )
    return m;
}
export function measurePaperRim(src: PNG, height: number) {
  const span = Math.round(src.height * 0.007);
  if (span < 3) return;
  const lines = tracks(src, span);
  if (lines.length !== 2) return;
  const [a, b] = lines,
    dx = b.x - a.x;
  if (dx < span * 2 || dx > src.width * 0.24) return;
  const u = interruption(src, a, span),
    v = interruption(src, b, span);
  if (!u || !v || Math.abs(u - v) > span * 0.5) return;
  const radius = Math.min(u, v) - 2;
  if (
    (radius * height) / src.height < 1.5 ||
    (radius * height) / src.height > 5
  )
    return;
  return { radius, left: a.x, right: b.x };
}
type Rim = NonNullable<ReturnType<typeof measurePaperRim>>;
function overlaps(mask: Uint8Array, w: number, r: Rim) {
  const h = mask.length / w;
  let left = 0,
    right = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w,
      y = (i - x) / w;
    if (Math.min(x, y, w - x - 1, h - y - 1) <= r.radius + 2) return false;
    if (mask[i] < 128) continue;
    if (x === r.left) left++;
    if (x === r.right) right++;
  }
  return Math.min(left, right) >= h * 0.09;
}
// Close only short vertical gaps between opposing strokes. Do not
// extend a horizontal interruption beyond the measured white rim.
function coverage(mask: Uint8Array, w: number, r: number) {
  const d = letteringDistances(mask, w),
    fade = Math.max(1, r * 0.18);
  const cover = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++)
    cover[i] = Math.round(
      255 * Math.min(1, Math.max(0, 0.75 + (r - d[i] / 12) / fade)),
    );
  return cover;
}
function closeGaps(cover: Uint8Array, w: number, r: number) {
  for (let x = 0; x < w; x++) {
    let last = -1;
    for (let i = x; i < cover.length; i += w) {
      if (cover[i] !== 255) continue;
      const prior = last;
      last = i;
      if (prior < 0 || i - prior > 3 * r * w) continue;
      for (let j = prior + w; j < i; j += w) cover[j] = 255;
    }
  }
}
export function displayPaperRim(img: PNG, r: Rim, mask: Uint8Array) {
  const { width: w, height: h } = img;
  if (!overlaps(mask, w, r)) return img;
  const out = new PNG({ width: w, height: h });
  const cover = coverage(mask, w, r.radius);
  closeGaps(cover, w, r.radius);
  for (let i = 0; i < mask.length; i++) {
    const a = mask[i];
    const paper = cover[i] * (1 - a / 255);
    const weight = paper + a;
    if (!weight) continue;
    for (let j = 0; j < 3; j++)
      out.data[4 * i + j] = Math.round(
        (img.data[4 * i + j] * a + 255 * paper) / weight,
      );
    out.data[4 * i + 3] = Math.round(weight);
  }
  return out;
}
