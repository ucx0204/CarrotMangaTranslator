import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type {
  PrepareSoundEffectTranslationRequest,
  PrepareSoundEffectTranslationResult,
} from "../../shared/analysisTypes";
import {
  createSoundEffectReviewPageRevision,
  resolveCompatibleSoundEffectRevision,
} from "../../shared/pageRevision";
import type { PageRevision } from "../../shared/pageRevisionTypes";
import {
  normalizeSoundEffectReview,
  resolveEffectiveSoundEffectReviewRegions,
  SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
} from "../../shared/soundEffectReview";
import { hydrateChapter } from "./chapterSnapshots";
import { resolveChapterStatus, nextChapterUpdatedAt } from "./chapterRecords";
import {
  findChapterLocation,
  readChapterFile,
  readWorkFile,
  type ChapterFile,
} from "./libraryFiles";
import { runLibraryTransaction } from "./libraryTransaction";
import {
  stageChapterFile,
  stageWorkFile,
  stageSoundEffectRecovery,
  type SoundEffectRecoveryBuilder,
} from "./libraryTransactionFiles";
import { applySoundEffectReviewDraft } from "./librarySoundEffectReviewDraft";
import { createRestoreSoundEffectReviewMutation } from "./librarySoundEffectRestore";
import { resolveCompletionAfterBlockMutation } from "./translationCompletionInvalidation";

export type ResolvedSoundEffectBlock = {
  regionId: string;
  block: MangaPage["blocks"][number];
  additionalBlocks?: MangaPage["blocks"];
};

export type PrepareSoundEffectTranslationRuntime = {
  findChapterLocation: typeof findChapterLocation;
  readChapterFile: typeof readChapterFile;
  now: () => string;
  commitChapterAndWork: (
    chapter: ChapterFile,
    updatedAt: string,
    operation?: "restore-sound-effect-review" | "save-sound-effect-text",
  ) => Promise<void>;
};

export const soundEffectReviewRuntime: PrepareSoundEffectTranslationRuntime = {
  findChapterLocation,
  readChapterFile,
  now: () => new Date().toISOString(),
  commitChapterAndWork: async (chapter, updatedAt, operation) => {
    const work = await readWorkFile(chapter.workId);
    if (!work) throw new Error("작품을 찾지 못했습니다.");
    await runLibraryTransaction(
      operation ?? "prepare-sound-effect-translation",
      async (transaction) => {
        await stageChapterFile(transaction, chapter);
        await stageWorkFile(transaction, { ...work, updatedAt });
      },
    );
  },
};

/**
 * Commit the modal's complete review draft before starting the model job.
 * Detector regions remain immutable; only overrides, manual additions and the
 * dismissal ledger are updated. All touched pages share one transaction.
 */
export function createPrepareSoundEffectTranslationMutation(
  runtime: PrepareSoundEffectTranslationRuntime,
): (
  request: PrepareSoundEffectTranslationRequest,
) => Promise<PrepareSoundEffectTranslationResult> {
  return async (request) => {
    const locator = await runtime.findChapterLocation(request.chapterId);
    if (!locator) throw new Error("효과음 검토 화를 찾지 못했습니다.");
    const chapter = await runtime.readChapterFile(
      locator.workId,
      locator.chapterId,
    );
    if (!chapter) throw new Error("효과음 검토 화를 찾지 못했습니다.");
    const now = nextChapterUpdatedAt(chapter, runtime.now());
    const draftsByPageId = new Map(
      request.pages.map((draft) => [draft.pageId, draft]),
    );
    const includedByPage = new Map<string, string[]>();
    let dismissedRegionCount = 0;
    const pages = chapter.pages.map((page) => {
      const draft = draftsByPageId.get(page.id);
      if (!draft) return page;
      draftsByPageId.delete(page.id);
      if (!resolveCompatibleSoundEffectRevision(page, draft.pageRevision)) {
        throw new Error(
          `${page.name}: 효과음 후보가 변경되었습니다. 모달을 다시 열어 주세요.`,
        );
      }
      const applied = applySoundEffectReviewDraft(page, draft, now);
      includedByPage.set(page.id, applied.includedRegionIds);
      dismissedRegionCount += applied.dismissedRegionCount;
      return applied.page;
    });
    if (draftsByPageId.size > 0) {
      throw new Error("효과음 검토 페이지를 찾지 못했습니다.");
    }
    const nextChapter = { ...chapter, pages, updatedAt: now };
    await runtime.commitChapterAndWork(nextChapter, now);
    return buildPreparedSoundEffectResult(
      nextChapter,
      includedByPage,
      dismissedRegionCount,
    );
  };
}

