import type {
  ClippedReading,
  LetteringReview,
} from "../bubbleLayout/contracts";
import { recoverBalloonReadings, type PrintEvidence } from "./balloonReadings";
import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TranslationOptions } from "../appSettings";
import { isJapaneseLanguageCode } from "../../shared/translationLanguages";
import {
  isRegionOcrPipeline,
  resolveOcrEngineDisplayName,
} from "../../shared/ocrEngines";
import { buildHayaiRegionManifest } from "./hayaiRegionGeometry";
import { completeDialogueColumns } from "./partialDialogueColumn";
import {
  omittedDialogueColumn,
  type DialogueColumn,
} from "./omittedDialogueColumn";
import { panelReadingOrder } from "./panelReadingOrder";
import type { HayaiRegion, HayaiRegionManifest } from "./hayaiRegionManifest";
import { detectPageTextRegions } from "./pageTextRegionDetector";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";
import { layoutDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";

type PreparedHayaiRegions = {
  manifest: HayaiRegionManifest;
  manifestPath: string;
  panelOrder?: number[];
  drawingHints?: HayaiRegion["bbox"][];
  rimReadings?: RimReading[];
  clippedReadings?: ClippedReading[];
  omittedColumn?: DialogueColumn;
  printEvidence?: ReadonlyMap<number, PrintEvidence>;
};

/** A tall detector box alone cannot establish the writing system in auto mode. */
export function isVerticalJapaneseRegion(
  options: TranslationOptions,
  region: HayaiRegion,
  hint: {
    ocrText: string;
    recognitionSegments?: { x1: number; y1: number; x2: number; y2: number }[];
  },
): boolean {
  const { sourceLanguage } = options;
  if (
    options.regionCropMode ||
    options.ocrInputKind === "known-block-crop" ||
    (sourceLanguage !== "auto" && !isJapaneseLanguageCode(sourceLanguage))
  )
    return false;
  const text = hint.ocrText.normalize("NFKC");
  if (
    /[\p{Script=Hangul}\p{Script=Latin}]/u.test(text) ||
    (sourceLanguage === "auto" &&
      !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) ||
    (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)
      ?.length ?? 0) < 2
  )
    return false;

  return verticalRegionGeometry(region, hint.recognitionSegments);
}

// Keep the semantic OCR candidate vote (including ties) in pixel space.
function verticalRegionGeometry(
  region: HayaiRegion,
  segments?: { x1: number; y1: number; x2: number; y2: number }[],
): boolean {
  if (segments && segments.length >= 2) {
    if (segments.some(({ x1, y1, x2, y2 }) => x2 <= x1 || y2 <= y1))
      return false;
    const votes = segments.filter(
      ({ x1, y1, x2, y2 }) => y2 - y1 > (x2 - x1) * 1.25,
    ).length;
    if (votes * 2 !== segments.length) return votes * 2 > segments.length;
  }
  const [x1, y1, x2, y2] = region.bbox;
  return x2 > x1 && y2 - y1 > (x2 - x1) * 1.25;
}

/** Region detection is a local GPU stage shared in turn with other model jobs. */
export function prepareHayaiRegions(
  options: TranslationOptions,
  detect: typeof detectPageTextRegions = detectPageTextRegions,
  reviewLettering: LetteringReview = false,
): Promise<PreparedHayaiRegions> {
  return runLocalInference(
    () => prepareHayaiRegionsNow(options, detect, reviewLettering),
    options.abortSignal,
  );
}

