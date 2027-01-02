import type { TranslationBlock } from "../../shared/textTypes";
import type {
  InpaintingWindowMask as Mask,
  MeasuredPaperPatch,
} from "./inpaintingEngine";
import { readWindowMaskPixel as has } from "./koharuTypographyMask";
import {
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import {
  automaticIdeogramDialogue,
  type PaperSelection,
} from "./qwenAutomaticDialogue";

import { freshAutomaticReading } from "./sharedBalloonPaper";

export function detectedText(
  segmentation: NonNullable<PaperSelection["typographySegmentation"]>,
  word: PixelRect,
) {
  let text = false;
  for (const d of segmentation.detections) {
    const { label, mask, box } = d;
    const [x, y, r, b] = box;
    if (
      label === "onomatopoeia" &&
      rectsTouchOrOverlap(word, { x, y, w: r - x, h: b - y })
    )
      return false;
    if (
      label === "text" &&
      mask &&
      pointInRect({ x: (x + r) / 2, y: (y + b) / 2 }, word)
    )
      text = true;
  }
  return text;
}

type Field = {
  word: PixelRect;
  patch: MeasuredPaperPatch;
  owner: Mask;
  stop?: Mask;
  gray: Uint8Array;
};

function atEdge(first: number, last: number, word: PixelRect) {
  return (
    first < last &&
    last - first + 1 <= 0.15 * word.h &&
    (first >= word.y + 0.8 * word.h || last < word.y + 0.2 * word.h)
  );
}

// A bank near a curved balloon rim can tint just the last few rows of
// interpolated paper. Ignore estimates outside the actual write mask.
function fadedRows(
  { bounds, data, pixels }: MeasuredPaperPatch,
  word: PixelRect,
) {
  let first = Infinity,
    last = -1,
    size = 0,
    dim = 0,
    changed = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    size++;
    const p = i * 3,
      v = pixels[p];
    if (v < 232 || pixels[p + 1] !== v || pixels[p + 2] !== v) return;
    if (v === 255) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (!pointInRect({ x, y }, word)) return;
    first = Math.min(first, y);
    last = Math.max(last, y);
    dim += Number(v < 245);
    changed++;
  }
  if (dim >= 8 && changed <= 0.06 * size && atEdge(first, last, word))
    return { first, last, dim };
}

type Edge = NonNullable<ReturnType<typeof fadedRows>>;

// The same interpolation must extend through the gaps between the
// letters. A local highlight, rule or repeated texture fails this check.
function interpolatedRow(
  { bounds, pixels }: MeasuredPaperPatch,
  word: PixelRect,
  y: number,
) {
  const offset = word.x - bounds.x;
  if (offset < 0 || offset + word.w > bounds.w) return;
  const start = 3 * ((y - bounds.y) * bounds.w + offset);
  let low = 255,
    high = 0;
  for (let p = start; p < start + word.w * 3; p += 3) {
    const v = pixels[p];
    if (pixels[p + 1] !== v || pixels[p + 2] !== v) return;
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  if (high - low <= 2) return low;
}

function edgeRamp(patch: MeasuredPaperPatch, word: PixelRect, edge: Edge) {
  const top = edge.first < word.y + word.h * 0.5;
  let previous = 255;
  for (let i = 0; i <= edge.last - edge.first; i++) {
    const y = top ? edge.last - i : edge.first + i;
    const value = interpolatedRow(patch, word, y);
    if (value === undefined || value > previous || previous - value > 4)
      return false;
    previous = value;
  }
  return true;
}

type Evidence = { ink: number; darkened: number; paper: number; white: number };

// Count untouched paper independently of both the gradient and the
// separately approved punctuation mask. A real gradient reaches these
// gaps too. Every affected row needs white samples on both sides.
function sampleRow(f: Field, y: number, totals: Evidence) {
  const { word, patch, owner, stop, gray } = f;
  const b = patch.bounds;
  let left: number | undefined,
    right = 0,
    white = 0,
    paper = 0;
  for (let x = word.x; x < word.x + word.w; x++) {
    const v = gray[(y - word.y) * word.w + x - word.x];
    if (has(patch, x, y)) {
      if (!has(owner, x, y)) return;
      left ??= white;
      right = 0;
      const estimate = patch.pixels[3 * ((y - b.y) * b.w + x - b.x)];
      totals.ink += Number(v < 140);
      totals.darkened += Number(v >= 253 && estimate < 245);
      continue;
    }
    if (!has(owner, x, y) || (stop && has(stop, x, y))) continue;
    if (v < 252) return;
    paper++;
    if (v === 255) {
      white++;
      right++;
    }
  }
  totals.paper += paper;
  totals.white += white;
  return { left: left ?? 0, right, white, paper };
}

function whiteStock(f: Field, edge: Edge) {
  const { word } = f;
  const totals = { ink: 0, darkened: 0, white: 0, paper: 0 };
  for (let y = word.y; y < word.y + word.h; y++) {
    const row = sampleRow(f, y, totals);
    if (!row) return false;
    if (y < edge.first || y > edge.last) continue;
    if (
      Math.min(row.left, row.right) < 3 ||
      row.paper < word.w * 0.2 ||
      row.white < row.paper * 0.7
    )
      return false;
  }
  return (
    totals.ink >= 72 &&
    totals.darkened >= Math.max(8, edge.dim * 0.3) &&
    totals.paper >= word.w * word.h * 0.2 &&
    totals.white >= totals.paper * 0.75
  );
}

function candidate(
  patch: MeasuredPaperPatch,
  word: PixelRect,
  b: TranslationBlock,
) {
  return (
    !patch.repeat &&
    !patch.protectedAccents &&
    patch.pixels.length === 3 * patch.data.length &&
    word.w * word.h <= 112_000 &&
    word.h > word.w &&
    b.sourceDirection === "vertical" &&
    !b.warpTransform &&
    !b.perspectiveTransform
  );
}

function whiteReading(o: PaperSelection, b: TranslationBlock, word: PixelRect) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (
    owner &&
    !owner.captionPaper &&
    !owner.outlinedReading &&
    o.workflowPrintBlockIds?.includes(b.id) &&
    automaticIdeogramDialogue(o, b) &&
    freshAutomaticReading(o, b, word)
  )
    return owner;
}

