import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { emptySoundEffectReview } from "../../shared/soundEffectReview";
import { applyReviewedRegions } from "../codexImageEditing";
import { buildReviewedSoundEffectBlock } from "./soundEffectTranslationResult";

/** The review belongs to this temporary crop only. The chapter keeps its own SFX review. */
export function withRegionSoundFrames(page: MangaPage): MangaPage {
  const review = emptySoundEffectReview();
  const now = new Date().toISOString();
  for (const { id, bbox } of page.blocks) {
    review.manualRegions.push({
      id,
      bbox,
      detectorConfidence: 1,
      createdAt: now,
    });
    review.resolvedRegions.push({ regionId: id, blockId: id, resolvedAt: now });
  }
  return { ...page, soundEffectReview: review };
}

export function reviewedRegionSoundPage(
  page: MangaPage,
  reading: CodexPageReading,
) {
  const reviewed = applyReviewedRegions(page, reading);
  const blocks = reviewed.blocks.map((block, index) => {
    const { id, bbox, sourceText, translatedText, confidence } = block;
    const sound = buildReviewedSoundEffectBlock(
      page,
      { id, bbox, detectorConfidence: 1 },
      {
        regionId: id,
        verdict: "sound",
        confirmedSource: sourceText,
        translation: translatedText,
        confidence,
      },
      page.id,
      index,
    );
    // Keep the approved frame and IDs exact, including split and grouped regions.
    return {
      ...sound,
      id,
      bbox,
      sourceText,
      translatedText,
      sourceDirection: block.sourceDirection,
      imageGenerationBlocked: block.imageGenerationBlocked,
    };
  });
  return withRegionSoundFrames({ ...reviewed, blocks });
}
