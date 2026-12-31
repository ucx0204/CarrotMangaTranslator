import {
  tryFlatDialogue,
  tryPaperRinging,
} from "../runtimeSupport/nativePaper";
import { tryRingingSites } from "../runtimeSupport/nativePaperDetail";
import type { PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { printMaskGrid } from "./qwenPrintedPigment";

type Field = {
  original: Buffer;
  stride: number;
  bounds: PixelRect;
  word: PixelRect;
  maxChroma: number;
};
type Part = ReturnType<ReturnType<typeof printMaskGrid>["components"]>[number];

/** Estimate paper from the gaps in the type. Verify it again on the native
 * pixels surrounding the individual glyphs before accepting a solid fill. */
export function paperColor({ original, stride, word, maxChroma }: Field) {
  const hist = new Uint32Array(3 * 256);
  let paper = 0,
    dark = 0;
  for (let y = word.y; y < word.y + word.h; y++) {
    let p = 4 * (y * stride + word.x);
    for (let x = 0; x < word.w; x++, p += 4) {
      const b = original[p],
        g = original[p + 1],
        r = original[p + 2];
      const lo = Math.min(b, g, r),
        hi = Math.max(b, g, r);
      if (original[p + 3] !== 255 || hi - lo > maxChroma) return;
      dark += Number(hi < 150);
      if (lo < 240) continue;
      paper++;
      hist[b]++;
      hist[256 + g]++;
      hist[512 + r]++;
    }
  }
  const area = word.w * word.h;
  if (paper < 0.4 * area || dark < Math.max(24, 0.025 * area)) return;
  const color = [0, 1, 2].map((c) => {
    let value = 240,
      count = hist[c * 256 + value];
    while (count <= paper / 2) count += hist[c * 256 + ++value];
    return value;
  });
  if (Math.min(...color) >= 246) return color;
}

function printedParts({ bounds, original, stride }: Field, color: number[]) {
  const { w, h } = bounds;
  const seeds = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let p = 4 * ((bounds.y + y) * stride + bounds.x);
    for (let x = 0; x < w; x++, p += 4)
      seeds[y * w + x] = Number(original[p + 1] < color[1] - 48);
  }
  return measurePaperInk(bounds, seeds, 2).parts;
}

/** Label strokes and measure distances to the accepted ink on the same paper grid. */
export function measurePaperInk(
  bounds: PixelRect,
  seeds: Uint8Array,
  minimum: number,
) {
  const grid = printMaskGrid(bounds.w, bounds.h);
  return { parts: grid.components(seeds, minimum), distance: grid.distance };
}

function selectedInk(field: Field, color: number[]) {
  const { bounds, word } = field;
  const parts = printedParts(field, color);
  const selected: Part[] = [];
  let letters = 0;
  for (const part of parts) {
    const r = part.rect;
    const overlap = coveredPixels(part, bounds, word);
    if (!overlap) continue;
    // Do not cut through a panel line, take an adjacent owner's strokes, or
    // turn a row of halftone dots into a word on clean paper.
    if (overlap < 0.6 * part.area || !detached(r, bounds, word)) return;
    if (hasLetterBody(part)) letters++;
    selected.push(part);
  }
  if (letters < 3 || selected.length > 16 * letters) return;
  if (repeatedPaperMarks(selected)) return;
  const stop = alignedStop(parts, selected, field);
  if (stop) selected.push(stop);
  const ink = new Uint8Array(bounds.w * bounds.h);
  for (const part of selected) {
    const r = part.rect;
    part.data.forEach((on, i) => {
      if (on) ink[(r.y + Math.floor(i / r.w)) * bounds.w + r.x + (i % r.w)] = 1;
    });
  }
  return ink;
}

export function hasLetterBody({ rect: r, area }: Part) {
  return Math.min(r.w, r.h) >= 3 && Math.max(r.w, r.h) >= 7 && area >= 18;
}

/** A dashed line can be disconnected even where a solid frame would have
 * failed the edge test. Count aligned compact marks along either axis. */
