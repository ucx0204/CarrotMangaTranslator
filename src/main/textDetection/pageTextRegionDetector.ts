import type {
  ComicPageDetectionResult,
  LetteringReview,
} from "../bubbleLayout/contracts";
import type { LayoutDetectionPass } from "../bubbleLayout/workflowLayoutDetections";
import {
  ensureKoharuLayoutAssets,
  type LayoutAssetProgress,
} from "../bubbleLayout/assets";
import { detectKoharuPageLayout } from "../bubbleLayout/detector";
import type { DirectMlDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";
import { decodeOriginalThroughRuntime } from "../simplePageRuntime";

export type PageTextRegionDetectionOptions = {
  dataRoot: string;
  imagePath: string;
  reviewLettering?: LetteringReview;
  layoutPass?: LayoutDetectionPass;
  signal?: AbortSignal;
  onAssetProgress?: LayoutAssetProgress;
  directMl?: DirectMlDeviceRequest;
};

/**
 * Stable application boundary for the page text-region detector.
 *
 * The detector implementation and its asset names stay behind this adapter so
 * OCR orchestration depends on capabilities, not another application's brand.
 */
export async function detectPageTextRegions(
  options: PageTextRegionDetectionOptions,
): Promise<ComicPageDetectionResult> {
  const assets = await ensureKoharuLayoutAssets({
    dataRoot: options.dataRoot,
    signal: options.signal,
    onAssetProgress: options.onAssetProgress,
  });
  return detectKoharuPageLayout({
    imagePath: options.imagePath,
    ...(options.layoutPass && { layoutPass: options.layoutPass }),
    reviewLettering: options.reviewLettering,
    modelPath: assets.modelPath,
    onAssetProgress: options.onAssetProgress,
    signal: options.signal,
    directMl: options.directMl,
    decodeFallback: (file) =>
      decodeOriginalThroughRuntime(file, options.signal),
  });
}
