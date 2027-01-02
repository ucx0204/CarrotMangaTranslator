import type { StartSoundEffectTranslationRequest } from "../../shared/analysisTypes";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import {
  createSoundEffectReviewPageRevision,
  resolveCompatibleSoundEffectRevision,
} from "../../shared/pageRevision";
import type { PageRevision } from "../../shared/pageRevisionTypes";
import {
  resolvePendingSoundEffectReviewRegions,
  type SoundEffectReviewRegion,
} from "../../shared/soundEffectReview";

export type StoredSoundEffectTarget = {
  page: MangaPage;
  pageIndex: number;
  revision: PageRevision;
  regions: SoundEffectReviewRegion[];
};

/** Resolve every renderer selection against the authoritative stored chapter. */
export function resolveStoredSoundEffectTargets(
  chapter: ChapterSnapshot,
  request: StartSoundEffectTranslationRequest,
): StoredSoundEffectTarget[] {
  if (chapter.id !== request.chapterId) {
    throw new Error("효과음 번역 화가 다릅니다.");
  }
  const pages = new Map(
    chapter.pages.map((page, pageIndex) => [page.id, { page, pageIndex }]),
  );
  return request.targets.map((requested) => {
    const stored = pages.get(requested.pageId);
    if (!stored) {
      throw new Error(`효과음 번역 페이지가 없습니다: ${requested.pageId}`);
    }
    const { page, pageIndex } = stored;
    const revision = resolveCompatibleSoundEffectRevision(
      page,
      requested.pageRevision,
    );
    if (!revision) {
      throw new Error(
        `${page.name}: 효과음 후보가 변경되었습니다. 페이지를 새로고침한 뒤 다시 시도하세요.`,
      );
    }
    const pending = resolvePendingSoundEffectReviewRegions(
      page.soundEffectReview,
      page.blocks,
    );
    const requestedIds = requested.regionIds
      ? new Set(requested.regionIds)
      : null;
    const regions = requestedIds
      ? pending.filter((region) => requestedIds.has(region.id))
      : pending;
    if (requestedIds && regions.length !== requestedIds.size) {
      throw new Error(
        `${page.name}: 선택한 효과음이 번역 대상에서 빠졌습니다. 대상을 다시 선택해 주세요.`,
      );
    }
    if (regions.length === 0) {
      throw new Error(`${page.name}: 번역할 효과음이 남아 있지 않습니다.`);
    }
    return { page, pageIndex, revision, regions };
  });
}

export function countChapterPendingSoundEffectRegions(
  chapter: ChapterSnapshot,
): number {
  return chapter.pages.reduce(
    (count, page) =>
      count +
      resolvePendingSoundEffectReviewRegions(
        page.soundEffectReview,
        page.blocks,
      ).length,
    0,
  );
}

/** Select pending candidates before the optional translated-text review. */
export function pendingSoundEffectTargets(
  chapter: ChapterSnapshot,
  pageIds: readonly string[],
) {
  const selected = new Set(pageIds);
  return chapter.pages.flatMap((page) => {
    if (!selected.has(page.id)) return [];
    const pending = resolvePendingSoundEffectReviewRegions(
      page.soundEffectReview,
      page.blocks,
    );
    return pending.length
      ? [
          {
            pageId: page.id,
            pageRevision: createSoundEffectReviewPageRevision(page),
          },
        ]
      : [];
  });
}

export function recoverySoundEffectTargets(
  chapter: ChapterSnapshot,
  pageIds: readonly string[],
  pending: readonly { pageId: string }[],
) {
  const selected = new Set(pageIds);
  const pages = new Map(chapter.pages.map((page) => [page.id, page]));
  return pending.map(({ pageId }) => {
    const page = pages.get(pageId);
    if (!page || !selected.has(pageId))
      throw new Error("이어 할 효과음 이미지가 작업 범위를 벗어났습니다.");
    return { pageId, pageRevision: createSoundEffectReviewPageRevision(page) };
  });
}
