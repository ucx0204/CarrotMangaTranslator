import { resolvePageDialogueFontSizes } from "./dialogueFontSizeMatching";
import { resolveBlockDisplayText } from "../../../shared/blockDisplayText";
import type { ChapterSnapshot, MangaPage } from "../../../shared/libraryTypes";
import type { TranslationBlock } from "../../../shared/textTypes";
import type { BlockFontCatalog } from "./fonts";
import { resolveBlockTextLayout } from "./overlayLayout";
import { resolvePageSourceFontFaceFallbacks } from "./sourceFontSizeMatching";
import {
  FONT_SIZE_STEP_PX,
  clampFontSizePx,
} from "../../../shared/blockFormatValues";

export type FontSizeAdjustment = -1 | 1;

/**
 * Applies a relative font-size edit against the supplied (latest) chapter.
 * Returning the same object for a missing target or a no-op bound prevents an
 * empty history entry from being recorded by useCurrentChapterUpdater.
 */
export function adjustBlockFontSizeInChapter(
  chapter: ChapterSnapshot,
  pageId: string,
  blockId: string,
  adjustment: FontSizeAdjustment,
  fontCatalog: BlockFontCatalog,
): ChapterSnapshot {
  return adjustBlocksFontSizeInChapter(
    chapter,
    pageId,
    [blockId],
    adjustment,
    fontCatalog,
  );
}

export function adjustBlocksFontSizeInChapter(
  chapter: ChapterSnapshot,
  pageId: string,
  blockIds: readonly string[],
  adjustment: FontSizeAdjustment,
  fontCatalog: BlockFontCatalog,
): ChapterSnapshot {
  const targetPage = chapter.pages.find((page) => page.id === pageId);
  if (!targetPage) {
    return chapter;
  }

  const targetIds = new Set(blockIds);
  const pageSize = { width: targetPage.width, height: targetPage.height };
  // All selected blocks resolve against the same original page, before edits.
  const needsLayout = targetPage.blocks.some(
    (block) =>
      targetIds.has(block.id) &&
      ((block.autoFitText ?? true) || block.fontSizeIntent === "source-match"),
  );
  const fallbacks = needsLayout
    ? resolvePageSourceFontFaceFallbacks(targetPage.blocks, pageSize)
    : undefined;
  const dialogueSizes = needsLayout
    ? resolvePageDialogueFontSizes(targetPage.blocks, pageSize, fontCatalog)
    : undefined;
  let changed = false;
  const blocks = targetPage.blocks.map((block) => {
    if (!targetIds.has(block.id)) {
      return block;
    }
    const next = adjustBlockFontSize(
      block,
      targetPage,
      adjustment,
      fontCatalog,
      fallbacks?.get(block.id),
      dialogueSizes?.get(block.id),
    );
    changed ||= next !== block;
    return next;
  });
  if (!changed) {
    return chapter;
  }

  return {
    ...chapter,
    pages: chapter.pages.map((page) =>
      page.id === pageId
        ? { ...page, blocks, updatedAt: new Date().toISOString() }
        : page,
    ),
  };
}

function adjustBlockFontSize(
  block: TranslationBlock,
  page: MangaPage,
  adjustment: FontSizeAdjustment,
  fontCatalog: BlockFontCatalog,
  sourceFontFaceFallbackPx?: number,
  dialogueFontSizePx?: number,
): TranslationBlock {
  const autoFitText = block.autoFitText ?? true;
  const usesResolvedFontSize =
    autoFitText || block.fontSizeIntent === "source-match";
  const naturalPageSize = { width: page.width, height: page.height };
  const layout = usesResolvedFontSize
    ? resolveBlockLayoutWithDialogue(
        block,
        naturalPageSize,
        fontCatalog,
        sourceFontFaceFallbackPx,
        dialogueFontSizePx,
      )
    : undefined;
  const fontSizePx = clampFontSizePx(
    (layout?.fontSizePx ?? block.fontSizePx) + adjustment * FONT_SIZE_STEP_PX,
  );
  if (
    !usesResolvedFontSize &&
    !autoFitText &&
    fontSizePx === block.fontSizePx
  ) {
    return block;
  }
  return {
    ...block,
    // Switching to manual sizing also freezes the spacing visible in the editor.
    ...layout?.fittedSpacing,
    autoFitText: false,
    fontSizePx,
    fontSizeIntent: "manual",
  };
}

/**
 * Resolves the base font size that the production overlay renders in source
 * page pixels. This is intentionally shared by the canvas adjustment action
 * and the format inspector so an auto-fitted block never reports only its
 * stored seed size.
 */
export function resolveBlockFontSizeAtNaturalPageScale(
  block: TranslationBlock,
  pageSize: Readonly<{ width: number; height: number }>,
  fontCatalog: BlockFontCatalog,
  sourceFontFaceFallbackPx?: number,
  peers?: readonly TranslationBlock[] | ReadonlyMap<string, number>,
): number {
  // Repeated reads of one snapshot can pass the dialogue targets already
  // measured for that page. A one-off read can still supply its blocks.
  const dialogueSizes =
    peers && !("get" in peers)
      ? resolvePageDialogueFontSizes(peers, pageSize, fontCatalog)
      : peers;
  return resolveBlockLayoutWithDialogue(
    block,
    pageSize,
    fontCatalog,
    sourceFontFaceFallbackPx,
    dialogueSizes?.get(block.id),
  ).fontSizePx;
}

function resolveBlockLayoutWithDialogue(
  block: TranslationBlock,
  pageSize: Readonly<{ width: number; height: number }>,
  fontCatalog: BlockFontCatalog,
  sourceFontFaceFallbackPx?: number,
  dialogueFontSizePx?: number,
) {
  const displayText = resolveBlockDisplayText(block) || "...";
  return resolveBlockTextLayout(
    block,
    displayText,
    pageSize,
    pageSize,
    fontCatalog,
    { sourceFontFaceFallbackPx, dialogueFontSizePx },
  );
}