export function repeatedPaperMarks(parts: Part[]) {
  const counts = new Map<string, number>();
  const marks = parts.filter(
    ({ rect: r, area }) =>
      area <= 32 && Math.min(r.w, r.h) <= 4 && area >= r.w * r.h * 0.75,
  );
  if (marks.length < 4) return;
  const row = (r: PixelRect) => `h:${r.y}:${r.w}:${r.h}`;
  const col = (r: PixelRect) => `v:${r.x}:${r.w}:${r.h}`;
  for (const { rect: r } of marks)
    for (const key of [row(r), col(r)])
      counts.set(key, (counts.get(key) ?? 0) + 1);
  const aligned = marks.filter(({ rect: r }) => {
    const across = (counts.get(row(r)) ?? 0) >= 4;
    const down = (counts.get(col(r)) ?? 0) >= 4;
    // A single row of round stops may be punctuation, not a screen.
    if (r.w === r.h) return across && down;
    return r.w > r.h ? across : down;
  });
  if (aligned.length) return new Set(aligned);
}

/** The gradient fallback dilates the selected ink. Keep that dilation off
 * dotted rules too. A regular screen dot touching a stroke is connected to
 * the stroke, so also check intersections of known rows and columns. */
export function preservePaperMarks(
  marks: Set<Part>,
  { bounds, original, stride }: Pick<Field, "bounds" | "original" | "stride">,
  data: Uint8Array,
) {
  const rows = new Set<number>();
  const columns = new Set<number>();
  const colors = new Map<number, number>();
  const sample = (x: number, y: number) =>
    original.readUInt32LE(4 * ((bounds.y + y) * stride + bounds.x + x));
  for (const { rect: r, data: mask, area } of marks) {
    mask.forEach((on, i) => {
      if (on)
        data[(r.y + Math.floor(i / r.w)) * bounds.w + r.x + (i % r.w)] = 0;
    });
    if (area !== 1) continue;
    rows.add(r.y);
    columns.add(r.x);
    const color = sample(r.x, r.y);
    colors.set(color, (colors.get(color) ?? 0) + 1);
  }
  if (rows.size < 4 || columns.size < 4) return;
  for (const y of rows)
    for (const x of columns)
      if ((colors.get(sample(x, y)) ?? 0) >= 16) data[y * bounds.w + x] = 0;
}

export function detached(r: PixelRect, bounds: PixelRect, word: PixelRect) {
  const span = Math.max(r.w, r.h);
  return (
    Math.min(r.x, r.y, bounds.w - r.x - r.w, bounds.h - r.y - r.h) >= 4 &&
    span <= 1.25 * Math.min(word.w, word.h) &&
    span <= 0.84 * Math.max(word.w, word.h) &&
    span <= Math.max(14, 16 * Math.min(r.w, r.h))
  );
}

/** If OCR clipped a vertical column through a character, its terminal dot
 * can fall wholly outside the OCR box. Require the same edge, ink weight
 * and a short gap to that protruding character. */
function alignedStop(parts: Part[], selected: Part[], { bounds, word }: Field) {
  const left = word.x - bounds.x;
  if (word.h <= word.w) return;
  const first = selected.find(
    ({ rect: r }) => r.x < left - 2 && r.w >= 12 && r.h >= 12,
  );
  if (!first) return;
  const a = first.rect;
  const matches = parts.filter(({ rect: r, area }) => {
    const gap = r.y - a.y - a.h;
    return (
      r.x + r.w <= left &&
      Math.abs(r.x - a.x) <= 1 &&
      gap >= 0 &&
      gap <= 1.6 * a.h &&
      r.y + r.h < word.y + word.h - bounds.y &&
      Math.min(r.w, r.h) >= 3 &&
      Math.max(r.w, r.h) <= 0.32 * a.h &&
      area >= 0.5 * r.w * r.h &&
      detached(r, bounds, word)
    );
  });
  if (matches.length === 1) return matches[0];
}

function coveredPixels(
  { rect: r, data, area }: Part,
  bounds: PixelRect,
  word: PixelRect,
) {
  const x = bounds.x + r.x - word.x;
  const y = bounds.y + r.y - word.y;
  if (x >= 0 && y >= 0 && x + r.w <= word.w && y + r.h <= word.h) return area;
  if (x >= word.w || y >= word.h || x + r.w <= 0 || y + r.h <= 0) return 0;
  let count = 0;
  for (let j = Math.max(0, -y); j < Math.min(r.h, word.h - y); j++)
    for (let i = Math.max(0, -x); i < Math.min(r.w, word.w - x); i++)
      count += data[j * r.w + i];
  return count;
}

