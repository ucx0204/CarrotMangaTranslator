import type { TranslationBlock } from "../../shared/textTypes";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import type { PixelRect as Rect } from "./maskGeometry";
import {
  detached,
  hasLetterBody,
  measurePaperInk,
  paperColor,
  repeatedPaperMarks,
} from "./flatDialoguePaper";

type Grid = ReturnType<typeof measurePaperInk>;
type Part = Grid["parts"][number];
type Area = { word: Rect; frame: Rect; em: number };
type Registration = {
  support: (p: Part) => {
    inside: number;
    depth: number;
    hits: number;
    owned: number;
  };
  detects: (x: number, y: number) => number;
  owns: (x: number, y: number) => number;
};
type Field = Area & Registration & { tone: Uint8Array };

function readable(b: TranslationBlock, { frame, em }: Area) {
  return (
    em >= 10 &&
    em <= 28 &&
    frame.h <= 112 &&
    frame.w <= 60 &&
    frame.h > frame.w &&
    b.bboxSpace === "normalized_1000" &&
    b.confidence >= 0.75 &&
    (b.sourceFontSizeConfidence ?? 0) >= 0.7 &&
    /^[\p{L}\p{N}]{2,4}$/u.test(b.sourceText?.trim() ?? "")
  );
}

// Short columns lack the many disconnected bodies used for a large rim.
// Require one centered body per character and reject repeated shapes.
function shortBodies(s: Field, marks: Part[], count: number) {
  const { word: w, frame: f } = s;
  const pitch = w.h / count;
  if (pitch < s.em || pitch > 1.6 * s.em) return false;
  const centers = new Map<number, number>();
  let smallest = Infinity,
    largest = 0;
  for (const { rect: r, area } of marks) {
    const y = r.y + f.y + r.h / 2 - w.y;
    const row = Math.floor(y / pitch);
    const x = r.x + f.x + r.w / 2 - w.x - w.w / 2;
    if (
      Math.abs(x) > 0.35 * s.em ||
      Math.max(r.w, r.h) > 1.3 * s.em ||
      area > 0.8 * r.w * r.h
    )
      return false;
    if (Math.min(r.w, r.h) < 0.4 * pitch) continue;
    if (centers.has(row) || Math.abs(y - (row + 0.5) * pitch) > 0.25 * pitch)
      return false;
    centers.set(row, x);
    smallest = Math.min(smallest, area);
    largest = Math.max(largest, area);
  }
  return (
    centers.size === count &&
    largest > 1.15 * smallest &&
    Math.max(...centers.values()) - Math.min(...centers.values()) <= 0.2 * pitch
  );
}

function compactBody(s: Field, p: Part) {
  const { rect: r, area } = p,
    { word: w, frame: f } = s;
  const h = s.support(p);
  if (!h.inside) return "outside";
  if (h.inside < area) {
    const edge = Math.min(r.x, r.y, f.w - r.x - r.w, f.h - r.y - r.h);
    if (!edge && !h.hits && h.depth <= 2) return h.inside;
    return;
  }
  const x = r.x + f.x - w.x,
    y = r.y + f.y - w.y;
  if (
    h.owned === area &&
    h.hits >= 0.6 * area &&
    hasLetterBody(p) &&
    detached(r, f, w) &&
    // Keep one untouched pixel beyond the two-pixel fringe.
    Math.min(x, y, w.w - x - r.w, w.h - y - r.h) >= 3
  )
    return h;
}

function columnMatches(s: Field, parts: Part[], count: number) {
  return (
    parts.length <= count * 2 &&
    !repeatedPaperMarks(parts) &&
    shortBodies(s, parts, count)
  );
}

