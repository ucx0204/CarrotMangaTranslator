import { isDeepStrictEqual } from "node:util";
import {
  captionDisplayArea,
  captionGeometry,
  occupied,
} from "./workflowCaptionGeometry";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import { bboxOverlapRatio, bboxToPixels } from "../../shared/geometry";
import { pixelsToBbox } from "../../shared/bboxNormalization";
import {
  estimateReadableTextBoxSizePx,
  MIN_READABLE_FONT_SIZE_PX,
} from "../../shared/readableTextBox";

type Caption = NonNullable<ReturnType<typeof captionGeometry>>;

// Only stack text that already intersects. A real gap may be a panel line.
// Restrict both new rows to the common height inside the two source boxes.
function joinedFrame(first: Caption, last: Caption) {
  const a = first.box,
    b = last.box;
  const overlap = b.x + b.w - a.x;
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  const height = Math.max(a.h, b.h);
  if (
    overlap <= 0 ||
    overlap > 0.4 * Math.min(a.w, b.w) ||
    Math.abs(a.y - b.y) > 0.1 * height ||
    bottom - top < 0.7 * height ||
    bboxOverlapRatio(first.expanded, last.expanded) < 0.2
  )
    return;
  return { x: b.x, y: top, w: a.x + a.w - b.x, h: bottom - top };
}

function fits(b: TranslationBlock, box: BBox) {
  const size = estimateReadableTextBoxSizePx(b.translatedText, b, box);
  return size.width <= box.w && size.height <= box.h;
}

function divide(page: MangaPage, first: Caption, last: Caption) {
  const box = joinedFrame(first, last);
  if (!box) return;
  const target = pixelsToBbox(box, page.width, page.height);
  if (occupied(page, target, new Set([first.block, last.block]))) return;
  // Weight counts sublinearly. Even a short ending needs a full line.
  const gap = Math.max(2, Math.round(0.1 * Math.min(first.face, last.face)));
  const height = box.h - gap;
  const weight = Math.sqrt(first.length);
  const upper = {
    ...box,
    h: (height * weight) / (weight + Math.sqrt(last.length)),
  };
  const lower = { ...box, y: box.y + upper.h + gap, h: height - upper.h };
  if (!fits(first.block, upper) || !fits(last.block, lower)) return;
  return [
    pixelsToBbox(upper, page.width, page.height),
    pixelsToBbox(lower, page.width, page.height),
  ] as const;
}

function sameCaption(page: MangaPage, block: TranslationBlock) {
  const original = page.blocks.find((b) => b.id === block.id);
  return isDeepStrictEqual(block, original);
}

function orderedPairs(
  original: MangaPage,
  page: MangaPage,
  printed: Caption[],
  order: ReadonlyMap<string, number>,
) {
  const rows = new Map<TranslationBlock, TranslationBlock>();
  for (const first of printed) {
    if (
      !/\p{Script=Hiragana}$/u.test(first.block.sourceText.trimEnd()) ||
      !/[가-힣]$/u.test(first.block.translatedText)
    )
      continue;
    const index = order.get(first.block.id);
    if (index === undefined) continue;
    for (const last of printed) {
      if ((order.get(last.block.id) ?? -1) <= index) continue;
      const pair = divide(page, first, last);
      if (
        !pair ||
        ![first, last].every(({ block }) => sameCaption(original, block))
      )
        continue;
      [first, last].forEach(({ block }, i) =>
        rows.set(block, {
          ...block,
          renderBbox: pair[i],
          renderBboxSpace: "normalized_1000",
        }),
      );
    }
  }
  return rows;
}

type Limits = { left: number; right: number };

function outerLimits({ box, face }: Caption) {
  return { left: box.x - face / 2, right: box.x + box.w + face / 2 };
}

function tallColumn({ block, box }: Caption) {
  return block.sourceDirection === "vertical" && box.h >= 1.5 * box.w;
}

