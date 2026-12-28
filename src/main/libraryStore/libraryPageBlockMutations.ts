import { createPageRevision } from "../../shared/pageRevision";
import {
  hashTranslationBlocks,
  hashStableValue,
} from "../../shared/blockFingerprint";
import { normalizeBlockType } from "../../shared/geometry";
import type {
  LibraryChapter,
  ChapterPagesPatch,
  LibraryPageRecord,
} from "../../shared/libraryTypes";
import type {
  SavePageBlocksRequest,
  SavePageBlocksUpdate,
  SavePagesBlocksRequest,
} from "../../shared/shareTypes";
import { resolveChapterStatus, nextChapterUpdatedAt } from "./chapterRecords";
import { hydrateChapter } from "./chapterSnapshots";
import {
  findChapterLocation,
  readChapterFile,
  readWorkFile,
} from "./libraryFiles";
import { runLibraryTransaction } from "./libraryTransaction";
import { stageChapterFile, stageWorkFile } from "./libraryTransactionFiles";
import { logLibraryWarning } from "./libraryLogger";
import { resolveCompletionAfterBlockMutation } from "./translationCompletionInvalidation";

export type SavePagesBlocksMutationRuntime = {
  findChapterLocation: typeof findChapterLocation;
  logWarning: typeof logLibraryWarning;
  now: () => string;
  readChapterFile: typeof readChapterFile;
  commitChapterAndWork: (
    chapter: LibraryChapter,
    updatedAt: string,
    assertCanCommit?: () => void,
  ) => Promise<void>;
};

const productionRuntime: SavePagesBlocksMutationRuntime = {
  findChapterLocation,
  logWarning: logLibraryWarning,
  now: () => new Date().toISOString(),
  readChapterFile,
  commitChapterAndWork: async (chapter, updatedAt, assertCanCommit) => {
    const work = await readWorkFile(chapter.workId);
    if (!work) {
      throw new Error("작품을 찾지 못했습니다.");
    }
    await runLibraryTransaction(
      "save-page-blocks",
      async (transaction) => {
        await stageChapterFile(transaction, chapter);
        await stageWorkFile(transaction, { ...work, updatedAt });
      },
      undefined,
      assertCanCommit,
    );
  },
};

function createCommitPagesBlocksMutation(
  runtime: SavePagesBlocksMutationRuntime,
): (
  request: SavePagesBlocksRequest,
  assertCanCommit?: () => void,
  preserveBlockOrder?: boolean,
) => Promise<LibraryChapter> {
  return async (request, assertCanCommit, preserveBlockOrder = false) => {
    assertCanCommit?.();
    assertValidPageBatch(request.pages);
    const locator = await runtime.findChapterLocation(request.chapterId);
    if (!locator) {
      throw new Error("저장할 화를 찾지 못했습니다.");
    }
    const chapter = await runtime.readChapterFile(
      locator.workId,
      locator.chapterId,
    );
    if (!chapter) {
      throw new Error("저장할 화를 찾지 못했습니다.");
    }

    const updates = resolvePageUpdates(chapter, request, runtime.logWarning);
    const now = nextChapterUpdatedAt(chapter, runtime.now());
    const nextChapter = applyPageUpdates(
      chapter,
      updates,
      now,
      preserveBlockOrder,
    );
    assertCanCommit?.();
    await runtime.commitChapterAndWork(nextChapter, now, assertCanCommit);
    return nextChapter;
  };
}

export function createSavePagesBlocksMutation(
  runtime: SavePagesBlocksMutationRuntime,
) {
  const commit = createCommitPagesBlocksMutation(runtime);
  return async (...args: Parameters<typeof commit>) =>
    hydrateChapter(await commit(...args));
}

export function createSavePagesBlocksPatchMutation(
  runtime: SavePagesBlocksMutationRuntime,
) {
  const commit = createCommitPagesBlocksMutation(runtime);
  return async (
    request: SavePagesBlocksRequest,
  ): Promise<ChapterPagesPatch> => {
    const chapter = await commit(request);
    const ids = new Set(request.pages.map((page) => page.pageId));
    const pages = hydrateChapter({
      ...chapter,
      pages: chapter.pages.filter((page) => ids.has(page.id)),
      pageOrder: chapter.pageOrder.filter((id) => ids.has(id)),
    }).pages;
    return {
      id: chapter.id,
      workId: chapter.workId,
      status: chapter.status,
      updatedAt: chapter.updatedAt,
      pageOrder: chapter.pageOrder,
      pages,
    };
  };
}

export const savePagesBlocksPatchUnlocked =
  createSavePagesBlocksPatchMutation(productionRuntime);

export const savePagesBlocksUnlocked =
  createSavePagesBlocksMutation(productionRuntime);

export function savePageBlocksUnlocked(
  request: SavePageBlocksRequest,
  assertCanCommit?: () => void,
  preserveBlockOrder = false,
): Promise<ReturnType<typeof hydrateChapter>> {
  return savePagesBlocksUnlocked(
    {
      chapterId: request.chapterId,
      dirtyVersion: request.dirtyVersion,
      saveReason: request.saveReason,
      pages: [
        {
          pageId: request.pageId,
          expectedRevision: request.expectedRevision,
          baseUpdatedAt: request.baseUpdatedAt,
          baseBlocksHash: request.baseBlocksHash,
          baseBlockOrderHash: request.baseBlockOrderHash,
          blocks: request.blocks,
          blockOrder: request.blockOrder,
        },
      ],
    },
    assertCanCommit,
    preserveBlockOrder,
  );
}

