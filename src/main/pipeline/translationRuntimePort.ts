import { assertUniformOcrBatchProfile } from "./ocrBatchProfile";
import { prepareExternalImageFile } from "../imageRedactionContext";
import type { TranslationOptions } from "../appSettings";
import { isRegionOcrPipeline } from "../../shared/ocrEngines";
import { tMain } from "./localization";
import type {
  ModelEndpointHandle,
  OcrBboxResult,
  OverlayItem,
  RuntimeModules,
  TranslationResult,
} from "./types";
import { startModelEndpointSession } from "./runtimeModules";
import type { OcrGroupingEvidencePort } from "./ocrGroupingEvidencePort";
import { logPipelineWarning } from "./pipelineLogger";
import { startHayaiRecognitionSession } from "./hayaiRecognitionSession";
import {
  collectHunyuanHints,
  startHunyuanRecognitionSession,
} from "./hunyuanRecognitionSession";

type TranslationEndpointSession = {
  readonly handle: ModelEndpointHandle;
  dispose: () => Promise<void>;
};

export type TranslationRuntimePort = {
  startPreparedHayaiSession?: (options: TranslationOptions) => Promise<{
    collect: (options: TranslationOptions) => Promise<OcrBboxResult>;
    dispose: () => Promise<void>;
  }>;
  collectPreparedHayaiHints?: (
    options: TranslationOptions,
  ) => Promise<OcrBboxResult>;
  isModelCached: (options: TranslationOptions) => boolean;
  startEndpointSession: (
    options: TranslationOptions,
  ) => Promise<TranslationEndpointSession>;
  collectOcrHints: (options: TranslationOptions) => Promise<OcrBboxResult>;
  collectOcrHintsBatch: (
    options: TranslationOptions[],
  ) => Promise<OcrBboxResult[]>;
  annotateOcrGroupingEvidenceBatch: (
    options: TranslationOptions[],
    results: OcrBboxResult[],
  ) => Promise<OcrBboxResult[]>;
  requestTranslation: (
    endpoint: ModelEndpointHandle,
    options: TranslationOptions,
  ) => Promise<TranslationResult>;
  saveArtifacts: (
    options: TranslationOptions,
    result: TranslationResult,
  ) => Promise<void>;
  parseJsonLenient: (rawText: string) => unknown;
  parseRegionSingleItem: (rawText: string) => unknown;
  normalizeItems: (parsed: unknown) => OverlayItem[];
  normalizeRegionSingleItem: (parsed: unknown) => OverlayItem[];
};

export type GpuMemoryCoordinator = {
  releaseIdleResources: (reason: string) => Promise<boolean>;
};

export type HayaiOcrRegionPrepassPort = {
  prepare: (options: TranslationOptions) => Promise<{
    manifestPath: string;
    finalize: (result: OcrBboxResult) => Promise<OcrBboxResult>;
  }>;
  releaseDetectorResources: (reason: string) => Promise<boolean>;
};

async function releaseGpuBeforeOcr(
  gpuMemory: GpuMemoryCoordinator,
  optionsList: TranslationOptions[],
): Promise<void> {
  const gpuOptions = optionsList.find(
    (options) => options.ocrDevice === "gpu" && !options.skipOcrBboxHints,
  );
  if (!gpuOptions) {
    return;
  }
  const disposed = await gpuMemory.releaseIdleResources("ocr-gpu-start");
  if (disposed) {
    gpuOptions.onProgress?.({
      phase: "ocr_running",
      progressText: tMain("ocr.gpuCacheReleased"),
      detail: tMain("ocr.gpuCacheReleasedDetail"),
      progressMode: "log-only",
    });
  }
}

async function releaseInpaintingBeforeGemma(
  gpuMemory: GpuMemoryCoordinator,
  options: TranslationOptions,
): Promise<void> {
  if (options.modelProvider !== "gemma") {
    return;
  }
  const disposed = await gpuMemory.releaseIdleResources("gemma-start");
  if (disposed) {
    options.onProgress?.({
      phase: "booting",
      progressText: "Gemma 번역 준비 중",
      progressMode: "log-only",
    });
  }
}