// A readable column can expand into a wider neighbour's original text even
// if the two display areas barely intersect. Reclaim the source gap without
// shrinking the neighbour or discarding the useful space on the other side.
function retractExpansion(
  cuts: Map<Caption, Limits>,
  first: Caption,
  last: Caption,
  original: MangaPage,
) {
  const fromRight = bboxOverlapRatio(first.expanded, last.block.bbox) > 0;
  const fromLeft = bboxOverlapRatio(last.expanded, first.block.bbox) > 0;
  if (fromLeft === fromRight) return;
  const [moving, fixed] = fromRight ? [first, last] : [last, first];
  if (
    !tallColumn(moving) ||
    moving.length <= 6 ||
    !sameCaption(original, fixed.block)
  )
    return;
  const limits = cuts.get(moving) ?? outerLimits(moving);
  if (fromRight) limits.left = Math.max(limits.left, moving.box.x);
  else limits.right = Math.min(limits.right, moving.box.x + moving.box.w);
  cuts.set(moving, limits);
}

// A readable minimum box is computed independently per block. Where they
// collide, trim both at the original column divide, leaving a quarter em.
function constrainPair(
  cuts: Map<Caption, Limits>,
  first: Caption,
  last: Caption,
  original: MangaPage,
) {
  const a = first.box,
    b = last.box;
  const overlap = b.x + b.w - a.x;
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const ratio = bboxOverlapRatio(first.expanded, last.expanded);
  if (
    overlap > 0.35 * Math.min(a.w, b.w) ||
    height < 0.5 * Math.min(a.h, b.h) ||
    !ratio
  )
    return;
  if (ratio < 0.05 || !tallColumn(first) || !tallColumn(last)) {
    if (overlap <= -2) retractExpansion(cuts, first, last, original);
    return;
  }
  const boundary = a.x + overlap / 2;
  const gutter =
    Math.max(2, Math.round(0.25 * Math.min(first.face, last.face))) / 2;
  const leading = cuts.get(first) ?? outerLimits(first);
  const trailing = cuts.get(last) ?? outerLimits(last);
  leading.left = Math.max(leading.left, boundary + gutter);
  trailing.right = Math.min(trailing.right, boundary - gutter);
  cuts.set(first, leading);
  cuts.set(last, trailing);
}

function columnSlot(page: MangaPage, c: Caption, limits: Limits) {
  const { box, face, block } = c;
  const prior = bboxToPixels(c.expanded, page.width, page.height);
  const left = Math.max(prior.x, limits.left);
  const right = Math.min(prior.x + prior.w, limits.right);
  // Preserve a single-glyph reading for short handwritten columns. Long
  // captions need their full available width for ordinary Korean words.
  const span = right - left;
  const w =
    box.w <= 2 * face && c.length <= 6 ? Math.min(span, 1.25 * face) : span;
  const size = MIN_READABLE_FONT_SIZE_PX;
  const lines = Math.floor(
    (box.h - 2) / (size * Math.max(1, block.lineHeight)),
  );
  const columns = Math.floor((w - 2) / (size * 1.1));
  if (columns < 1 || lines * columns < block.translatedText.length) return;
  const x = left + (span - w) / 2;
  return pixelsToBbox({ ...box, x, w }, page.width, page.height);
}