function shortInk(s: Field, count: number, rim: Uint8Array, grid: Grid) {
  const { frame: f } = s;
  const parts: Part[] = [];
  let border = 0,
    total = 0,
    hits = 0;
  for (const p of grid.parts) {
    const kind = compactBody(s, p);
    if (!kind) return;
    if (kind === "outside") continue;
    if (typeof kind === "number") {
      border += kind;
      continue;
    }
    parts.push(p);
    hits += kind.hits;
    total += p.area;
  }
  const area = s.word.w * s.word.h;
  if (
    border < 4 ||
    total < 0.06 * area ||
    total > 0.35 * area ||
    hits < (2 * total) / 3 ||
    !columnMatches(s, parts, count)
  )
    return;
  const ink = new Uint8Array(rim.length);
  for (const { rect: r, data } of parts) {
    data.forEach((on, j) => {
      if (!on) return;
      const i = (r.y + Math.floor(j / r.w)) * f.w + r.x + (j % r.w);
      ink[i] = 1;
      rim[i] = 0;
    });
  }
  return ink;
}

function distances(s: Field, count: number) {
  const { frame: f, tone } = s;
  const rim = tone.map((g) => Number(g < 200));
  const grid = measurePaperInk(f, rim, 1);
  if (grid.parts.length > 80) return;
  const ink = shortInk(s, count, rim, grid);
  if (!ink) return;
  const mask = ink.map((_, i) =>
    Number(!!s.detects(f.x + (i % f.w), f.y + Math.floor(i / f.w))),
  );
  const type = grid.distance(ink),
    border = grid.distance(rim),
    hit = grid.distance(mask);
  // Compare both directions. A filled detector or a line barely touching a
  // single detected stroke cannot justify completing the entire component.
  for (let i = 0; i < ink.length; i++) {
    if (mask[i] && type[i] > 2) return;
    if (
      ink[i] &&
      (border[i] <= 5 || hit[i] > 3 || (tone[i] < 120 && hit[i] > 1.5))
    )
      return;
  }
  return { type, border };
}

function shortMask(
  s: Field,
  count: number,
  o: PaperSelection,
  color: number[],
) {
  const { frame: f, word: w, tone } = s;
  const distance = distances(s, count);
  if (!distance) return;
  const data = new Uint8Array(tone.length);
  let samples = 0,
    clean = 0,
    bright = 0;
  for (let j = 0; j < w.w * w.h; j++) {
    const x = w.x + (j % w.w),
      y = w.y + Math.floor(j / w.w);
    const i = (y - f.y) * f.w + x - f.x;
    if (distance.border[i] <= 2) continue;
    const p = 4 * (y * o.width + x);
    const delta = Math.max(
      Math.abs(o.bitmap[p] - color[0]),
      Math.abs(tone[i] - color[1]),
      Math.abs(o.bitmap[p + 2] - color[2]),
    );
    if (distance.type[i] > 2) {
      samples++;
      clean += Number(delta <= 3);
      bright += Number(delta <= 8);
      if (delta > 16) return;
    } else if (delta > 6) {
      if (!s.owns(x, y)) return;
      data[i] = 1;
    }
  }
  if (
    samples >= 0.2 * w.w * w.h &&
    clean >= 0.9 * samples &&
    bright >= 0.985 * samples
  )
    return data;
}

export function measureShortRim(
  o: PaperSelection,
  b: TranslationBlock,
  field: Area,
  register: (tone: Uint8Array) => Registration | undefined,
) {
  if (!readable(b, field)) return;
  const { frame, word } = field;
  const color = paperColor({
    original: o.bitmap,
    stride: o.width,
    bounds: frame,
    word,
    maxChroma: 12,
  });
  if (
    !color ||
    Math.min(...color) < 252 ||
    Math.max(...color) - Math.min(...color) > 2
  )
    return;
  const tone = new Uint8Array(frame.w * frame.h);
  for (let i = 0; i < tone.length; i++) {
    const p =
      4 *
      ((frame.y + Math.floor(i / frame.w)) * o.width + frame.x + (i % frame.w));
    if (o.bitmap[p + 3] !== 255) return;
    tone[i] = o.bitmap[p + 1];
  }
  const marks = register(tone);
  if (!marks) return;
  const data = shortMask(
    { ...field, ...marks, tone },
    Array.from(b.sourceText.trim()).length,
    o,
    color,
  );
  if (data) return { bounds: frame, data, pixels: Uint8Array.from(color) };
}
