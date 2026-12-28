import type { RGB } from "./ideogramLetteringPixels";
import type { BBox } from "../../shared/textTypes";
import { printReverseLine } from "./ideogramLetteringTitleTrack";
import type { columnSamples } from "./ideogramLetteringTitlePanels";
import { strokeCenter, type InkLine } from "./ideogramLetteringTitleEvidence";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import type { titleGroups } from "./ideogramLetteringTitleReading";

type Mark = ReturnType<typeof columnSamples>[number];
type Word = NonNullable<ReturnType<typeof titleGroups>>[number];
type Part = {
  x: number;
  y: number;
  w: number;
  h: number;
  ink: RGB;
  compact?: boolean;
};
const strength = (pts: Mark[]) => pts.reduce((s, p) => s + p.weight, 0);

function same(a: RGB, b: RGB) {
  return a.every((v, i) => Math.abs(v - b[i]) < 58);
}

function dominant(pts: Mark[]) {
  const buckets: { color: RGB; weight: number }[] = [];
  for (const p of pts) {
    let item = buckets.find((g) => same(p.rgb, g.color));
    if (!item) {
      item = { color: p.rgb, weight: 0 };
      buckets.push(item);
    }
    item.weight += p.weight;
  }
  return buckets.sort((a, b) => b.weight - a.weight)[0].color;
}

function part(points: Mark[], h: number, ink: RGB): Part {
  const hits = points.map((p) => p.y).sort((a, b) => a - b);
  const top = Math.max(0, hits[Math.floor(hits.length * 0.015)] - 0.075 * h);
  const bottom = Math.min(h, hits[Math.floor(hits.length * 0.985)] + 0.075 * h);
  const x = points[0].x - h * 0.07;
  return {
    x,
    y: top,
    w: points[points.length - 1].x + h * 0.07 - x,
    h: bottom - top,
    ink,
  };
}

function rowGap(points: Mark[], h: number) {
  const density = new Float32Array(Math.ceil(h) + 1);
  for (const hit of points) density[Math.round(hit.y)] += hit.weight;
  const start = Math.floor(h * 0.39),
    end = Math.ceil(h * 0.61);
  let cut = start,
    best = Infinity;
  for (let i = start; i < end; i++) {
    const value = density[i - 1] + density[i] + density[i + 1];
    if (value < best) {
      cut = i;
      best = value;
    }
  }
  return { cut, best };
}
// Small words can be set on two short baselines next to a single tall
// accent. Require both baselines to have horizontal extent and distinct
// starts or ends. A counter in a single glyph does not imply another row.
function stacked(points: Mark[], h: number, p: Part) {
  if (
    p.h < h * 0.76 ||
    p.w < h * 1.4 ||
    points.length < 44 ||
    Math.max(...p.ink) > 62
  )
    return;
  const { cut, best } = rowGap(points, h);
  const mass = strength(points);
  if (best > (mass * 1.05) / h) return;
  const rows = [
    points.filter((s) => s.y < cut),
    points.filter((s) => s.y >= cut),
  ];
  if (rows.some((r) => strength(r) < mass * 0.19)) return;
  const [a, b] = rows.map((r) => part(r, h, p.ink));
  if (Math.min(a.w, b.w) < h * 0.65 || Math.max(a.h, b.h) > h * 0.64) return;
  if (Math.abs(a.x - b.x) < h * 0.36 && Math.abs(a.w - b.w) < h * 0.36) return;
  return [
    { ...a, h: Math.min(a.h, cut - a.y - 1), compact: true },
    {
      ...b,
      y: Math.max(b.y, cut + 1),
      h: Math.min(b.h, h - cut - 1),
      compact: true,
    },
  ];
}

