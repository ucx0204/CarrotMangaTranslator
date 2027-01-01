import type { TranslationBlock } from "../../shared/textTypes";
import { tryWorkflowFlecks } from "../runtimeSupport/nativePaperDetail";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import { visitMaskComponents } from "./rasterMasks";
import {
  bboxToPixelRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { enclosedParts } from "./qwenSmallSound";
import { isTerminalKanaHook } from "./qwenTerminalKana";
import { finishBrushFragments } from "./workflowBrushFragments";
import {
  isFramedGauge,
  isPanelRule,
  type PrintField,
} from "./workflowPrintDetail";
import type { measurePrintSurface } from "./workflowPrintSurface";
type Stock = NonNullable<ReturnType<typeof measurePrintSurface>>;
type Part = {
  area: number;
  box: Rect;
  inside: number;
  marked: number;
  owned: number;
  nearby: number;
};
function measurePiece(
  f: PrintField,
  box: Rect,
  area: number,
  runs: readonly number[],
  halo: Uint8Array,
) {
  const part = { area, box, inside: 0, marked: 0, owned: 0, nearby: 0 };
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      part.inside += Number(f.inWord(i));
      part.marked += f.mark[i];
      part.nearby += halo[i];
      part.owned += Number(f.allowed(i));
    }
  }
  return part;
}

function detached(f: PrintField, p: Part) {
  const { box: r } = p,
    { w, h } = f.bounds;
  return (
    r.x > 0 &&
    r.y > 0 &&
    r.x + r.w < w &&
    r.y + r.h < h &&
    (p.owned >= p.area * 0.88 ||
      (p.owned >= p.area * 0.8 &&
        p.marked > 0.9 * p.area &&
        p.inside === p.area))
  );
}

function supportedStroke(p: Part, em: number) {
  if (p.marked >= p.area * 0.45) return true;
  const span = Math.max(p.box.w, p.box.h);
  const dot = span <= em * 0.22 && p.area >= 0.64 * p.box.w * p.box.h;
  // A single dot or the start of a line between connected lobes may fall
  // just outside the segmented ink. Require support across the whole piece.
  return (
    p.inside === p.area &&
    p.owned === p.area &&
    p.nearby >= p.area * 0.8 &&
    p.marked > 0 &&
    (dot || (span >= em * 0.35 && p.marked >= p.area / 3))
  );
}

function belongs(f: PrintField, p: Part, stock: Stock, edge: boolean) {
  if (!edge && !detached(f, p)) return false;
  const { box: r, area, marked, inside } = p;
  if (stock.colour) {
    // A change of ink colour can split the first character off a title.
    // Require a closed island in the same stock, never a neighbouring label.
    return inside >= 0.56 * area && r.h <= f.word.h + 4 && r.w <= f.word.w + 4;
  }
  return (
    supportedStroke(p, f.em) &&
    (inside >= area * 0.5 || marked >= area * 0.9) &&
    r.w <= f.em * 2 &&
    r.h <= f.em * (stock.rule ? 4 : 2.5)
  );
}

// The layout detector can stop one or two rows short of the real page
// boundary. Only accept an entire strongly registered brush component
// inside that same printed word. Do not extrapolate across a crop.
function borderStroke(p: Part, em: number) {
  const {
    area,
    box: { w, h },
  } = p;
  return (
    p.inside === area &&
    p.owned * 10 >= 9 * area &&
    p.marked * 100 >= 84 * area &&
    Math.min(w, h) >= Math.max(6, em * 0.3) &&
    area * 10 >= w * h
  );
}

// A brush can be diagonal like a frame. A uniform rule has no widening
// section. Even a tapered stroke still has to pass the paper checks.
function tapered(p: Part, runs: readonly number[]) {
  let longest = 0;
  for (let i = 0; i < runs.length; i += 2)
    longest = Math.max(longest, runs[i + 1] - runs[i]);
  return longest * p.box.h * 4 >= p.area * 5;
}

function keepRule(
  f: PrintField,
  p: Part,
  runs: readonly number[],
  edge: boolean,
) {
  return isPanelRule(f, p.box, runs, p.area) && !(edge && tapered(p, runs));
}