export const prepareSoundEffectTranslationUnlocked =
  createPrepareSoundEffectTranslationMutation(soundEffectReviewRuntime);

export const restoreSoundEffectReviewUnlocked =
  createRestoreSoundEffectReviewMutation(soundEffectReviewRuntime);

function buildPreparedSoundEffectResult(
  chapter: ChapterFile,
  includedByPage: ReadonlyMap<string, string[]>,
  dismissedRegionCount: number,
): PrepareSoundEffectTranslationResult {
  const hydrated = hydrateChapter(chapter);
  const targets = hydrated.pages.flatMap((page) => {
    const regionIds = includedByPage.get(page.id);
    if (!regionIds?.length) return [];
    const pageRevision = createSoundEffectReviewPageRevision(page);
    return [{ pageId: page.id, pageRevision, regionIds }];
  });
  return {
    chapter: hydrated,
    targets,
    includedRegionCount: targets.reduce(
      (count, target) => count + target.regionIds.length,
      0,
    ),
    dismissedRegionCount,
  };
}

/**
 * Append translated SFX blocks and resolve their detector candidates in the
 * same library transaction. The persisted page is re-read and validated; no
 * renderer-supplied geometry or source text reaches this mutation.
 */
export function appendResolvedSoundEffectBlocksUnlocked(
  chapterId: string,
  pageId: string,
  expectedRevision: PageRevision,
  entries: readonly ResolvedSoundEffectBlock[],
  image?: { inpaintedImagePath: string; inpaintMaskPath?: string },
): Promise<ChapterSnapshot> {
  const page = { pageId, expectedRevision, entries };
  return appendResolvedPages(chapterId, [page], undefined, image);
}

type ResolvedPage = {
  pageId: string;
  expectedRevision: PageRevision;
  entries: readonly ResolvedSoundEffectBlock[];
};

export function appendResolvedSoundEffectPagesUnlocked(
  chapterId: string,
  pages: readonly ResolvedPage[],
  recovery: SoundEffectRecoveryBuilder,
) {
  return appendResolvedPages(chapterId, pages, recovery);
}

async function appendResolvedPages(
  chapterId: string,
  updates: readonly ResolvedPage[],
  recovery?: SoundEffectRecoveryBuilder,
  image?: { inpaintedImagePath: string; inpaintMaskPath?: string },
) {
  if (!updates.length || updates.some(({ entries }) => !entries.length))
    throw new Error("저장할 효과음 번역 결과가 없습니다.");
  const pending = new Map<string, ResolvedPage>();
  for (const update of updates) {
    if (pending.has(update.pageId))
      throw new Error("중복된 효과음 검토 페이지입니다.");
    assertUniqueEntries(update.entries);
    pending.set(update.pageId, update);
  }
  const locator = await findChapterLocation(chapterId);
  if (!locator) throw new Error("저장할 화를 찾지 못했습니다.");
  const chapter = await readChapterFile(locator.workId, locator.chapterId);
  if (!chapter) throw new Error("저장할 화를 찾지 못했습니다.");
  const updatedAt = nextChapterUpdatedAt(chapter);
  const pages = chapter.pages.map((page) => {
    const update = pending.get(page.id);
    if (!update) return page;
    pending.delete(page.id);
    if (!page.soundEffectReview)
      throw new Error("저장된 효과음 검토 후보를 찾지 못했습니다.");
    if (!resolveCompatibleSoundEffectRevision(page, update.expectedRevision))
      throw new Error(
        "효과음 검토 페이지가 작업 중 변경되었습니다. 페이지를 새로고침한 뒤 다시 시도하세요.",
      );
    assertEntriesStillPending(page, update.entries);
    return {
      ...applyResolvedSoundEffectEntries(page, update.entries, updatedAt),
      ...(image && {
        inpaintMaskPath: undefined,
        ...image,
        maskProvenance: undefined,
      }),
    };
  });
  if (pending.size)
    throw new Error("저장된 효과음 검토 후보를 찾지 못했습니다.");
  const status = resolveChapterStatus(pages);
  const nextChapter = { ...chapter, pages, status, updatedAt };
  const work = await readWorkFile(locator.workId);
  if (!work) throw new Error("작품을 찾지 못했습니다.");
  const saved = hydrateChapter(nextChapter);
  await runLibraryTransaction(
    "append-resolved-sound-effect-blocks",
    async (transaction) => {
      await stageChapterFile(transaction, nextChapter);
      await stageWorkFile(transaction, { ...work, updatedAt });
      if (recovery)
        await stageSoundEffectRecovery(transaction, saved, recovery);
    },
  );
  return saved;
}