/** Keep the original patch and stop coverage. Only the interpolation
 * changes, on an untouched automatic reading with measured white paper. */
export function refineWhitePrint(
  o: PaperSelection,
  b: TranslationBlock,
  word: PixelRect,
  patch: MeasuredPaperPatch | undefined,
  stop?: Mask,
) {
  if (!patch || !candidate(patch, word, b)) return patch;
  const owner = whiteReading(o, b, word);
  if (!owner) return patch;
  const edge = fadedRows(patch, word);
  if (
    !edge ||
    !edgeRamp(patch, word, edge) ||
    !o.typographySegmentation ||
    !detectedText(o.typographySegmentation, word) ||
    o.page.blocks.some(
      (p) => p.id !== b.id && rectsTouchOrOverlap(sourceBox(p, o.page), word),
    )
  )
    return patch;
  const gray = neutralCrop(o, word);
  if (gray && whiteStock({ word, patch, owner, stop, gray }, edge))
    return { ...patch, pixels: Uint8Array.of(255, 255, 255) };
  return patch;
}

// Recheck clean paper all the way around the ink. Refuse art, a tinted
// margin, an overlapping reading or any stroke that enters from outside.
export function isolatedColumnPaper(
  o: PaperSelection,
  b: TranslationBlock,
  bounds: PixelRect,
  margin: boolean,
) {
  if (
    o.page.blocks.some(
      (peer) =>
        peer.id !== b.id &&
        rectsTouchOrOverlap(bounds, sourceBox(peer, o.page)),
    )
  )
    return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const data = readInk(gray, bounds, margin);
  if (data) return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}
function onRim(i: number, w: number, h: number) {
  return i % w < 2 || i % w >= w - 2 || i < 2 * w || i >= (h - 2) * w;
}
function readInk(gray: Uint8Array, { w, h }: PixelRect, margin: boolean) {
  let rim = 0,
    white = 0,
    black = 0,
    clean = 0;
  const data = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const g = gray[i];
    if (onRim(i, w, h)) {
      rim++;
      if (g < 170) return;
      if (g >= 235) white++;
    }
    if (g < 160) black++;
    if (g >= 250) clean++;
    if (g < 249) data[i] = 1;
  }
  if (white < 0.9 * rim || clean < 0.22 * gray.length) return;
  if (denseInk(black / gray.length, margin)) return data;
}
function denseInk(ratio: number, margin: boolean) {
  return ratio >= (margin ? 0.18 : 0.05) && ratio <= 0.66;
}
