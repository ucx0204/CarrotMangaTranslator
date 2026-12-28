import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import {
  BLOCK_FORMAT_FIELD_KEYS,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../../shared/blockFormat";
import { estimateFontSizePx } from "../../shared/blockGeometryValues";
import {
  matchesReviewedSoundFrame,
  sameSoundFrame,
} from "../ideogramReviewedSound";

// Materializing a review starts with automatic horizontal text. Keep authored
// sizes, decorations and transforms out of this path. Word wrapping is a
// reading preference and has no bearing on the original ink.
function originalFormat(page: MangaPage, b: Block) {
  const expected: Partial<Block> = {
    ...DEFAULT_BLOCK_FORMAT_DEFAULTS,
    renderDirection: "horizontal",
    fontSizePx: estimateFontSizePx(
      b.translatedText || b.sourceText,
      b.bbox,
      page,
    ),
    rotationDeg: 0,
    wordBreak: b.wordBreak,
  };
  return (
    b.type === "nonsolid" &&
    b.sourceDirection === expected.renderDirection &&
    !b.workflowOrigin &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.curveLayout &&
    BLOCK_FORMAT_FIELD_KEYS.every((k) => b[k] === expected[k])
  );
}
function uniqueSelection(
  page: MangaPage,
  b: Block,
  region: SoundEffectReviewRegion,
) {
  const { id } = region,
    detector = region.sourceDetectionIds?.[0];
  const r = page.soundEffectReview;
  return (
    !!r &&
    !!detector &&
    r.regions.every(
      (k) => k === region || !k.sourceDetectionIds?.includes(detector),
    ) &&
    r.producer === "hayai-regions-v1" &&
    page.blocks.filter((block) => block.id === b.id).length === 1 &&
    r.regions.filter((k) => k.id === id).length === 1 &&
    r.resolvedRegions.every((k) => k.regionId !== id || k.blockId === b.id)
  );
}

function reviewedRegion(page: MangaPage, selected: Block) {
  const review = page.soundEffectReview;
  if (
    !review ||
    review.contractVersion !== 3 ||
    review.manualRegions.length ||
    review.regionOverrides.length ||
    review.dismissedRegionIds?.length
  )
    return;
  const record = review.resolvedRegions.filter(
    (r) => r.blockId === selected.id,
  );
  if (record.length !== 1) return;
  const region = review.regions.find((r) => r.id === record[0].regionId);
  if (region?.sourceDetectionIds?.length !== 1) return;
  return region;
}

// Only the single Ideogram brush pass may also recognize the materialized
// form of a reviewed block. Preserve exact source equality for every other pass.
export function reviewScore(
  page: MangaPage,
  selected: Block,
  ideogram = false,
) {
  const region = reviewedRegion(page, selected);
  if (!region) return;
  if (ideogram && selected.renderBbox) {
    if (
      uniqueSelection(page, selected, region) &&
      matchesReviewedSoundFrame(page, selected, region.bbox) &&
      originalFormat(page, selected)
    )
      return region.detectorConfidence;
    return;
  }
  return sameSoundFrame(region.bbox, selected.bbox)
    ? region.detectorConfidence
    : undefined;
}