export function createTranslationRuntimePort({
  gpuMemory,
  groupingEvidence,
  hayaiRegionPrepass,
  runtime,
}: {
  gpuMemory: GpuMemoryCoordinator;
  groupingEvidence: OcrGroupingEvidencePort;
  hayaiRegionPrepass: HayaiOcrRegionPrepassPort;
  runtime: RuntimeModules;
}): TranslationRuntimePort {
  return {
    startPreparedHayaiSession: (options) =>
      prepareHayaiSession(options, gpuMemory, hayaiRegionPrepass, runtime),
    isModelCached: (options) => runtime.simplePage.isModelCached(options),
    startEndpointSession: async (options) => {
      await runtime.simplePage.waitForOcrIdle?.();
      const detectorDisposed =
        await hayaiRegionPrepass.releaseDetectorResources(
          "translation-model-start",
        );
      if (detectorDisposed) {
        emitDetectorReleasedBeforeTranslation(options);
      }
      await groupingEvidence.releaseIdleResources("translation-model-start");
      await releaseInpaintingBeforeGemma(gpuMemory, options);
      return startModelEndpointSession(runtime, options, logPipelineWarning);
    },
    collectPreparedHayaiHints: async (options) => {
      if (
        !isRegionOcrPipeline(options.ocrPipeline) ||
        !options.ocrBboxRegionsPath
      )
        throw new Error("HayaiOCR 고정 영역 입력이 필요합니다.");
      await releaseGpuBeforeOcr(gpuMemory, [options]);
      await hayaiRegionPrepass.releaseDetectorResources("prepared-hayai-ocr");
      return options.ocrPipeline === "hunyuan"
        ? collectHunyuanHints(options)
        : runtime.simplePage.collectOcrBboxHints(options);
    },
    collectOcrHints: (options) =>
      collectOcrHints({
        gpuMemory,
        groupingEvidence,
        hayaiRegionPrepass,
        runtime,
        options,
      }),
    collectOcrHintsBatch: (optionsList) =>
      collectOcrHintsBatch({
        gpuMemory,
        groupingEvidence,
        hayaiRegionPrepass,
        runtime,
        optionsList,
      }),
    annotateOcrGroupingEvidenceBatch: (optionsList, results) =>
      groupingEvidence.annotateBatch(optionsList, results),
    requestTranslation: (endpoint, options) =>
      runtime.simplePage.requestTranslation(endpoint, {
        ...options,
        prepareExternalImage:
          options.modelProvider === "gemma"
            ? undefined
            : prepareExternalImageFile,
      }),
    saveArtifacts: (options, result) =>
      runtime.simplePage.saveArtifacts(options, result),
    parseJsonLenient: (rawText) =>
      runtime.overlayTools.parseJsonLenient(rawText),
    parseRegionSingleItem: (rawText) =>
      runtime.overlayTools.parseRegionSingleItem(rawText),
    normalizeItems: (parsed) => runtime.overlayTools.normalizeItems(parsed),
    normalizeRegionSingleItem: (parsed) =>
      runtime.overlayTools.normalizeRegionSingleItem(parsed),
  };
}

async function prepareHayaiSession(
  options: TranslationOptions,
  gpuMemory: GpuMemoryCoordinator,
  prepass: HayaiOcrRegionPrepassPort,
  runtime: RuntimeModules,
) {
  if (!isRegionOcrPipeline(options.ocrPipeline) || !options.ocrBboxRegionsPath)
    throw new Error("HayaiOCR 고정 영역 입력이 필요합니다.");
  await releaseGpuBeforeOcr(gpuMemory, [options]);
  await prepass.releaseDetectorResources("prepared-hayai-session");
  if (options.ocrPipeline === "hunyuan")
    return startHunyuanRecognitionSession(options);
  return startHayaiRecognitionSession(options, (page) =>
    runtime.simplePage.collectOcrBboxHints(page),
  );
}

async function collectOcrHints({
  gpuMemory,
  groupingEvidence,
  hayaiRegionPrepass,
  runtime,
  options,
}: {
  gpuMemory: GpuMemoryCoordinator;
  groupingEvidence: OcrGroupingEvidencePort;
  hayaiRegionPrepass: HayaiOcrRegionPrepassPort;
  runtime: RuntimeModules;
  options: TranslationOptions;
}): Promise<OcrBboxResult> {
  await releaseGpuBeforeOcr(gpuMemory, [options]);
  if (isRegionOcrPipeline(options.ocrPipeline)) {
    const [prepared] = await prepareHayaiRegionStage(hayaiRegionPrepass, [
      options,
    ]);
    const collect =
      options.ocrPipeline === "hunyuan"
        ? collectHunyuanHints
        : runtime.simplePage.collectOcrBboxHints;
    const result = await collect({
      ...options,
      ocrBboxRegionsPath: prepared.manifestPath,
    });
    emitHayaiOcrProcessStopped(options);
    return prepared.finalize(result);
  }
  const result = await runtime.simplePage.collectOcrBboxHints(options);
  return groupingEvidence.annotate(options, result);
}

