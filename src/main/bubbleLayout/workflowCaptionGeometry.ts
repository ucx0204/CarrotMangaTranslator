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
