import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import { allowsLongTokenFallback } from "../../shared/textWrapping";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS as defaults } from "../../shared/blockFormat";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import {
  bboxOverlapRatio,
  bboxToPixels,
  normalizeBboxTo1000,
  resolveBlockSelectionBounds,
  resolveEffectiveRenderBbox,
} from "../../shared/geometry";
import { pixelsToBbox } from "../../shared/bboxNormalization";

export function preservesCaptionSpacing(b: TranslationBlock) {
  return (
    b.lineHeight === defaults.lineHeight &&
    b.wordBreak &&
    allowsLongTokenFallback(b.wordBreak) &&
    b.bubbleLayoutPaddingRatio === undefined &&
    !b.italic &&
    !b.textEffect &&
    !b.textGlow &&
    !b.textBackgroundEnabled &&
    (b.outlineWidthScale ?? 1) === 1 &&
    b.outlineWidthPx === undefined &&
    !b.outerOutlineWidthPx
  );
}

export function captionGeometry(page: MangaPage, b: TranslationBlock) {
  if (
    !preservesCaptionSpacing(b) ||
    b.textDisplayMode !== "translation-only" ||
    !(Number(b.sourceFontSizeConfidence) >= 0.5) ||
    !(Number(b.sourceFontFacePx) > 0) ||
    !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(b.sourceText)
  )
    return;
  const length = b.translatedText.replace(/ /gu, "").length;
  if (length < 3 && !/^[가-힣]…$/u.test(b.translatedText)) return;
  const box = bboxToPixels(b.bbox, page.width, page.height);
  const expanded = resolveEffectiveRenderBbox(b, page, b.translatedText);
  return { block: b, box, expanded, face: Number(b.sourceFontFacePx), length };
}

export function occupied(
  page: MangaPage,
  target: BBox,
  owners: ReadonlySet<TranslationBlock>,
  includeTransforms = false,
) {
  return page.blocks.some(
    (b) =>
      !owners.has(b) &&
      (bboxOverlapRatio(
        target,
        normalizeBboxTo1000(b.bbox, page, b.bboxSpace),
      ) > 0 ||
        bboxOverlapRatio(
          target,
          resolveEffectiveRenderBbox(b, page, b.translatedText),
        ) > 0 ||
        (includeTransforms &&
          bboxOverlapRatio(target, resolveBlockSelectionBounds(b, page)) > 0)),
  );
}

export function captionDisplayArea(
  page: MangaPage,
  block: TranslationBlock,
  bounds: BBox,
  owners: ReadonlySet<TranslationBlock> = new Set([block]),
) {
  const { x, y, w, h } = bounds;
  if (
    x < 0 ||
    y < 0 ||
    x + w > page.width ||
    y + h > page.height ||
    !(w * h <= 262144)
  )
    return;
  const area = pixelsToBbox(bounds, page.width, page.height);
  if (occupied(page, area, owners, true)) return;
  const review = page.soundEffectReview;
  if (!review) return area;
  const groups = [review.regions, review.manualRegions, review.regionOverrides];
  for (const group of groups)
    if (group.some(({ bbox }) => bboxOverlapRatio(bbox, area) > 0)) return;
  return area;
}

// Retain an editorial mark in both languages. Do not generalize this to a
// tall ordinary speech balloon, a lone star or text with explicit newlines.
export function sameReadingMarks(block: TranslationBlock) {
  const signs = /[☆★◆◇■□※●○▲△▼▽♪♫]/gu;
  const source = block.sourceText.match(signs)?.join("");
  if (!source) return false;
  // Music and decorative marks can also separate two clauses in a rail.
  // Keep their order and whether the first sign actually heads the text.
  return (
    source === block.translatedText.match(signs)?.join("") &&
    block.sourceText.startsWith(source[0]) ===
      block.translatedText.startsWith(source[0]) &&
    /^[가-힣0-9\p{P} ]+$/u.test(block.translatedText.replace(signs, ""))
  );
}

export function markedMargin(block: TranslationBlock) {
  return (
    block.workflowOrigin?.printEvidence === "margin" && sameReadingMarks(block)
  );
}

// A tall marginal caption that is only one or two source glyphs wide has
// no room for horizontal words. Require a measured face and space for a
// single vertical reading; a long thin sound effect alone is not evidence.
export function marginColumn(
  { block, box }: { block: TranslationBlock; box: BBox },
  page: MangaPage,
) {
  const center = (box.x + box.w / 2) / page.width;
  return (
    Math.min(center, 1 - center) <= 0.16 &&
    box.h >= 0.2 * page.height &&
    box.h >= 5 * box.w &&
    Number(block.sourceFontSizeConfidence) >= 0.5 &&
    box.w <= 2 * Number(block.sourceFontFacePx) &&
    block.translatedText.replace(/[^가-힣0-9]/gu, "").length >= 8
  );
}

export function automaticCaption(b: TranslationBlock, band = false) {
  return (
    b.fontSizeIntent === "source-match" &&
    b.workflowOrigin?.sizeApplied &&
    !b.layoutIntentSuppressed &&
    (!b.layoutIntent || b.layoutIntent === "auto") &&
    !b.letterSpacing &&
    (b.fontWidthScale ?? 1) === 1 &&
    (band || /^[가-힣0-9\p{P} ]+$/u.test(b.translatedText))
  );
}

export function printedColumn(page: MangaPage, block: TranslationBlock) {
  if (block.sourceDirection !== "vertical") return;
  const box = bboxToPixels(block.bbox, page.width, page.height);
  const size = MIN_READABLE_FONT_SIZE_PX;
  const glyphs = Array.from(block.translatedText).length;
  // Long Korean text must fit a single original column even at minimum size.
  if (
    box.h < 4 * box.w ||
    box.w < 1.5 * size ||
    glyphs < 5 ||
    box.h < glyphs * size * Math.max(1, block.lineHeight)
  )
    return;
  const expanded = resolveEffectiveRenderBbox(
    block,
    page,
    block.translatedText,
  );
  return { block, box, expanded };
}
type Column = NonNullable<ReturnType<typeof printedColumn>>;

export function adjacentColumns(first: Column, second: Column) {
  const a = first.box,
    b = second.box;
  const h = Math.max(a.h, b.h),
    w = Math.max(a.w, b.w);
  const gap = Math.max(a.x - b.x - b.w, b.x - a.x - a.w);
  return (
    gap >= 0 &&
    gap <= 1.2 * w &&
    Math.abs(a.y - b.y) < 0.12 * h &&
    Math.min(a.h, b.h) >= 0.7 * h &&
    Math.min(a.w, b.w) >= 0.6 * w &&
    bboxOverlapRatio(first.expanded, second.expanded) >= 0.2
  );
}