function spans(line: InkLine, samples: Mark[]) {
  const { x, w, h } = line;
  const hits = samples
    .filter(
      (s) =>
        s.x >= x &&
        s.x < x + w &&
        Math.abs(s.y - strokeCenter(line, false, s.x)) < h / 2,
    )
    .map((s) => ({ ...s, y: s.y - strokeCenter(line, false, s.x) + h / 2 }))
    .sort((a, b) => a.x - b.x);
  return colorParts(hits, h);
}
function nearby(group: Mark[], all: Mark[], h: number, ink: RGB) {
  const start = group[0].x,
    end = group[group.length - 1].x;
  const pts = group.filter((s) => same(s.rgb, ink));
  if (end - start > h * 0.24 || pts.length < 4) return pts;
  return all.filter(
    (s) => s.x >= start - h * 0.31 && s.x <= end + h * 0.31 && same(s.rgb, ink),
  );
}
function speck(p: Part, h: number) {
  return (
    p.w < h * 0.24 ||
    p.h < h * 0.2 ||
    (p.w < h * 0.45 && p.h < h * 0.46 && Math.max(...p.ink) > 130)
  );
}
// A small coloured seal tucked between two full-height strokes of the
// same word should not take a syllable away from the word.
function insetMark(p: Part, left: Part, right: Part, h: number) {
  return (
    p.w < h * 0.6 &&
    p.h < h * 0.54 &&
    Math.abs(p.y + (p.h - h) / 2) > h * 0.16 &&
    Math.max(...p.ink) - Math.min(...p.ink) > 55 &&
    Math.min(left.h, right.h) > h * 0.78 &&
    left.x + left.w >= p.x &&
    right.x <= p.x + p.w &&
    same(left.ink, right.ink)
  );
}
// Expanding short runs to their supporting strokes can make both sides
// of a counter vote for the same glyph. Give that area one advance.
function joinsPrevious(last: Part | undefined, p: Part) {
  if (!last || last.compact || !same(last.ink, p.ink)) return false;
  const overlap = Math.min(last.x + last.w, p.x + p.w) - Math.max(last.x, p.x);
  if (overlap < Math.min(last.w, p.w) * 0.55) return false;
  const top = Math.min(last.y, p.y),
    left = Math.min(last.x, p.x);
  last.w = Math.max(last.x + last.w, p.x + p.w) - left;
  last.h = Math.max(last.y + last.h, p.y + p.h) - top;
  last.x = left;
  last.y = top;
  return true;
}
function colorParts(hits: Mark[], h: number) {
  const pitch = Math.max(3, h * 0.105);
  const groups: { points: Mark[]; ink: RGB }[] = [];
  for (let i = 0; i < hits.length;) {
    let end = i + 1;
    while (end < hits.length && hits[end].x - hits[i].x < pitch) end++;
    const part = hits.slice(i, end);
    const ink = dominant(part);
    const last = groups.at(-1);
    if (last && same(last.ink, ink)) last.points.push(...part);
    else groups.push({ ink, points: part });
    i = end;
  }
  const result: Part[] = [];
  for (const g of groups) {
    const pts = nearby(g.points, hits, h, g.ink);
    if (pts.length < 4) continue;
    const p = part(pts, h, g.ink);
    if (speck(p, h) || joinsPrevious(result.at(-1), p)) continue;
    result.push(...(stacked(pts, h, p) ?? [p]));
  }
  return result.filter(
    (p, i) =>
      i === 0 ||
      i === result.length - 1 ||
      !insetMark(p, result[i - 1], result[i + 1], h),
  );
}

function wordEnd(word: Word, first: number, last: number, at: number, p: Part) {
  let end = Math.min(last, Math.max(first + 1, Math.round(at)));
  if (p.compact || p.w > p.h * 1.5) {
    for (let k = first + 1; k <= last; k++)
      if (
        word[k]?.space &&
        Math.abs(k - at) < Math.abs(end - at) + (word[end]?.space ? 0 : 1.48)
      )
        end = k;
  }
  return end;
}
// When a small connecting character sits just before the next word,
// include it in the word's advance, not in the start of the next word.
function ending(
  part: Part,
  next: Part | undefined,
  word: Word,
  first: number,
  end: number,
) {
  if (
    !next ||
    part.compact ||
    next.compact ||
    end < first + 2 ||
    !word[end]?.space
  )
    return end;
  if (next.w < part.w * 0.32 && next.h < part.h * 0.63 && next.w < next.h * 1.8)
    return end - 1;
  return end;
}
function allocation(parts: Part[], word: Word) {
  const power = parts.some((p) => p.compact) ? 1 : 0.38;
  const sizes = parts.map((p) => p.w / Math.pow(Math.max(p.h, 1), power));
  const total = sizes.reduce((a, b) => a + b, 0);
  const groups: Word[] = [];
  let at = 0,
    first = 0;
  for (const [i, p] of parts.entries()) {
    at += (sizes[i] * word.length) / total;
    const last = word.length - (parts.length - i - 1);
    let end = wordEnd(word, first, last, at, p);
    end = ending(p, parts[i + 1], word, first, end);
    if (p.w < p.h * 1.2 && !p.compact && parts.length >= 3) end = first + 1;
    if (i === parts.length - 1) end = last;
    groups.push(word.slice(first, end));
    first = end;
  }
  return groups;
}

