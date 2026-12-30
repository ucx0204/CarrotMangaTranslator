import {
  hashTranslationBlocks,
  hashStableValue,
} from "../../../shared/blockFingerprint";
import { constrainEditableRenderBbox } from "../../../shared/editableRenderGeometry";
import {
  normalizeBboxTo1000,
  normalizeRenderBboxTo1000,
} from "../../../shared/geometry";
import type {
  ChapterSnapshot,
  ChapterPagesPatch,
  MangaPage,
} from "../../../shared/libraryTypes";
import type { SavePageBlocksUpdate } from "../../../shared/shareTypes";
import type { ServerPageVersion } from "./chapterPersistenceTypes";

export function collectPageBlockUpdates(
  chapter: ChapterSnapshot,
  pageIds: string[],
  serverVersions: Map<string, ServerPageVersion>,
): SavePageBlocksUpdate[] {
  const pagesById = new Map(chapter.pages.map((page) => [page.id, page]));
  return pageIds.flatMap((pageId) => {
    const page = pagesById.get(pageId);
    if (!page) {
      return [];
    }
    const baseVersion = serverVersions.get(pageId);
    return [
      {
        pageId,
        baseUpdatedAt: baseVersion?.updatedAt ?? page.updatedAt,
        baseBlocksHash:
          baseVersion?.blocksHash ?? hashTranslationBlocks(page.blocks),
        baseBlockOrderHash:
          baseVersion?.blockOrderHash ??
          hashStableValue(page.blockOrder ?? null),
        blocks: serializePageBlocks(page),
        blockOrder: page.blockOrder,
      },
    ];
  });
}

function serializePageBlocks(page: MangaPage): MangaPage["blocks"] {
  return page.blocks.map((block) => {
    const bbox = normalizeBboxTo1000(
      block.bbox,
      { width: page.width, height: page.height },
      block.bboxSpace,
    );
    const renderBbox = block.renderBbox
      ? normalizeRenderBboxTo1000(
          block.renderBbox,
          { width: page.width, height: page.height },
          block.renderBboxSpace,
        )
      : undefined;
    return {
      ...block,
      bbox,
      bboxSpace:
        block.bboxSpace === "pixels" ? "normalized_1000" : block.bboxSpace,
      renderBbox: renderBbox
        ? constrainEditableRenderBbox(block, renderBbox)
        : undefined,
      renderBboxSpace: renderBbox ? "normalized_1000" : undefined,
    };
  });
}

/** Validate the save receipt before the queue merges submitted pages into the latest draft. */
export function mergeSavedChapterPages(
  chapter: ChapterSnapshot,
  patch: ChapterPagesPatch,
  updates: SavePageBlocksUpdate[],
): ChapterSnapshot {
  const savedById = new Map(patch.pages.map((page) => [page.id, page]));
  if (
    patch.id !== chapter.id ||
    updates.some((page) => !savedById.has(page.pageId))
  ) {
    throw new Error(
      "저장 응답에 편집한 페이지가 없습니다. 현재 편집을 보존했습니다.",
    );
  }
  return {
    ...chapter,
    ...patch,
    pages: chapter.pages.map((page) => {
      const saved = savedById.get(page.id);
      return saved ? withLocalProcessingTiming(saved, page) : page;
    }),
  };
}

/** Preserve the latest local timing without replacing an already reconciled receipt.
 * Its identity carries the server block/order fingerprints into the save queue. */
export function withLocalProcessingTiming(
  saved: MangaPage,
  local: MangaPage,
): MangaPage {
  return saved.processingTiming === local.processingTiming
    ? saved
    : { ...saved, processingTiming: local.processingTiming };
}
