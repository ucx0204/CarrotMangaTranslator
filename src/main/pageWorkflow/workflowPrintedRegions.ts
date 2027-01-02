import { pixelsToBbox } from "../../shared/bboxNormalization";
import type { MangaPage } from "../../shared/libraryTypes";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import type { HayaiRegionManifest } from "../textDetection/hayaiRegionManifest";
import type { prepareHayaiRegions } from "../textDetection/hayaiRegionPrepass";
import type { TranslationOptions } from "../appSettings";

// Explicitly rebuilding detection should recover the same missing words,
// without opting in to first-run drawing guides or reading overrides.
export function detectForWorkflow(
  detect: typeof prepareHayaiRegions,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
) {
  return plan.overwrite.includes("detect") && plan.stages.includes("ocr")
    ? detect(options, undefined, "dialogue")
    : detect(options);
}

export function reviewedEffects(
  manifest: HayaiRegionManifest,
  page: MangaPage,
) {
  return manifest.effectRegions.map((region) => ({
    id: region.regionId,
    bbox: normalizedRegion(region.bbox, page),
    detectorConfidence: region.detectorConfidence,
    sourceDetectionIds: region.sourceDetectionIds,
  }));
}

export function normalizedRegion(
  box: [number, number, number, number],
  page: MangaPage,
) {
  return pixelsToBbox(
    { x: box[0], y: box[1], w: box[2] - box[0], h: box[3] - box[1] },
    page.width,
    page.height,
  );
}