function fitParts(parts: Part[], line: InkLine) {
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i],
      next = parts[i + 1];
    const sameColumn = next && p.compact && next.compact;
    const left = Math.max(line.x, p.x);
    let right = Math.min(line.x + line.w, p.x + p.w);
    if (next && !sameColumn && right > next.x) {
      const boundary = (right + next.x) * 0.5;
      next.w += next.x - boundary;
      next.x = boundary;
      right = boundary;
    }
    p.x = left;
    p.w = right - left;
  }
}

function place(part: Part, word: Word, line: InkLine) {
  const steps = word.map(({ c, space }, i) => ({
    gap: i && space ? 0.24 : 0,
    length: /^[.。,，、]$/u.test(c) ? 0.42 : 1,
  }));
  const advance = part.w / steps.reduce((sum, g) => sum + g.gap + g.length, 0);
  const width = Math.min(
    advance * (word.length === 1 ? 0.98 : 0.92),
    part.h * 1.12,
  );
  const height = Math.min(part.h * 0.95, advance * 1.28);
  let at = part.x;
  return steps.map(({ gap, length }): ColumnCell => {
    const x = at + (gap + length * 0.5) * advance;
    at += (gap + length) * advance;
    const cy = strokeCenter(line, false, x) - line.h / 2 + part.y + part.h / 2;
    const w = Math.min(width, advance * length * 0.96);
    const h = height * length;
    return {
      x: x - w / 2,
      y: cy - h / 2 + (height - h) * 0.42,
      w,
      h,
      ink: part.ink,
      halo: [255, 255, 255],
      glow: 0.095,
    };
  });
}

// Use boundaries supported by several independent strokes. On foil,
// gradients or isolated colored specks prefer the continuous layout.
export function emphasizedRow(line: InkLine, samples: Mark[], word: Word) {
  if (
    line.light ||
    word.length < 3 ||
    line.h < 15 ||
    Math.abs(line.slope) > 0.075
  )
    return;
  const parts = spans(line, samples);
  if (parts.length < 2 || parts.length > word.length) return;
  if (parts.every((p) => !p.compact && same(parts[0].ink, p.ink))) return;
  if (parts.some((p) => p.w < p.h * 0.54)) return;
  if (parts.reduce((n, p) => n + p.w, 0) < line.w * 0.68) return;
  fitParts(parts, line);
  const groups = allocation(parts, word);
  if (parts.some((p, i) => p.w / groups[i].length < p.h * 0.42)) return;
  return parts.flatMap((p, i) => place(p, groups[i], line));
}

type LightLine = BBox & { slope?: number };
type Projection = { frame: BBox; sx: number; sy: number };

function stepsForRow(word: Word, tail: number) {
  return word.map(({ c, space }, i) => {
    const small = i >= word.length - tail;
    const step = small ? 0.5 : /^[!?.]$/u.test(c) ? 0.54 : 1;
    return { step, small, gap: space ? 0.24 : 0 };
  });
}

// Preserve the measured height contrast even when the translated body
// has more letters. Clamp the rotated extent, not just the vertical box.
export function ruledTitleRow(
  line: LightLine,
  samples: Mark[],
  word: Word,
  tail: number,
  { frame, sx, sy }: Projection,
) {
  const span = line.w * 0.97;
  if (span > frame.w) return;
  const steps = stepsForRow(word, tail);
  const advance = span / steps.reduce((n, g) => n + g.step + g.gap, 0);
  const ratio = sx / sy;
  const width = 0.88 * advance;
  const height = Math.min(0.77 * line.h, width * ratio * (tail ? 1.49 : 1.33));
  if (height < 0.68 * line.h) return;
  const angle = Math.atan((line.slope ?? 0) / ratio);
  let at = Math.max(
    frame.x,
    Math.min(frame.x + frame.w - span, line.x + (line.w - span) / 2),
  );
  const cells = steps.map(({ step, gap, small }): ColumnCell => {
    const x = at + (gap + step / 2) * advance;
    at += (gap + step) * advance;
    const w = Math.min(width * step, (height * (tail ? 0.95 : 1.11)) / ratio);
    const h = small ? height / 2 : height;
    const edge =
      (Math.abs(Math.sin(angle)) * w * ratio + Math.cos(angle) * h) / 2 +
      1 / sy;
    const center = strokeCenter(line, false, x) + (small ? 0.21 * line.h : 0);
    const y = Math.max(
      frame.y + edge,
      Math.min(center, frame.y + frame.h - edge),
    );
    return {
      x: x - w / 2,
      y: y - h / 2,
      w,
      h,
      angle,
      ink: [255, 255, 255],
      glow: 0,
    };
  });
  printReverseLine(cells, line, samples, false);
  for (const cell of cells) cell.glow = 0.06;
  return cells;
}
