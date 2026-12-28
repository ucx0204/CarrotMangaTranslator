import type { PrepareSoundEffectTranslationRequest } from "../../../shared/analysisTypes";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import {
  createSoundEffectReviewPageRevision,
  sameSoundEffectReviewSource,
} from "../../../shared/pageRevision";
import { resolvePendingSoundEffectReviewRegions } from "../../../shared/soundEffectReview";
import type { BBox } from "../../../shared/textTypes";
import type { SoundEffectDraftPage } from "./soundEffectTranslationDraftModel";

export function createSoundEffectDraftPages(
  chapter: ChapterSnapshot,
): SoundEffectDraftPage[] {
  const guides = new Map(
    chapter.drawingGuides?.map((entry) => [entry.pageId, entry]),
  );
  return chapter.pages.map((page, index) => {
    const source = guides.get(page.id);
    const pending = resolvePendingSoundEffectReviewRegions(
      page.soundEffectReview,
      page.blocks,
    );
    const manualIds = new Set(
      page.soundEffectReview?.manualRegions.map((region) => region.id) ?? [],
    );
    return {
      page,
      index,
      ...(source && source.runId === page.pageWorkflow?.runId
        ? { guides: source.boxes }
        : {}),
      regions: pending.map((region) => ({
        ...region,
        bbox: { ...region.bbox },
        originalBbox: { ...region.bbox },
        manual: manualIds.has(region.id),
        newlyAdded: false,
        included: true,
        deleted: false,
      })),
    };
  });
}

/** Refresh translated dialogue in an open review without resetting the user's
 * inclusions, manual drawings or edits. A changed set of candidates cannot
 * inherit approval. The eventual save still uses the full displayed revision. */
export function refreshSoundEffectDraftPages(
  drafts: SoundEffectDraftPage[],
  pages: ChapterSnapshot["pages"],
): SoundEffectDraftPage[] {
  const latest = new Map(pages.map((page) => [page.id, page]));
  let changed = false;
  const refreshed = drafts.map((draft) => {
    const page = latest.get(draft.page.id);
    if (
      !page ||
      page === draft.page ||
      !sameSoundEffectReviewSource(draft.page, page)
    )
      return draft;
    if (
      createSoundEffectReviewPageRevision(draft.page) ===
      createSoundEffectReviewPageRevision(page)
    )
      return draft;
    const original = draft.regions.filter((region) => !region.newlyAdded);
    const pending = resolvePendingSoundEffectReviewRegions(
      page.soundEffectReview,
      page.blocks,
    );
    if (
      original.length !== pending.length ||
      pending.some((region, index) => region.id !== original[index].id)
    )
      return draft;
    changed = true;
    return { ...draft, page };
  });
  return changed ? refreshed : drafts;
}

export function buildPrepareRequest(
  chapterId: string,
  draftPages: SoundEffectDraftPage[],
): PrepareSoundEffectTranslationRequest {
  return {
    chapterId,
    pages: draftPages.flatMap(buildPreparePage),
  };
}

function buildPreparePage(
  item: SoundEffectDraftPage,
): PrepareSoundEffectTranslationRequest["pages"] {
  const persisted = item.regions.filter((region) => !region.newlyAdded);
  const additions = item.regions.filter(
    (region) => region.newlyAdded && !region.deleted,
  );
  if (persisted.length === 0 && additions.length === 0) return [];
  return [
    {
      pageId: item.page.id,
      pageRevision: createSoundEffectReviewPageRevision(item.page),
      includedRegionIds: [
        ...persisted
          .filter((region) => !region.deleted && region.included)
          .map((region) => region.id),
        ...additions
          .filter((region) => region.included)
          .map((region) => region.id),
      ],
      excludedRegionIds: item.regions
        .filter((region) => !region.deleted && !region.included)
        .map((region) => region.id),
      editedRegions: persisted.flatMap((region) =>
        isEditedRegion(region)
          ? [{ regionId: region.id, bbox: region.bbox }]
          : [],
      ),
      addedRegions: additions.map((region) => ({
        regionId: region.id,
        bbox: region.bbox,
      })),
      dismissedRegionIds: persisted
        .filter((region) => region.deleted)
        .map((region) => region.id),
    },
  ];
}

function isEditedRegion(
  region: SoundEffectDraftPage["regions"][number],
): boolean {
  return Boolean(
    !region.deleted &&
    region.originalBbox &&
    !sameBbox(region.originalBbox, region.bbox),
  );
}

function sameBbox(left: BBox, right: BBox): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.w === right.w &&
    left.h === right.h
  );
}