export function selectInk(f: PrintField, stock: Stock, cropped: boolean) {
  const { w, h } = f.bounds,
    ink = new Uint8Array(f.mark.length);
  const halo = grow(
    f.mark,
    w,
    h,
    Math.min(9, Math.round((stock.colour ? 0.23 : 0.16) * f.em)),
  );
  const margin = cropped && !stock.colour && !stock.padding && !stock.rule;
  let seen = 0,
    matched = 0,
    strokes = 0;
  visitMaskComponents(
    stock.foreground,
    w,
    h,
    stock.colour ? 1 : 2,
    (runs, area, box) => {
      if (isFramedGauge(f, box, runs, area)) return;
      const part = measurePiece(f, box, area, runs, halo);
      const edge = margin && borderStroke(part, f.em);
      if (!stock.colour && keepRule(f, part, runs, edge)) return;
      // A long rule, eye or balloon edge can overlap a few detector pixels.
      // Count the full evidence of a clipped punctuation mark, but don't let
      // incidental contact with an unselected line force it into the edit.
      if (stock.colour || part.marked >= area * 0.25) seen += part.marked;
      if (!belongs(f, part, stock, edge)) return;
      // Tiny islands can be furigana or part of a screen outside a bevel.
      if (stock.colour && !part.nearby && area < f.em * f.em * 0.06) return;
      matched += part.marked;
      strokes += Number(part.marked >= 3);
      for (let i = 0; i < runs.length; i += 2)
        ink.fill(1, runs[i], runs[i + 1]);
    },
  );
  if (
    matched < Math.max(24, (stock.colour ? 0.99 : 0.92) * seen) ||
    (!stock.colour && strokes < 3)
  )
    return;
  return ink;
}

function registeredFleck(part: Part, em: number, edge: boolean) {
  const {
    area,
    marked,
    box: { w, h },
  } = part;
  const near =
    em >= 23 && edge && area <= em * em * 0.018 && Math.max(w, h) <= em * 0.19;
  const printed =
    marked > 0 &&
    marked * 5 >= area &&
    area <= Math.max(18, em * em * 0.018) &&
    Math.max(w, h) <= Math.max(5, em * 0.19);
  return near || printed;
}
// On dry brush lettering the print threshold can isolate a few flecks
// from a heavy stroke. Require white stock, registered ink close by and
// ownership over the entire island. A contour joined to the art is excluded.
function brushIslands(
  f: PrintField,
  gray: Uint8Array,
  ink: Uint8Array,
  data: Uint8Array,
  edge: boolean,
) {
  const {
    em,
    bounds: { w, h },
  } = f;
  const scanned = tryWorkflowFlecks(f, gray, ink, data, edge);
  if (scanned !== undefined) return scanned;
  if (!edge && !f.mark.some((v, i) => v && !data[i] && gray[i] < 175))
    return false;
  const cover = grow(
    ink,
    w,
    h,
    Math.max(9, Math.min(12, Math.ceil(em * 0.19))),
  );
  const remaining = gray.map((v, i) => Number(v < 245 && !data[i]));
  visitMaskComponents(remaining, w, h, 1, (runs, area, box) => {
    if (area > Math.max(18, em * em * 0.018)) return;
    const part = measurePiece(f, box, area, runs, cover);
    if (!registeredFleck(part, em, edge)) return;
    if (part.nearby !== area || part.inside !== area || part.owned !== area)
      return;
    for (let j = 0; j < runs.length; j += 2) {
      data.fill(1, runs[j], runs[j + 1]);
      ink.fill(1, runs[j], runs[j + 1]);
    }
  });
  return true;
}

type Island = ReturnType<typeof enclosedParts>[number];

// A clipped layout can still identify the same question mark in both
// detectors. Require each island to have its own dark core and overlapping
// support. A nearby screen dot cannot borrow evidence from the hook.
function supportedEnding(
  f: PrintField,
  gray: Uint8Array,
  data: Uint8Array,
  part: Island,
) {
  const { rect, area } = part;
  let seen = 0,
    owned = 0,
    both = 0,
    solid = 0;
  for (let i = 0; i < part.data.length; i++) {
    if (!part.data[i]) continue;
    const j =
      (rect.y + Math.floor(i / rect.w)) * f.bounds.w + rect.x + (i % rect.w);
    if (data[j]) return false;
    const allowed = f.allowed(j);
    seen += f.mark[j];
    owned += Number(allowed);
    both += Number(allowed && !!f.mark[j]);
    solid += Number(gray[j] < 77);
  }
  return (
    seen >= 0.55 * area &&
    owned >= 0.5 * area &&
    both >= 0.35 * area &&
    solid >= 0.2 * area
  );
}