function separateColumns(
  original: MangaPage,
  page: MangaPage,
  printed: Caption[],
  order: ReadonlyMap<string, number>,
  rows: Map<TranslationBlock, TranslationBlock>,
) {
  const columns = printed
    .filter(
      ({ block, box }) =>
        !rows.has(block) && box.h >= box.w && order.has(block.id),
    )
    .sort(
      (a, b) => Number(order.get(a.block.id)) - Number(order.get(b.block.id)),
    );
  const cuts = new Map<Caption, Limits>();
  for (let i = 0; i < columns.length; i++)
    for (let j = i + 1; j < columns.length; j++)
      constrainPair(cuts, columns[i], columns[j], original);
  if (!cuts.size) return;
  const owners = new Set(Array.from(cuts.keys(), (c) => c.block));
  const slots = new Map<TranslationBlock, BBox>();
  for (const [c, limits] of cuts) {
    const target = columnSlot(page, c, limits);
    if (
      !target ||
      !sameCaption(original, c.block) ||
      occupied(page, target, owners)
    )
      return;
    for (const slot of slots.values())
      if (bboxOverlapRatio(slot, target) > 0) return;
    slots.set(c.block, target);
  }
  for (const [block, renderBbox] of slots)
    rows.set(block, {
      ...block,
      renderBbox,
      renderBboxSpace: "normalized_1000",
    });
}

// A long vertical column with no balloon may have a small horizontal
// fallback box. Only look for extra room if the source and translation
// share the same punctuation and it is likely to spill past the last word.
function projectedEndingEm(block: TranslationBlock) {
  if (block.translatedText.length > 128) return;
  const tail = /([가-힣]{2,})([.…⋯‥!?]{2,})$/u.exec(block.translatedText);
  if (
    !tail ||
    block.sourceText.trimEnd().match(/[.…⋯‥!?]+$/u)?.[0] !== tail[2] ||
    Number(block.sourceFontSizeConfidence) < 0.6 ||
    block.fontSizePx !== block.workflowOrigin?.initialFontSize
  )
    return;
  let em = tail[1].length;
  for (const mark of tail[2])
    em += mark === "." ? 0.32 : mark === "?" || mark === "!" ? 0.54 : 1;
  return em;
}

function endingSize(page: MangaPage, block: TranslationBlock) {
  const em = projectedEndingEm(block);
  if (!em) return;
  const target = captionGeometry(page, block);
  if (!target || target.face < MIN_READABLE_FONT_SIZE_PX) return;
  const prior = bboxToPixels(target.expanded, page.width, page.height);
  const center = prior.x + prior.w / 2;
  // Keep marginal titles and adjacent columns on their original path.
  if (
    Math.min(center, page.width - center) < page.width * 0.2 ||
    prior.h < 1.5 * prior.w ||
    prior.w > 4.5 * target.face
  )
    return;
  const projected = em * target.face;
  const width =
    2 * Math.ceil(Math.min(prior.w * 1.5, prior.w + target.face * 1.5) / 2);
  if (projected < prior.w || projected > 1.1 * width) return;
  return {
    rect: { ...prior, x: center - width / 2, w: width },
    guard: Math.max(4, Math.ceil(0.17 * target.face)),
  };
}

export function planCaptionEnding(page: MangaPage, block: TranslationBlock) {
  if (
    page.maskProvenance !== "actual-mask" ||
    !page.inpaintMaskPath ||
    block.sourceDirection !== "vertical"
  )
    return;
  const ending = endingSize(page, block);
  if (!ending) return;
  const { rect, guard } = ending;
  const x = Math.floor(rect.x) - guard,
    y = Math.floor(rect.y) - guard;
  const width = Math.ceil(rect.x + rect.w) + guard - x,
    height = Math.ceil(rect.y + rect.h) + guard - y;
  if (!captionDisplayArea(page, block, { x, y, w: width, h: height })) return;
  return {
    sample: { x, y, width, height },
    renderBbox: pixelsToBbox(rect, page.width, page.height),
  };
}

// Dots can make the measured face too small to identify a single column.
// In that case also require a tall strip and actual horizontal expansion.
function needsSingleColumn(target: Caption, letters: number) {
  const { block, box, expanded, face } = target;
  // Keep a lone syllable horizontal unless even a second dot cannot fit.
  if (letters === 1) return box.w <= 1.25 * face && box.h >= 2.8 * box.w;
  return (
    box.w <= 1.5 * face ||
    (box.h >= 2 * box.w &&
      expanded.w >= 1.5 * block.bbox.w &&
      fits({ ...block, renderDirection: "vertical" }, box))
  );
}

