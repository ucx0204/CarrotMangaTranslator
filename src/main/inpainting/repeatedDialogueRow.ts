import type { TranslationBlock } from "../../shared/textTypes";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { maskComponents } from "./rasterMasks";
import { shapeAgreement } from "./qwenRepeatedGlyphs";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { trimWindowMask, unionWindowMasks } from "./koharuTypographyMask";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import {
  expandRect,
  bboxToPixelRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";

type Plan = { modelMask: Mask; compositeMask: Mask; constraint: Mask | null };
type Piece = Mask & { area: number; owned: boolean; shape?: Float32Array };
type Pair = { first: Piece; second: Piece; shift: number };

function components(o: PaperSelection, m: Mask, f: PixelRect) {
  const selected = projectWindowMask(m, f);
  const ink = new Uint8Array(selected.length);
  for (let i = 0; i < ink.length; i++) {
    const p = 4 * ((f.y + Math.floor(i / f.w)) * o.width + f.x + (i % f.w));
    if (
      o.bitmap[p] !== o.bitmap[p + 1] ||
      o.bitmap[p + 1] !== o.bitmap[p + 2] ||
      o.bitmap[p + 3] !== 255
    )
      return;
    ink[i] = Number(o.bitmap[p] < 139);
  }
  return maskComponents(ink, f.w, f.h, 6).map(({ data, rect, area }): Piece => {
    let count = 0;
    data.forEach((value, i) => {
      if (value)
        count +=
          selected[
            (rect.y + Math.floor(i / rect.w)) * f.w + rect.x + (i % rect.w)
          ];
    });
    return { data, bounds: rect, area, owned: count >= area * 0.58 };
  });
}
function samePiece(a: Piece, b: Piece) {
  const p = a.bounds,
    q = b.bounds;
  return (
    Math.abs(p.y - q.y) <= 1 &&
    Math.abs(p.w - q.w) <= 2 &&
    Math.abs(p.h - q.h) <= 2 &&
    Math.min(a.area, b.area) > 0.76 * Math.max(a.area, b.area) &&
    shapeAgreement(a, b) >= 0.61
  );
}
function matchingParts(parts: Piece[], edge: number, em: number) {
  const pairs: Pair[] = [];
  for (const first of parts)
    for (const second of parts) {
      const a = first.bounds,
        b = second.bounds;
      if (second.owned || b.x < edge || a.x > edge + 0.5 * em) continue;
      const shift = b.x - a.x;
      if (shift >= 1.4 * em && shift <= 3.5 * em && samePiece(first, second))
        pairs.push({ first, second, shift });
    }
  return pairs;
}

// Registration requires repeated shapes at one common offset. A fragment
// past the detector's edge is only included if its counterpart and two
// more, already detected, strokes all agree on that offset.
function repeatedGroup(pairs: Pair[], em: number) {
  for (const anchor of pairs) {
    const row = pairs.filter(
      ({ first, shift }) =>
        Math.abs(shift - anchor.shift) <= 1 &&
        Math.abs(first.bounds.y - anchor.first.bounds.y) < 0.42 * em,
    );
    if (new Set(row.filter((p) => p.first.owned).map((p) => p.first)).size < 2)
      continue;
    const tail = row.find(
      (p) => !p.first.owned && p.second.bounds.h > 0.5 * em,
    );
    if (!tail) continue;
    const left = Math.min(...row.map((p) => p.first.bounds.x));
    if (tail.first.bounds.x - left > em) return row;
  }
}
function completion(row: Pair[], bounds: PixelRect, em: number) {
  const data = new Uint8Array(bounds.w * bounds.h);
  for (const { first, second } of row) {
    mergeMaskIntoPage(data, bounds.w, first.bounds, first.data);
    mergeMaskIntoPage(data, bounds.w, second.bounds, second.data);
  }
  return trimWindowMask({
    bounds,
    data: dilateBinaryMaskDisk(data, bounds.w, bounds.h, Math.ceil(0.28 * em)),
  });
}

// Protect a separate, smaller baseline underneath the reading. Its small
// isolated strokes cannot be used to infer a wider glow for the main text.
function smallLine(parts: Piece[], bottom: number, em: number) {
  const row = parts.filter(
    ({ bounds: r }) =>
      r.y >= bottom + 0.23 * em && r.y <= bottom + 0.6 * em && r.h <= 0.42 * em,
  );
  if (row.length < 6) return;
  const x = row.map((p) => p.bounds.x);
  if (Math.max(...x) - Math.min(...x) < 2.5 * em) return;
  const y = row.map((p) => p.bounds.y);
  if (Math.max(...y) - Math.min(...y) < 0.2 * em) return Math.min(...y) - 3;
}
function reserve(mask: Mask, stop?: number) {
  if (stop === undefined || stop >= mask.bounds.y + mask.bounds.h) return mask;
  const offset = (stop - mask.bounds.y) * mask.bounds.w;
  const data = new Uint8Array(mask.data);
  data.fill(0, offset);
  return { ...mask, data };
}
function eligible(o: PaperSelection, b: TranslationBlock, m: Mask) {
  const em = b.sourceFontFacePx ?? 0,
    word = bboxToPixelRect(b.bbox, o.page);
  if (
    !b.workflowOrigin ||
    b.sourceDirection !== "horizontal" ||
    o.blockId ||
    o.excludedBlockIds?.length
  )
    return;
  if (
    em >= 14 &&
    em <= 52 &&
    word.w >= 5 * em &&
    word.w * word.h <= 150000 &&
    word.x + word.w - m.bounds.x - m.bounds.w >= 0.75 * em
  )
    return { word, em };
}
export function completeRepeatedRow(
  o: PaperSelection,
  b: TranslationBlock,
  plan: Plan,
) {
  const m = plan.modelMask,
    input = eligible(o, b, m);
  if (!input || !plan.constraint) return;
  const { word, em } = input,
    frame = expandRect(word, o.width, o.height, Math.round(1.5 * em));
  if (
    o.page.blocks.some(
      (peer) =>
        peer.id !== b.id &&
        rectsTouchOrOverlap(frame, bboxToPixelRect(peer.bbox, o.page)),
    )
  )
    return;
  const pieces = components(o, m, frame);
  if (!pieces || pieces.length > 500) return;
  const right = m.bounds.x + m.bounds.w - frame.x;
  const type = pieces.filter(
    ({ bounds: r, area }) =>
      r.x >= right - 3.5 * em &&
      Math.max(r.w, r.h) <= 1.15 * em &&
      area >= 0.02 * em * em,
  );
  const row = repeatedGroup(matchingParts(type, right, em), em);
  if (!row) return;
  const mark = completion(row, frame, em);
  const bottom = m.bounds.y + m.bounds.h;
  const small = smallLine(pieces, bottom - frame.y, em);
  const stop = small === undefined ? undefined : frame.y + small;
  plan.compositeMask = reserve(
    unionWindowMasks(plan.compositeMask, mark),
    stop,
  );
  plan.constraint = reserve(unionWindowMasks(plan.constraint, mark), stop);
}

type Part = ReturnType<typeof maskComponents>[number] & { detected: number };
function rounded(p: Part, radius: number) {
  return {
    bounds: p.rect,
    data: dilateBinaryMaskDisk(p.data, p.rect.w, p.rect.h, radius),
  };
}
export function pairedCorner(a: Part, b: Part, em: number) {
  const r = a.rect,
    s = b.rect;
  if (
    b.detected < 0.55 * b.area ||
    s.y - r.y < 1.4 * em ||
    Math.abs(r.x - s.x) > 0.42 * em ||
    Math.abs(r.w - s.w) > 0.24 * em ||
    Math.abs(r.h - s.h) > 0.24 * em ||
    Math.min(a.area, b.area) < 0.62 * Math.max(a.area, b.area)
  )
    return false;
  // Hand-drawn Japanese corner brackets tilt and bend. Compare the two
  // silhouettes after a half turn, allowing small changes in pen weight.
  const radius = Math.max(1, Math.round(0.05 * em));
  const left = rounded(a, radius),
    right = rounded(b, radius);
  const rotated = shapeAgreement(left, {
    bounds: right.bounds,
    data: right.data.slice().reverse(),
  });
  return rotated > 0.6 && rotated > shapeAgreement(left, right) + 0.1;
}