/** JPEG ringing can reach the far side of the 8x8 transform block. Align
 * these cells to the original page, even for a cropped text selection. */
export function printedCells(bounds: PixelRect, ink: Uint8Array) {
  const { w, h } = bounds;
  const width = Math.ceil((w + (bounds.x % 8)) / 8);
  const cell = (x: number, y: number) =>
    ((y >> 3) - (bounds.y >> 3)) * width + (x >> 3) - (bounds.x >> 3);
  const printed = new Uint8Array(width * Math.ceil((h + (bounds.y % 8)) / 8));
  for (let i = 0; i < ink.length; i++)
    if (ink[i])
      printed[cell(bounds.x + (i % w), bounds.y + Math.floor(i / w))] = 1;
  return (x: number, y: number) => printed[cell(x, y)];
}

function inside(word: PixelRect, x: number, y: number) {
  return (
    x >= word.x && y >= word.y && x < word.x + word.w && y < word.y + word.h
  );
}

/** Require a uniform bank around the type, including independent empty
 * cells. A continuing pen stroke, tint or texture vetoes the shortcut. */
export function paperSupport(field: Field, ink: Uint8Array, color: number[]) {
  const { bounds, original, stride, word } = field;
  const { w, h } = bounds;
  const data = dilateBinaryMaskDisk(ink, w, h, 4);
  const printed = printedCells(bounds, ink);
  const sample = {
    bounds,
    original,
    stride,
    ink,
    data,
    pixels: Uint8Array.from(color),
  };
  let samples = 0,
    stable = 0,
    marks = 0,
    ring = 0,
    clean = 0;
  for (let i = 0; i < data.length; i++) {
    const x = bounds.x + (i % w),
      y = bounds.y + Math.floor(i / w);
    const at = 4 * (y * stride + x);
    const b = original[at],
      g = original[at + 1],
      r = original[at + 2];
    const diff = Math.max(
      Math.abs(b - color[0]),
      Math.abs(g - color[1]),
      Math.abs(r - color[2]),
    );
    const occupied = printed(x, y);
    if (!data[i] && !occupied) {
      if (inside(word, x, y)) {
        samples++;
        stable += Number(diff <= 3);
        marks += Number(diff > 12);
        data[i] = Number(faintFringe(sample, i, x, y));
      }
      continue;
    }
    if (!data[i] || !occupied) {
      ring++;
      clean += Number(diff <= 6);
    }
    if (!ink[i] && diff > 56) return;
    if (
      original[at + 3] !== 255 ||
      Math.max(b, g, r) - Math.min(b, g, r) > field.maxChroma
    )
      return;
    data[i] = Number(diff > 1);
  }
  if (uniformBank(samples, stable, marks, ring, clean))
    return { bounds, data, pixels: sample.pixels };
}

function uniformBank(
  samples: number,
  stable: number,
  marks: number,
  ring: number,
  clean: number,
) {
  return (
    marks <= samples * 0.01 &&
    ring >= 64 &&
    clean >= ring * 0.68 &&
    (samples >= 128 ? stable >= samples * 0.96 : clean >= ring * 0.99)
  );
}

type Ringing = {
  original: Buffer;
  stride: number;
  bounds: PixelRect;
  data: Uint8Array;
  pixels: Uint8Array;
  ink: Uint8Array;
};

// Only a dark stroke assigned to this reading can explain the fringe.
// A rescaled scan may no longer align with the original JPEG grid.
function nearInk(
  { bounds, ink, stride, original }: Ringing,
  x: number,
  y: number,
) {
  const y0 = Math.max(bounds.y, Math.min(y - 5, y & ~7));
  const y1 = Math.min(bounds.y + bounds.h - 1, Math.max(y + 5, y | 7));
  const x0 = Math.max(bounds.x, Math.min(x - 5, x & ~7));
  const x1 = Math.min(bounds.x + bounds.w - 1, Math.max(x + 5, x | 7));
  for (let v = y0; v <= y1; v++)
    for (let u = x0; u <= x1; u++) {
      if (!ink[(v - bounds.y) * bounds.w + u - bounds.x]) continue;
      if (original[(v * stride + u) * 4 + 1] >= 188) continue;
      if (Math.max(Math.abs(x - u), Math.abs(y - v)) <= 5) return true;
      if (x >> 3 === u >> 3 && y >> 3 === v >> 3) return true;
    }
  return false;
}