// A horizontal break inside "..." can push a dot onto the artwork. A
// single upright reading keeps the original marks in one editable cell.
function uprightEnding(target: Caption) {
  const { block, box, face } = target;
  const text = block.translatedText;
  const match = /^([가-힣]+(?: [가-힣]+)?)(?:\.{3}|…)$/u.exec(text);
  if (!match || !/(?:\.{3}|…)$/u.test(block.sourceText)) return false;
  const cells = match[1].length + (match[1].includes(" ") ? 0.5 : 1);
  return (
    block.sourceDirection === "vertical" &&
    block.fontSizePx === block.workflowOrigin?.initialFontSize &&
    box.w >= Math.max(face, 1.5 * MIN_READABLE_FONT_SIZE_PX) &&
    needsSingleColumn(target, match[1].length) &&
    box.h >=
      cells * Math.max(face, MIN_READABLE_FONT_SIZE_PX * block.lineHeight)
  );
}

// OCR recovered the head of a printed column. Only spend that additional
// height inside its measured outline. Keep the source width and a half-cell
// below the pause marks so they do not sit on a restored stroke.
function outlinedEnding(page: MangaPage, target: Caption, outline: BBox) {
  const { block, face, box } = target;
  if (
    page.maskProvenance !== "actual-mask" ||
    !page.inpaintMaskPath ||
    !block.workflowOrigin?.fontApplied ||
    outline.y >= box.y ||
    !captionDisplayArea(page, block, outline)
  )
    return;
  const x = Math.max(box.x, outline.x);
  const y = outline.y + Math.ceil(face * 0.1);
  const strip = {
    x,
    y,
    w: Math.min(box.x + box.w, outline.x + outline.w) - x,
    h:
      Math.min(box.y + box.h, outline.y + outline.h) -
      Math.ceil(0.5 * face) -
      y,
  };
  if (strip.h <= box.h || !uprightEnding({ ...target, box: strip })) return;
  return pixelsToBbox(strip, page.width, page.height);
}

function printedEnding(
  page: MangaPage,
  target: Caption,
  outlines?: ReadonlyMap<string, BBox>,
) {
  const outline = outlines?.get(target.block.id);
  const renderBbox = outline && outlinedEnding(page, target, outline);
  if (!renderBbox && !uprightEnding(target)) return;
  return {
    ...target.block,
    renderDirection: "vertical" as const,
    autoFitText: true,
    ...(renderBbox && {
      renderBbox,
      renderBboxSpace: "normalized_1000" as const,
    }),
  };
}

/** Stack two parts of a continuous caption first. Keep independent vertical
 * sources in separate columns, within their previous display areas. */
export function fitWorkflowCaptionRows(
  original: MangaPage,
  page: MangaPage,
  blocks: TranslationBlock[],
  outlines?: ReadonlyMap<string, BBox>,
) {
  if (
    !blocks.length ||
    !page.blockOrder ||
    !isDeepStrictEqual(original.blockOrder, page.blockOrder) ||
    page.imagePath !== original.imagePath ||
    page.inpaintedImagePath !== original.inpaintedImagePath
  )
    return new Map<TranslationBlock, TranslationBlock>();
  const printed = blocks.flatMap((b) => captionGeometry(page, b) ?? []);
  const order = new Map(page.blockOrder.map((id, index) => [id, index]));
  const rows = orderedPairs(original, page, printed, order);
  separateColumns(original, page, printed, order, rows);
  for (const c of printed) {
    const b = c.block;
    if (rows.has(b) || !order.has(b.id)) continue;
    const next = printedEnding(page, c, outlines);
    if (
      next &&
      sameCaption(original, b) &&
      !occupied(page, b.bbox, new Set([b]), true)
    )
      rows.set(b, next);
  }
  return rows;
}