async function collectOcrHintsBatch({
  gpuMemory,
  groupingEvidence,
  hayaiRegionPrepass,
  runtime,
  optionsList,
}: {
  gpuMemory: GpuMemoryCoordinator;
  groupingEvidence: OcrGroupingEvidencePort;
  hayaiRegionPrepass: HayaiOcrRegionPrepassPort;
  runtime: RuntimeModules;
  optionsList: TranslationOptions[];
}): Promise<OcrBboxResult[]> {
  assertUniformOcrBatchProfile(optionsList);
  await releaseGpuBeforeOcr(gpuMemory, optionsList);
  if (!isRegionOcrPipeline(optionsList[0]?.ocrPipeline)) {
    const results = runtime.simplePage.collectOcrBboxHintsBatch
      ? await runtime.simplePage.collectOcrBboxHintsBatch(optionsList)
      : await collectSequentialOcr(runtime, optionsList);
    return groupingEvidence.annotateBatch(optionsList, results);
  }
  const prepared = await prepareHayaiRegionStage(
    hayaiRegionPrepass,
    optionsList,
  );
  const runtimeOptions = optionsList.map((options, index) => ({
    ...options,
    ocrBboxRegionsPath: prepared[index].manifestPath,
  }));
  if (runtimeOptions[0]?.ocrPipeline === "hunyuan") {
    const session = startHunyuanRecognitionSession(runtimeOptions[0]);
    const results: OcrBboxResult[] = [];
    try {
      for (const [index, options] of runtimeOptions.entries())
        results.push(
          await prepared[index].finalize(await session.collect(options)),
        );
      return results;
    } finally {
      await session.dispose();
    }
  }
  const results = runtime.simplePage.collectOcrBboxHintsBatch
    ? await runtime.simplePage.collectOcrBboxHintsBatch(runtimeOptions)
    : await collectSequentialOcr(runtime, runtimeOptions);
  const progressOptions = optionsList[0];
  if (progressOptions) {
    emitHayaiOcrProcessStopped(progressOptions);
  }
  return Promise.all(
    results.map((result, index) => prepared[index].finalize(result)),
  );
}

type PreparedHayaiRegions = Awaited<
  ReturnType<HayaiOcrRegionPrepassPort["prepare"]>
>;

async function prepareHayaiRegionStage(
  prepass: HayaiOcrRegionPrepassPort,
  optionsList: TranslationOptions[],
): Promise<PreparedHayaiRegions[]> {
  const prepared: PreparedHayaiRegions[] = [];
  let preparationFailed = false;
  let preparationError: unknown;
  try {
    for (const options of optionsList) {
      prepared.push(await prepass.prepare(options));
    }
  } catch (error) {
    preparationFailed = true;
    preparationError = error;
  }

  let detectorDisposed: boolean;
  try {
    detectorDisposed = await prepass.releaseDetectorResources(
      preparationFailed
        ? "hayai-region-prepass-failed"
        : "hayai-region-prepass-complete",
    );
  } catch (disposalError) {
    if (preparationFailed) {
      throw new AggregateError(
        [preparationError, disposalError],
        "Text Detector failed and its runtime could not be released.",
        { cause: disposalError },
      );
    }
    throw disposalError;
  }

  const progressOptions = optionsList[0];
  if (detectorDisposed && progressOptions && !preparationFailed) {
    emitDetectorReleasedBeforeHayai(progressOptions);
  }
  if (preparationFailed) {
    throw preparationError;
  }
  return prepared;
}

function emitDetectorReleasedBeforeHayai(options: TranslationOptions): void {
  options.onProgress?.({
    phase: "ocr_preparing",
    progressText: tMain("ocr.detectorReleased"),
    detail: tMain("ocr.detectorReleasedDetail"),
    progressMode: "log-only",
  });
}

function emitDetectorReleasedBeforeTranslation(
  options: TranslationOptions,
): void {
  options.onProgress?.({
    phase: "booting",
    progressText: tMain("ocr.detectorReleasedBeforeTranslation"),
    detail: tMain("ocr.detectorReleasedBeforeTranslationDetail"),
    progressMode: "log-only",
  });
}

function emitHayaiOcrProcessStopped(options: TranslationOptions): void {
  options.onProgress?.({
    phase: "ocr_running",
    progressText:
      options.ocrPipeline === "hunyuan"
        ? tMain("ocr.hunyuanPrepassDone")
        : tMain("ocr.hayaiProcessStopped"),
    detail:
      options.ocrPipeline === "hunyuan"
        ? undefined
        : tMain("ocr.hayaiProcessStoppedDetail"),
    progressMode: "log-only",
  });
}

async function collectSequentialOcr(
  runtime: RuntimeModules,
  optionsList: TranslationOptions[],
): Promise<OcrBboxResult[]> {
  const results: OcrBboxResult[] = [];
  for (const options of optionsList) {
    results.push(await runtime.simplePage.collectOcrBboxHints(options));
  }
  return results;
}