/**
 * Hide a detector false positive from pending review without deleting its
 * immutable source region. This keeps the decision reversible in persisted
 * data and prevents a later detector refresh from silently resurrecting it.
 */
export async function dismissSoundEffectReviewRegionUnlocked(
  chapterId: string,
  pageId: string,
  regionId: string,
): Promise<ChapterSnapshot> {
  const locator = await findChapterLocation(chapterId);
  if (!locator) throw new Error("화를 찾지 못했습니다.");
  const chapter = await readChapterFile(locator.workId, locator.chapterId);
  if (!chapter) throw new Error("화를 찾지 못했습니다.");
  const page = chapter.pages.find((candidate) => candidate.id === pageId);
  const review = page?.soundEffectReview;
  if (!page || !review) throw new Error("효과음 검토 후보를 찾지 못했습니다.");
  const normalized = normalizeSoundEffectReview(review);
  if (
    !resolveEffectiveSoundEffectReviewRegions(normalized).some(
      (region) => region.id === regionId,
    )
  ) {
    throw new Error(`저장된 효과음 후보가 없습니다: ${regionId}`);
  }
  if (normalized.resolvedRegions.some((entry) => entry.regionId === regionId)) {
    throw new Error(`이미 번역된 효과음 후보입니다: ${regionId}`);
  }
  if (normalized.dismissedRegionIds?.includes(regionId)) {
    return hydrateChapter(chapter);
  }

  const now = nextChapterUpdatedAt(chapter);
  const pages = chapter.pages.map((candidate) =>
    candidate.id === pageId
      ? applyDismissedSoundEffectRegion(candidate, regionId, now)
      : candidate,
  );
  const nextChapter: ChapterFile = {
    ...chapter,
    pages,
    updatedAt: now,
  };
  const work = await readWorkFile(locator.workId);
  if (!work) throw new Error("작품을 찾지 못했습니다.");
  await runLibraryTransaction(
    "dismiss-sound-effect-review-region",
    async (transaction) => {
      await stageChapterFile(transaction, nextChapter);
      await stageWorkFile(transaction, { ...work, updatedAt: now });
    },
  );
  return hydrateChapter(nextChapter);
}

export function applyResolvedSoundEffectEntries(
  page: ChapterFile["pages"][number],
  entries: readonly ResolvedSoundEffectBlock[],
  now: string,
): ChapterFile["pages"][number] {
  const review = page.soundEffectReview;
  if (!review) return page;
  const nextBlocks = [
    ...page.blocks,
    ...entries.flatMap((entry) => [
      entry.block,
      ...(entry.additionalBlocks ?? []),
    ]),
  ];
  return {
    ...page,
    blocks: nextBlocks,
    soundEffectReview: {
      ...review,
      contractVersion: SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
      resolvedRegions: [
        ...review.resolvedRegions,
        ...entries.map((entry) => ({
          regionId: entry.regionId,
          blockId: entry.block.id,
          resolvedAt: now,
        })),
      ],
    },
    analysisStatus: "completed",
    translationCompletion: resolveCompletionAfterSoundEffectAppend(
      page.translationCompletion,
      page.blocks,
      nextBlocks,
    ),
    lastError: undefined,
    updatedAt: now,
  };
}

