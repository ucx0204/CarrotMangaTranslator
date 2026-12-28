import { hashStableValue } from "./blockFingerprint";
import { resolveBlockDisplayText } from "./blockDisplayText";
import { getActiveGeneratedLettering } from "./generatedLettering";
import type { MangaPage } from "./libraryTypes";
import type { PageRevision } from "./pageRevisionTypes";

export type PageVisualRevision = `page-visual-v1:${string}`;

export type PageJobTargetSnapshot = {
  chapterId: string;
  pageId: string;
  revision: PageRevision;
};

/**
 * Content consumed by translation and inpainting jobs. Runtime status, errors
 * and timestamps are deliberately excluded, so acquiring a job lock does not
 * invalidate the job that just acquired it.
 */
export function createPageRevision(
  page: Pick<
    MangaPage,
    | "id"
    | "imagePath"
    | "inpaintedImagePath"
    | "inpaintMaskPath"
    | "maskProvenance"
    | "width"
    | "height"
    | "blocks"
    | "blockOrder"
    | "translationCompletion"
  >,
): PageRevision {
  return `page-v1:${hashStableValue({
    id: page.id,
    imagePath: page.imagePath,
    inpaintedImagePath: page.inpaintedImagePath,
    inpaintMaskPath: page.inpaintMaskPath,
    maskProvenance: page.maskProvenance,
    width: page.width,
    height: page.height,
    blocks: page.blocks,
    blockOrder: page.blockOrder,
    translationCompletion: page.translationCompletion,
  })}`;
}

/** Region and SFX jobs can adopt a mask computed from the same two images. */
function resolveCompatibleJobRevision<
  T extends Parameters<typeof createPageRevision>[0],
>(
  page: T,
  expectedRevision: string,
  revisionOf: (value: T) => PageRevision,
): PageRevision | undefined {
  const current = revisionOf(page);
  if (current === expectedRevision) return current;
  if (
    !page.inpaintedImagePath ||
    !page.inpaintMaskPath ||
    page.maskProvenance !== "derived-diff"
  )
    return undefined;
  // Auto-export fills a missing path. Codex can mark the provenance before
  // that happens. Reconstruct only those two prior states, never an old mask.
  const beforeExport = { ...page, inpaintMaskPath: undefined };
  if (
    revisionOf({ ...beforeExport, maskProvenance: undefined }) ===
      expectedRevision ||
    revisionOf(beforeExport) === expectedRevision
  )
    return current;
  return undefined;
}

export function matchesRegionPageRevision(
  page: Parameters<typeof createPageRevision>[0],
  expectedRevision: string,
): boolean {
  return (
    resolveCompatibleJobRevision(page, expectedRevision, createPageRevision) !==
    undefined
  );
}

/**
 * Only values that can change page pixels belong in this revision. Hidden OCR,
 * review metadata and other workflow-only fields are intentionally removed.
 */
export function createPageVisualRevision(
  page: Pick<
    MangaPage,
    | "id"
    | "imagePath"
    | "inpaintedImagePath"
    | "width"
    | "height"
    | "blocks"
    | "blockOrder"
  >,
): PageVisualRevision {
  const blocks = page.blocks.map(
    ({
      sourceText: _sourceText,
      confidence: _confidence,
      reviewStatus: _reviewStatus,
      reviewNote: _reviewNote,
      speakerId: _speakerId,
      glossaryEntryIds: _glossaryEntryIds,
      ...visual
    }) => ({
      ...visual,
      translatedText: resolveBlockDisplayText({
        ...visual,
        sourceText: _sourceText,
      }),
      ...(visual.generatedLettering
        ? {
            generatedLetteringActive: Boolean(
              getActiveGeneratedLettering({
                ...visual,
                sourceText: _sourceText,
              }),
            ),
          }
        : {}),
    }),
  );
  return `page-visual-v1:${hashStableValue({
    id: page.id,
    imagePath: page.imagePath,
    inpaintedImagePath: page.inpaintedImagePath,
    width: page.width,
    height: page.height,
    blocks,
    blockOrder: page.blockOrder,
  })}`;
}

export function createPageJobTargetSnapshot(
  chapterId: string,
  page: Parameters<typeof createPageRevision>[0],
): PageJobTargetSnapshot {
  return {
    chapterId,
    pageId: page.id,
    revision: createPageRevision(page),
  };
}

/**
 * SFX jobs also consume persisted detector candidates and their resolution
 * ledger. Keep this separate from the normal translation revision so review
 * metadata does not invalidate unrelated translation checkpoints.
 */
export function createSoundEffectReviewPageRevision(
  page: Parameters<typeof createPageRevision>[0] &
    Pick<MangaPage, "soundEffectReview">,
): PageRevision {
  return `page-v1:${hashStableValue({
    base: createPageRevision(page),
    soundEffectReview: page.soundEffectReview,
  })}`;
}

/**
 * A live SFX preview shows the original, plus optional translated blocks.
 * Only carry the user's markings to a refreshed preview when that original
 * and the detector and review history still match. This is never a save token.
 */
export function sameSoundEffectReviewSource(
  left: MangaPage,
  right: MangaPage,
): boolean {
  return (
    left.id === right.id &&
    left.imagePath === right.imagePath &&
    left.width === right.width &&
    left.height === right.height &&
    (left.soundEffectReview === right.soundEffectReview ||
      hashStableValue(left.soundEffectReview ?? null) ===
        hashStableValue(right.soundEffectReview ?? null))
  );
}

/** Keep every review decision in the comparison and carry the stored revision forward. */
export function resolveCompatibleSoundEffectRevision(
  page: Parameters<typeof createSoundEffectReviewPageRevision>[0],
  expectedRevision: string,
): PageRevision | undefined {
  return resolveCompatibleJobRevision(
    page,
    expectedRevision,
    createSoundEffectReviewPageRevision,
  );
}
