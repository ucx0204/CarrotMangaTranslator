import type { MangaPage } from "../../shared/libraryTypes";
import { resolveEffectiveSoundEffectReviewRegions } from "../../shared/soundEffectReview";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  matchesReviewedSoundFrame,
  sameSoundFrame,
} from "../ideogramReviewedSound";

function approvedRegion(page: MangaPage, block: TranslationBlock) {
  const review = page.soundEffectReview;
  if (!review) return;
  const resolved = review.resolvedRegions.filter((r) => r.blockId === block.id);
  if (resolved.length !== 1) return;
  const id = resolved[0].regionId;
  if (
    review.dismissedRegionIds?.includes(id) ||
    review.resolvedRegions.some(
      (r) => r.regionId === id && r.blockId !== block.id,
    )
  )
    return;
  const matches = resolveEffectiveSoundEffectReviewRegions(review).filter(
    (r) => r.id === id,
  );
  if (matches.length === 1) return matches[0].bbox;
}
export function usesReviewedSoundFrame(
  page: MangaPage,
  block: TranslationBlock,
) {
  const approved = approvedRegion(page, block);
  return !!approved && matchesReviewedSoundFrame(page, block, approved);
}

// The text confirmation dialog copies both normalized rectangles verbatim.
// Its fallback font can carry a manual size even on an untouched selection.
export function unchangedSoundSelection(
  page: MangaPage,
  block: TranslationBlock,
) {
  const box = approvedRegion(page, block);
  return (
    !!box &&
    block.bboxSpace === "normalized_1000" &&
    block.renderBboxSpace !== "pixels" &&
    sameSoundFrame(block.bbox, box) &&
    (!block.renderBbox || sameSoundFrame(block.renderBbox, box))
  );
}
// Reviewed titles can retain the original normalized region without a
// separate render frame. In that path there is no pixel round trip.
export function movedTitleSource(page: MangaPage, block: TranslationBlock) {
  if (block.renderBbox || !page.soundEffectReview) return false;
  const approved = approvedRegion(page, block);
  return (
    !approved ||
    block.bboxSpace !== "normalized_1000" ||
    !sameSoundFrame(block.bbox, approved)
  );
}

export function reviewedVerticalSource(
  specimen: TranslationBlock,
  work?: { page: MangaPage; block: TranslationBlock },
) {
  if (!work?.page.soundEffectReview) return false;
  const block = work.block;
  return (
    specimen !== block &&
    !block.renderBbox &&
    block.sourceDirection === "vertical" &&
    block.renderDirection === "horizontal" &&
    block.autoFitText === true &&
    block.fontSizeIntent !== "manual" &&
    !block.fontFamily &&
    block.bbox.h * work.page.height >= 4 * block.bbox.w * work.page.width &&
    !movedTitleSource(work.page, block)
  );
}