function resolveCompletionAfterSoundEffectAppend(
  current: ChapterFile["pages"][number]["translationCompletion"],
  previousBlocks: ChapterFile["pages"][number]["blocks"],
  nextBlocks: ChapterFile["pages"][number]["blocks"],
): ChapterFile["pages"][number]["translationCompletion"] {
  const invalidated = resolveCompletionAfterBlockMutation(
    current,
    previousBlocks,
    nextBlocks,
  );
  if (!invalidated || !current?.erasedBlockIds?.length) return invalidated;
  const nextIds = new Set(nextBlocks.map((block) => block.id));
  const preserved = current.erasedBlockIds.filter((id) => nextIds.has(id));
  return preserved.length > 0
    ? { ...invalidated, erasedBlockIds: preserved }
    : invalidated;
}

export function applyDismissedSoundEffectRegion(
  page: ChapterFile["pages"][number],
  regionId: string,
  now: string,
): ChapterFile["pages"][number] {
  const review = page.soundEffectReview;
  if (!review || review.dismissedRegionIds?.includes(regionId)) return page;
  return {
    ...page,
    soundEffectReview: {
      ...review,
      contractVersion: SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
      dismissedRegionIds: [...(review.dismissedRegionIds ?? []), regionId],
    },
    updatedAt: now,
  };
}

function assertEntriesStillPending(
  page: ChapterFile["pages"][number],
  entries: readonly ResolvedSoundEffectBlock[],
): void {
  const review = page.soundEffectReview;
  if (!review) throw new Error("저장된 효과음 검토 후보를 찾지 못했습니다.");
  const normalized = normalizeSoundEffectReview(review);
  const known = new Set(
    resolveEffectiveSoundEffectReviewRegions(normalized).map(
      (region) => region.id,
    ),
  );
  const resolved = new Set(
    normalized.resolvedRegions.map((entry) => entry.regionId),
  );
  const dismissed = new Set(normalized.dismissedRegionIds ?? []);
  for (const entry of entries) {
    if (!known.has(entry.regionId)) {
      throw new Error(`저장된 효과음 후보가 없습니다: ${entry.regionId}`);
    }
    if (resolved.has(entry.regionId) || dismissed.has(entry.regionId)) {
      throw new Error(`이미 처리된 효과음 후보입니다: ${entry.regionId}`);
    }
  }
}

function assertUniqueEntries(
  entries: readonly ResolvedSoundEffectBlock[],
): void {
  const blocks = entries.flatMap((entry) => [
    entry.block,
    ...(entry.additionalBlocks ?? []),
  ]);
  if (
    new Set(entries.map((entry) => entry.regionId)).size !== entries.length ||
    new Set(blocks.map((block) => block.id)).size !== blocks.length
  ) {
    throw new Error("중복된 효과음 번역 결과는 저장할 수 없습니다.");
  }
}

export function updateReviewedSoundEffectPage(
  chapter: ChapterFile,
  request: { pageId: string; pageRevision: string },
  timestamp: string,
  update: (
    page: ChapterFile["pages"][number],
    now: string,
  ) => ChapterFile["pages"][number],
): ChapterFile {
  const page = chapter.pages.find((v) => v.id === request.pageId);
  if (!page) throw new Error("효과음 검토 페이지를 찾지 못했습니다.");
  if (!resolveCompatibleSoundEffectRevision(page, request.pageRevision))
    throw new Error("효과음 후보가 변경되었습니다. 검토창을 다시 열어 주세요.");
  const now = nextChapterUpdatedAt(chapter, timestamp);
  const replacement = update(page, now);
  const pages = chapter.pages.map((v) => (v === page ? replacement : v));
  return {
    ...chapter,
    pages,
    status: resolveChapterStatus(pages),
    updatedAt: now,
  };
}