function assertValidPageBatch(pages: SavePageBlocksUpdate[]): void {
  if (pages.length === 0) {
    throw new Error("저장할 페이지가 없습니다.");
  }
  if (new Set(pages.map((page) => page.pageId)).size !== pages.length) {
    throw new Error("중복된 페이지 저장 요청입니다.");
  }
}

function resolvePageUpdates(
  chapter: LibraryChapter,
  request: SavePagesBlocksRequest,
  logWarning: typeof logLibraryWarning,
): Map<string, SavePageBlocksUpdate> {
  const pagesById = new Map(chapter.pages.map((page) => [page.id, page]));
  const updates = new Map<string, SavePageBlocksUpdate>();
  for (const update of request.pages) {
    const page = pagesById.get(update.pageId);
    if (!page) {
      throw new Error("저장할 페이지를 찾지 못했습니다.");
    }
    assertPageSaveAllowed(page, update, request, logWarning);
    updates.set(update.pageId, update);
  }
  return updates;
}

function assertPageSaveAllowed(
  page: LibraryPageRecord,
  update: SavePageBlocksUpdate,
  request: SavePagesBlocksRequest,
  logWarning: typeof logLibraryWarning,
): void {
  const currentBlocksHash = hashTranslationBlocks(page.blocks);
  const revisionMatches = matchesExpectedPageRevision(page, update);
  const blocksMatch =
    update.baseBlocksHash === undefined ||
    currentBlocksHash === update.baseBlocksHash;
  const sameVersion =
    !update.baseUpdatedAt || page.updatedAt === update.baseUpdatedAt;
  const orderMatches = matchesPageBlockOrder(page, update, sameVersion);
  const versionMatches =
    sameVersion || Boolean(update.baseBlocksHash && blocksMatch);
  if (revisionMatches && blocksMatch && versionMatches && orderMatches) return;
  logWarning("Page block save conflict", {
    chapterId: request.chapterId,
    pageId: update.pageId,
    baseUpdatedAt: update.baseUpdatedAt,
    currentUpdatedAt: page.updatedAt,
    baseBlocksHash: update.baseBlocksHash,
    currentBlocksHash,
    dirtyVersion: request.dirtyVersion,
    saveReason: request.saveReason,
  });
  throw new Error(
    "페이지가 다른 작업으로 갱신되었습니다. 최신 내용을 다시 불러온 뒤 저장해 주세요.",
  );
}

/** Timestamp drift may merge image changes, but must never overwrite a newer reading order. */
function matchesPageBlockOrder(
  page: LibraryPageRecord,
  update: SavePageBlocksUpdate,
  sameVersion: boolean,
): boolean {
  if (update.baseBlockOrderHash === undefined && sameVersion) return true;
  return (
    hashStableValue(page.blockOrder ?? null) ===
    (update.baseBlockOrderHash ?? hashStableValue(update.blockOrder ?? null))
  );
}

/** Versioned remote edits may not race a newly acquired page job. */
function matchesExpectedPageRevision(
  page: LibraryPageRecord,
  update: SavePageBlocksUpdate,
): boolean {
  if (update.expectedRevision === undefined) return true;
  return (
    page.analysisStatus !== "running" &&
    createPageRevision(page) === update.expectedRevision
  );
}

function applyPageUpdates(
  chapter: LibraryChapter,
  updates: Map<string, SavePageBlocksUpdate>,
  updatedAt: string,
  preserveBlockOrder: boolean,
): LibraryChapter {
  const pages = chapter.pages.map((page) => {
    const update = updates.get(page.id);
    if (!update) return page;
    const blocks = update.blocks.map((block) => ({
      ...block,
      type: normalizeBlockType(block.type),
    }));
    return {
      ...page,
      blocks,
      blockOrder: preserveBlockOrder
        ? update.blockOrder
        : normalizeSavedBlockOrder(
            update.blockOrder,
            blocks,
            page.soundEffectReview,
          ),
      translationCompletion: resolveCompletionAfterBlockMutation(
        page.translationCompletion,
        page.blocks,
        blocks,
      ),
      updatedAt,
    };
  });
  return {
    ...chapter,
    pages,
    status: resolveChapterStatus(pages),
    updatedAt,
  };
}

function normalizeSavedBlockOrder(
  requestedOrder: readonly string[] | undefined,
  blocks: LibraryPageRecord["blocks"],
  review: LibraryPageRecord["soundEffectReview"],
): string[] | undefined {
  if (!requestedOrder) return undefined;
  const knownIds = new Set(blocks.map((block) => block.id));
  const seen = new Set<string>();
  const order = requestedOrder.filter((id) => {
    if (!knownIds.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  // Review appends a primary sound and may split it into several blocks.
  // Keep that inferred tail dynamic on save and undo. A complete order
  // from the editor still wins, and malformed requests still get repaired.
  const first = blocks[order.length];
  if (
    first &&
    order.length === requestedOrder.length &&
    knownIds.size === blocks.length &&
    review?.resolvedRegions.some(({ blockId }) => blockId === first.id) &&
    blocks
      .slice(order.length)
      .every((block) => block.textRole === "sound" && !seen.has(block.id))
  ) {
    return order;
  }
  for (const block of blocks) {
    if (!seen.has(block.id)) order.push(block.id);
  }
  return order;
}