function isolatedTone(source: Buffer, p: number, stride: number) {
  const level = source[p + 1];
  for (const step of [4, stride - 4, stride, stride + 4])
    for (let gap = 1; gap <= 8; gap++) {
      if (source[p + 1 - step * gap] !== level) continue;
      if (source[p + 1 + step * gap] === level) return false;
    }
  return true;
}

function supportedFringe(sample: Ringing, i: number, p: number, paper: number) {
  const { ink, bounds, original, stride } = sample;
  let blank = 0,
    darker = 0;
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) {
      if (ink[i + dy * bounds.w + dx]) continue;
      const q = p + 4 * (dy * stride + dx);
      const g = original[q + 1];
      if (g < 224 || original[q + 3] !== 255) return false;
      blank += Number(Math.abs(g - paper) <= 3);
      darker += Number(g <= paper - 6);
    }
  return blank >= 8 && darker <= 7 && isolatedTone(original, p, 4 * stride);
}

function neutralPaper(a: ArrayLike<number>, p: number) {
  const min = Math.min(a[p], a[p + 1], a[p + 2]),
    max = Math.max(a[p], a[p + 1], a[p + 2]);
  return max - min <= 4;
}

function faintFringe(sample: Ringing, i: number, x: number, y: number) {
  const { bounds, stride, original, pixels } = sample;
  const p = 4 * (y * stride + x),
    q = pixels.length === 3 ? 0 : i * 3;
  const g = original[p + 1],
    paper = pixels[q + 1];
  if (g < 224 || paper < 247 || paper - g < 6) return false;
  if (
    Math.min(
      x - bounds.x,
      y - bounds.y,
      bounds.x + bounds.w - 1 - x,
      bounds.y + bounds.h - 1 - y,
    ) < 8
  )
    return false;
  if (!neutralPaper(original, p) || !neutralPaper(pixels, q)) return false;
  return supportedFringe(sample, i, p, paper) && nearInk(sample, x, y);
}

/** A frame touching the OCR box can disqualify flat paper. Keep that frame.
 * Only extend into pale, locally supported noise inside the reading, before
 * peer and owner clipping. No changes to the RGB estimate or to the alpha. */
export function includePaperRinging(
  sample: Ringing,
  word: PixelRect,
  support?: (i: number, x: number, y: number) => boolean,
) {
  if (!support && tryPaperRinging(sample, word)) return;
  const { bounds, data } = sample;
  for (let y = word.y; y < word.y + word.h; y++)
    for (let x = word.x; x < word.x + word.w; x++) {
      const i = (y - bounds.y) * bounds.w + x - bounds.x;
      if (
        !data[i] &&
        faintFringe(sample, i, x, y) &&
        (!support || support(i, x, y))
      )
        data[i] = 1;
    }
}

/** Read-only registration checks can review a batch of faint sites.
 * Arbitrary callbacks keep the per-pixel path above. */
export function reviewPaperRinging(
  sample: Ringing,
  word: PixelRect,
  support: (i: number, x: number, y: number) => boolean,
) {
  const sites = tryRingingSites(sample, word);
  if (!sites) return includePaperRinging(sample, word, support);
  const { bounds: b, data } = sample;
  for (const i of sites)
    if (support(i, b.x + (i % b.w), b.y + Math.floor(i / b.w))) data[i] = 1;
}

export function measureFlatDialoguePaper(
  original: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
  maxChroma: 8 | 18 = 8,
) {
  if (bounds.w * bounds.h > 260_000 || Math.min(word.w, word.h) < 12) return;
  const native = tryFlatDialogue(original, stride, bounds, word, maxChroma);
  if (native !== undefined) return native ?? undefined;
  const field = { original, stride, bounds, word, maxChroma };
  const color = paperColor(field);
  if (!color) return;
  const ink = selectedInk(field, color);
  if (!ink) return;
  return paperSupport(field, ink, color);
}
