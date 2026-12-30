import { isDeepStrictEqual } from "node:util";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../shared/blockFormat";
import {
  bboxToPixels,
  resolveEffectiveRenderBbox,
} from "../../shared/geometry";
import type { MangaPage } from "../../shared/libraryTypes";
import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import type { BBox, TranslationBlock } from "../../shared/textTypes";

type Column = { block: TranslationBlock; box: BBox; expanded: BBox };

function untouched(block: TranslationBlock) {
  return (
    block.sourceDirection === "vertical" &&
    block.workflowOrigin?.fontApplied &&
    block.fontSizePx === block.workflowOrigin.initialFontSize &&
    block.textDisplayMode === "translation-only" &&
    block.lineHeight === DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight &&
    !block.italic &&
    !block.textEffect &&
    !block.textGlow &&
    !block.textBackgroundEnabled &&
    /[\p{Script=Katakana}\p{Script=Hiragana}]/u.test(block.sourceText)
  );
}

function narrow({ block, box, expanded }: Column, page: MangaPage) {
  return (
    box.h >= 0.2 * page.height &&
    box.h >= 6 * box.w &&
    expanded.w >= 1.5 * block.bbox.w &&
    block.translatedText.replace(/[^가-힣]/gu, "").length >= 7 &&
    untouched(block)
  );
}

function anchor(column: Column, page: MangaPage) {
  const { block, box } = column;
  return (
    narrow(column, page) &&
    box.w <= 2 * Number(block.sourceFontFacePx) &&
    Number(block.sourceFontSizeConfidence) >= 0.65
  );
}

// A shaded background can defeat face-size measurement. An untouched auto
// column can still borrow direction, never size or font, from both sides.
function unmeasured(block: TranslationBlock) {
  return (
    block.fontSizeIntent === undefined &&
    block.sourceFontFacePx === undefined &&
    block.autoFitText &&
    !block.workflowOrigin?.sizeApplied &&
    !block.layoutIntentSuppressed &&
    (!block.layoutIntent || block.layoutIntent === "auto") &&
    !block.letterSpacing &&
    (block.fontWidthScale ?? 1) === 1 &&
    /^[가-힣0-9\p{P} ]+$/u.test(block.translatedText)
  );
}

function betweenColumns(current: Column, anchors: Column[]) {
  let left = false,
    right = false;
  const { box, block } = current;
  for (const { block: peer, box: other } of anchors) {
    if (
      block.fontFamily !== peer.fontFamily ||
      Math.min(box.w, other.w) < Math.max(box.w, other.w) * 0.8 ||
      Math.abs(box.y - other.y) > Math.min(box.h, other.h) * 0.08
    )
      continue;
    if (other.x + other.w <= box.x) left = true;
    if (other.x >= box.x + box.w) right = true;
    if (left && right) return true;
  }
  return false;
}

function unmeasuredColumn(page: MangaPage, block: TranslationBlock) {
  if (!unmeasured(block)) return;
  const box = bboxToPixels(block.bbox, page.width, page.height);
  const step = MIN_READABLE_FONT_SIZE_PX * Math.max(1, block.lineHeight);
  if (
    box.w < 1.5 * MIN_READABLE_FONT_SIZE_PX ||
    box.h < block.translatedText.length * step
  )
    return;
  const expanded = resolveEffectiveRenderBbox(
    block,
    page,
    block.translatedText,
  );
  const column = { block, box, expanded };
  if (narrow(column, page)) return column;
}

function atEdge({ block, box }: Column, page: MangaPage) {
  const center = (box.x + box.w / 2) / page.width;
  return (
    Math.min(center, 1 - center) < 0.1 &&
    box.h >= 8 * box.w &&
    block.translatedText.length >= 8
  );
}

/** A row of narrow panels can have matching upright captions across
 * gutters. Require two independently confirmed side columns. */
export function panelColumns(
  original: MangaPage,
  output: MangaPage,
  measured: Column[],
  upright: ReadonlySet<TranslationBlock>,
) {
  if (
    !measured.length ||
    original.imagePath !== output.imagePath ||
    original.inpaintedImagePath !== output.inpaintedImagePath ||
    !isDeepStrictEqual(original.blockOrder, output.blockOrder)
  )
    return [];
  const same = (block: TranslationBlock) =>
    isDeepStrictEqual(
      block,
      original.blocks.find((b) => b.id === block.id),
    );
  const strong = measured.filter((c) => anchor(c, output) && same(c.block));
  const aligned = strong.filter(({ block }) => upright.has(block));
  const result = new Set(
    strong
      .filter((c) => !upright.has(c.block) && atEdge(c, output))
      .map((c) => c.block),
  );
  if (aligned.length < 2) return result;
  for (const block of output.blocks) {
    if (upright.has(block)) continue;
    const column =
      strong.find((c) => c.block === block) ?? unmeasuredColumn(output, block);
    if (column && betweenColumns(column, aligned) && same(block))
      result.add(block);
  }
  return result;
}