// A vertical reading runs down the last, leftmost column. Scan only
// its foot, without cutting already painted strokes out of the source.
function endingIslands(
  f: PrintField,
  gray: Uint8Array,
  data: Uint8Array,
  foot: Rect,
) {
  const x = foot.x - f.bounds.x,
    y = foot.y - f.bounds.y;
  const crop = new Uint8Array(foot.w * foot.h);
  for (let j = 0; j < foot.h; j++) {
    const start = (y + j) * f.bounds.w + x;
    crop.set(gray.subarray(start, start + foot.w), j * foot.w);
  }
  const parts = enclosedParts(
    { gray: crop, bounds: foot, rect: foot },
    245,
    false,
  );
  for (const p of parts) {
    p.rect.x += x;
    p.rect.y += y;
  }
  return parts.filter((p) => supportedEnding(f, gray, data, p));
}

export function printedStop(
  head: Island,
  dot: Island,
  em: number,
  bottom: number,
  question: boolean,
) {
  const a = head.rect,
    b = dot.rect;
  const gap = b.y - (a.y + a.h);
  return (
    punctuationHead(head, em, question) &&
    b.y + b.h >= bottom - 0.65 * em &&
    gap > 0 &&
    gap <= 0.35 * em &&
    Math.abs(a.x + a.w / 2 - b.x - b.w / 2) <= 0.24 * em &&
    Math.max(b.w, b.h) <= 0.36 * em &&
    Math.min(b.w, b.h) >= 2 &&
    Math.min(b.w, b.h) >= 0.6 * Math.max(b.w, b.h) &&
    dot.area >= 0.5 * b.w * b.h &&
    head.area >= 2 * dot.area
  );
}

function followsInk(
  f: PrintField,
  gray: Uint8Array,
  ink: Uint8Array,
  head: Rect,
) {
  const {
    em,
    bounds: { w },
  } = f;
  const center = head.x + head.w / 2;
  const left = Math.max(0, Math.floor(center - em * 0.6));
  const right = Math.min(w, Math.ceil(center + em * 0.6));
  let previous = 0;
  for (let y = Math.max(0, head.y - Math.ceil(em)); y < head.y; y++)
    for (let i = y * w + left; i < y * w + right; i++)
      if (ink[i] && f.mark[i] && gray[i] < 155) previous++;
  return previous >= Math.max(6, em * em * 0.06);
}

function punctuationHead(head: Island, em: number, question: boolean) {
  const { w, h } = head.rect;
  if (h < em * 0.42 || h > em * 1.15 || w > em) return false;
  return question
    ? isTerminalKanaHook(head)
    : h >= 2 * w && w <= em * 0.42 && head.area >= w * h * 0.4;
}

function isolatedBalloonReading(f: PrintField, b: TranslationBlock) {
  const { o, word, em } = f;
  if (
    b.sourceDirection !== "vertical" ||
    b.bubbleLayout?.origin !== "detected" ||
    !o.sourceEraseConstraintsByBlock?.[b.id] ||
    word.h < word.w ||
    em < 12 ||
    em > 64
  )
    return false;
  return !o.page.blocks.some(
    (p) =>
      p.id !== b.id &&
      rectsTouchOrOverlap(word, bboxToPixelRect(p.bbox, o.page)),
  );
}

function terminalFoot({ word, em }: PrintField) {
  const h = Math.min(word.h, Math.ceil(2 * em));
  return {
    x: word.x,
    y: word.y + word.h - h,
    w: Math.min(word.w, Math.ceil(1.9 * em)),
    h,
  };
}

export function finishBrushFlecks(
  f: PrintField,
  ink: Uint8Array,
  data: Uint8Array,
  edge: boolean,
  b: TranslationBlock,
) {
  const { gray, bounds, word, em } = f;
  if (!gray || !brushIslands(f, gray, ink, data, edge)) return;
  // approvedPatch has already verified a complete, automatic first pass
  // and white stock. A manual or overlapping reading cannot expand here.
  if (!isolatedBalloonReading(f, b)) return;
  const stop = b.sourceText.normalize("NFKC").trim().at(-1);
  finishBrushFragments(f, gray, ink, data, stop === "!");
  if (stop !== "?" && stop !== "!") return;
  const parts = endingIslands(f, gray, data, terminalFoot(f));
  if (parts.length !== 2) return;
  const [head, dot] = parts;
  if (
    !printedStop(head, dot, em, word.y + word.h - bounds.y, stop === "?") ||
    !followsInk(f, gray, ink, head.rect)
  )
    return;
  for (const p of parts) {
    mergeMaskIntoPage(ink, bounds.w, p.rect, p.data);
    mergeMaskIntoPage(data, bounds.w, p.rect, p.data);
  }
}
