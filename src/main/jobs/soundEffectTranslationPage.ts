import { join } from "node:path";
import { getRunPaths } from "../library";
import type { startAnalysisEndpointSession } from "../pipeline/endpointSession";
import { throwIfAborted } from "../pipeline/failure";
import {
  buildRequestPageOptions,
  requestPageTranslation,
} from "../pipeline/pageResultBuilder";
import type { prepareAnalysisRun } from "../pipeline/prepareAnalysisRun";
import type { OcrBboxResult } from "../pipeline/types";
import type { TranslationJobContext } from "./translationJobTypes";
import { buildSoundEffectTranslationImages } from "./soundEffectTranslationImages";
import {
  validateSoundEffectTranslationResponse,
  type ValidatedSoundEffectTranslation,
} from "./soundEffectTranslationResult";
import type { StoredSoundEffectTarget } from "./soundEffectTranslationTargets";

export type SoundEffectTranslationPageDependencies = {
  buildImages: typeof buildSoundEffectTranslationImages;
  requestTranslation: typeof requestPageTranslation;
};

const productionDependencies: SoundEffectTranslationPageDependencies = {
  buildImages: buildSoundEffectTranslationImages,
  requestTranslation: requestPageTranslation,
};

export async function translateStoredSoundEffectRegions(
  {
    abortController,
    context,
    endpoint,
    pageIndex,
    run,
    runPaths,
    target,
    workContext,
  }: {
    abortController: AbortController;
    context: TranslationJobContext;
    endpoint: Awaited<ReturnType<typeof startAnalysisEndpointSession>>;
    pageIndex: number;
    run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
    runPaths: Awaited<ReturnType<typeof getRunPaths>>;
    target: StoredSoundEffectTarget;
    workContext: Parameters<typeof buildRequestPageOptions>[0]["workContext"];
  },
  dependencies: SoundEffectTranslationPageDependencies = productionDependencies,
): Promise<{
  items: ValidatedSoundEffectTranslation[];
  warnings: string[];
}> {
  const items: ValidatedSoundEffectTranslation[] = [];
  const warnings: string[] = [];
  for (const region of target.regions) {
    const translated = await translateOneStoredSoundEffectRegion({
      abortController,
      context,
      endpoint,
      pageIndex,
      region,
      run,
      runPaths,
      target,
      workContext,
      dependencies,
    });
    items.push(...translated.items);
    warnings.push(...translated.warnings);
  }
  return { items, warnings };
}

async function translateOneStoredSoundEffectRegion(
  input: Omit<RequestOneRegionInput, "attempt">,
): Promise<{
  items: ValidatedSoundEffectTranslation[];
  warnings: string[];
}> {
  const first = await requestAndValidateOneRegion({ ...input, attempt: 1 });
  if (first.retryRegionIds.length === 0) {
    return { items: first.valid, warnings: first.warnings };
  }
  const retry = await requestAndValidateOneRegion({
    ...input,
    attempt: 2,
    retryFeedback: first.warnings.join(" "),
  });
  // Retry feedback is addressed to the model. A successful retry may still
  // include a genuine warning, such as a difference from the original OCR.
  if (!retry.retryRegionIds.length)
    return { items: retry.valid, warnings: retry.warnings };
  return {
    items: retry.valid,
    warnings: [
      `${input.target.page.name} / ${input.region.id}: 번역을 확인할 수 없어 보류했습니다. 효과음 영역을 확인하고 다시 시도해 주세요.`,
    ],
  };
}

type RequestOneRegionInput = {
  abortController: AbortController;
  context: TranslationJobContext;
  endpoint: Awaited<ReturnType<typeof startAnalysisEndpointSession>>;
  pageIndex: number;
  region: StoredSoundEffectTarget["regions"][number];
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
  runPaths: Awaited<ReturnType<typeof getRunPaths>>;
  target: StoredSoundEffectTarget;
  workContext: Parameters<typeof buildRequestPageOptions>[0]["workContext"];
  attempt: number;
  retryFeedback?: string;
  dependencies: SoundEffectTranslationPageDependencies;
};

async function requestAndValidateOneRegion({
  abortController,
  context,
  endpoint,
  pageIndex,
  region,
  run,
  runPaths,
  target,
  workContext,
  attempt,
  retryFeedback,
  dependencies,
}: RequestOneRegionInput) {
  throwIfAborted(abortController.signal);
  const pageOptions = buildRequestPageOptions({
    attempt,
    baseOptions: run.baseOptions,
    context: run.progressContext,
    maxAttempts: 2,
    ocrHintsByPageId: new Map<string, OcrBboxResult>(),
    page: target.page,
    pageIndex: target.pageIndex,
    progressPageIndex: pageIndex,
    signal: abortController.signal,
    skipOcrPrepass: true,
    workContext,
  });
  pageOptions.outputDir = join(
    runPaths.runDir,
    "pages",
    target.page.id,
    `sfx-${safePathSegment(region.id)}-attempt-${attempt}`,
  );
  const images = await dependencies.buildImages(
    target.page,
    region,
    pageOptions.outputDir,
    context.decodeImage,
    abortController.signal,
    pageOptions,
  );
  Object.assign(pageOptions, {
    imagePath: images.crop.path,
    imageWidth: images.crop.width,
    imageHeight: images.crop.height,
    regionCropMode: true,
    regionContextImagePath: images.context.path,
    regionContextImageWidth: images.context.width,
    regionContextImageHeight: images.context.height,
    includeEnhancedVariant: false,
    soundEffectTranslationMode: true,
    soundEffectTranslationRegions: [
      {
        regionId: region.id,
        bbox: region.bbox,
        recognizedText: region.recognizedText,
        detectorConfidence: region.detectorConfidence,
      },
    ],
    soundEffectTargetMarker: "cyan-fill-magenta-outline-v1",
    ...(retryFeedback ? { soundEffectRetryFeedback: retryFeedback } : {}),
  });
  const result = await dependencies.requestTranslation({
    pageOptions,
    runtime: run.runtime,
    server: endpoint.server,
  });
  throwIfAborted(abortController.signal);
  return validateOneRegionOutput(
    result.outputText,
    run.runtime.parseJsonLenient,
    region,
    pageOptions.targetLanguage ?? "ko",
    pageOptions.sourceLanguage,
  );
}

function safePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/gu, "_").slice(0, 80) || "region";
}

function validateOneRegionOutput(
  outputText: string,
  parse: (text: string) => unknown,
  region: StoredSoundEffectTarget["regions"][number],
  targetLanguage: string,
  sourceLanguage?: string,
) {
  let payload: unknown;
  try {
    payload = parse(outputText);
  } catch (_error) {
    // A malformed model response consumes the existing bounded visual retry.
    // Transport, artifact-write and cancellation errors never enter this catch.
    return {
      valid: [],
      retryRegionIds: [region.id],
      warnings: [
        `${region.id}: 효과음 응답의 JSON 형식을 읽지 못했습니다. items 배열에 regionId, verdict, confirmedSource, translation, confidence를 포함해 다시 응답해 주세요.`,
      ],
    };
  }
  return validateSoundEffectTranslationResponse(
    payload,
    [region],
    targetLanguage,
    sourceLanguage,
  );
}