async function prepareHayaiRegionsNow(
  options: TranslationOptions,
  detect: typeof detectPageTextRegions,
  reviewLettering: LetteringReview,
): Promise<PreparedHayaiRegions> {
  if (!isRegionOcrPipeline(options.ocrPipeline)) {
    throw new Error("HayaiOCR 영역 전처리는 최신 OCR 경로에서만 실행됩니다.");
  }
  options.abortSignal?.throwIfAborted();
  const preparing = {
    phase: "ocr_preparing",
    progressText: `${resolveOcrEngineDisplayName(options.ocrPipeline)} 글자 인식 준비 중`,
    detail:
      options.ocrInputKind === "known-block-crop"
        ? "선택한 영역만 읽습니다."
        : "일반 글자와 효과음을 구분합니다.",
    progressMode: "indeterminate",
  } as const;
  options.onProgress?.(preparing);
  const prepared =
    options.ocrInputKind === "known-block-crop"
      ? { manifest: buildKnownBlockManifest(options) }
      : await detectHayaiManifest(options, detect, reviewLettering, (event) =>
          options.onProgress?.(
            event ? { ...event, phase: "ocr_downloading" } : preparing,
          ),
        );
  const { manifest } = prepared;
  options.abortSignal?.throwIfAborted();
  const manifestPath = join(options.outputDir, "hayai-regions.json");
  await mkdir(options.outputDir, { recursive: true });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    signal: options.abortSignal,
  });
  options.onProgress?.({
    phase: "ocr_running",
    progressText: `${resolveOcrEngineDisplayName(options.ocrPipeline)} 글자 인식 중`,
    detail: `일반 글자 ${manifest.dialogueRegions.length}개 · 검토할 효과음 ${manifest.effectRegions.length}개`,
    progressMode: "log-only",
  });
  return { ...prepared, manifestPath };
}

function canSuggest(options: TranslationOptions) {
  return (
    options.ocrPipeline === "hayai" &&
    !options.regionCropMode &&
    !options.soundEffectTranslationMode &&
    (options.sourceLanguage === "auto" ||
      isJapaneseLanguageCode(options.sourceLanguage))
  );
}

function letteringEvidence(
  detection: Awaited<ReturnType<typeof detectPageTextRegions>>,
) {
  return {
    ...(detection.letteringHints?.length && {
      drawingHints: detection.letteringHints,
    }),
    ...(detection.rimReadings?.length && {
      rimReadings: detection.rimReadings,
    }),
    ...(detection.clippedReadings?.length && {
      clippedReadings: detection.clippedReadings,
    }),
  };
}

async function detectHayaiManifest(
  options: TranslationOptions,
  detect: typeof detectPageTextRegions,
  requested: LetteringReview,
  onAssetProgress: Parameters<
    typeof detectPageTextRegions
  >[0]["onAssetProgress"],
): Promise<Omit<PreparedHayaiRegions, "manifestPath">> {
  const review = canSuggest(options) && requested;
  const reviewLettering = review === true;
  const detection = await detect({
    dataRoot: options.workingDir,
    imagePath: options.imagePath,
    ...(review ? { reviewLettering: review } : {}),
    signal: options.abortSignal,
    onAssetProgress,
    directMl: layoutDeviceRequest(options, {
      device: options.ocrDevice,
      gpuBackend: options.ocrGpuBackend,
      gpuCudaTag: options.ocrGpuCudaTag,
    }),
  });
  const base = buildHayaiRegionManifest(detection);
  const { manifest, printEvidence } = recoverBalloonReadings(
    reviewLettering ? completeDialogueColumns(detection, base) : base,
    review ? detection : undefined,
  );
  const omittedColumn = reviewLettering
    ? await omittedDialogueColumn(detection, manifest, options.imagePath)
    : undefined;
  const result = {
    manifest,
    ...(printEvidence && { printEvidence }),
    ...(reviewLettering && letteringEvidence(detection)),
    ...(omittedColumn && { omittedColumn }),
  };
  if (!isJapaneseLanguageCode(options.sourceLanguage) || options.regionCropMode)
    return result;
  // Keep the OCR file and its batch schedule identical. Only a later, new
  // whole-page translation may use the proposed permutation of existing IDs.
  const panelOrder = panelReadingOrder(manifest, detection.detections);
  return panelOrder ? { ...result, panelOrder } : result;
}

/** The app already selected this crop. Page detection must not veto it. */
function buildKnownBlockManifest(
  options: TranslationOptions,
): HayaiRegionManifest {
  const { imageWidth: width, imageHeight: height } = options;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  )
    throw new RangeError(
      "Known-block OCR requires exact positive image dimensions.",
    );
  const manifest = buildHayaiRegionManifest({
    imageWidth: width,
    imageHeight: height,
    detections: [],
  });
  manifest.dialogueRegions.push({
    id: 1,
    regionId: "known-block-1",
    kind: "dialogue",
    bbox: [0, 0, width, height],
    // No detector ran. Zero is an unused manifest placeholder, not confidence.
    detectorConfidence: 0,
    sourceDetectionIds: [],
  });
  return manifest;
}
