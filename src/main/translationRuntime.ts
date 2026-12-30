import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { disposeCachedInpaintingEngines } from "./inpainting/inpaintingEnginePool";
import {
  createTranslationRuntimePort,
  type GpuMemoryCoordinator,
  type HayaiOcrRegionPrepassPort,
  type TranslationRuntimePort,
} from "./pipeline/translationRuntimePort";
import { loadRuntimeModules } from "./pipeline/runtimeModules";
import type { TranslationOptions } from "./appSettings";
import { runLocalInference } from "./runtimeSupport/localInferenceSection";
import type { OcrBboxResult, RuntimeModules } from "./pipeline/types";
import { getAppPaths } from "./appPaths";
import { createAnimeTextEvidencePort } from "./textDetection/animeTextEvidence";
import type { OcrGroupingEvidencePort } from "./pipeline/ocrGroupingEvidencePort";
import { prepareHayaiRegions } from "./textDetection/hayaiRegionPrepass";
import type { HayaiRegionManifest } from "./textDetection/hayaiRegionManifest";
import type { SoundEffectReviewRegion } from "../shared/soundEffectReview";
import { disposeCachedKoharuLayoutSessions } from "./bubbleLayout/session";
import { releaseIdleLayoutResults } from "./bubbleLayout/detector";

const gpuMemoryCoordinator: GpuMemoryCoordinator = {
  releaseIdleResources: disposeCachedInpaintingEngines,
};

const hayaiRegionPrepass: HayaiOcrRegionPrepassPort = {
  prepare: async (options) => {
    const prepared = await prepareHayaiRegions(options);
    return {
      manifestPath: prepared.manifestPath,
      finalize: async (result) => {
        const recognized = await attachEffectReviewRegions(
          result,
          prepared.manifest,
          options.outputDir,
        );
        return prepared.panelOrder
          ? { ...recognized, panelOrder: prepared.panelOrder }
          : recognized;
      },
    };
  },
  releaseDetectorResources: async (_reason) =>
    disposeCachedKoharuLayoutSessions(),
};

type TranslationRuntimeResources = {
  runtime: RuntimeModules;
  groupingEvidence: OcrGroupingEvidencePort;
};

let runtimeResources: TranslationRuntimeResources | null = null;

function getTranslationRuntimeResources(): TranslationRuntimeResources {
  if (runtimeResources) {
    return runtimeResources;
  }
  const runtime = loadRuntimeModules();
  const groupingEvidence = createAnimeTextEvidencePort({
    dataRoot: getAppPaths().dataRoot,
    hasPotentialRelation:
      runtime.animeTextRelations.hasPotentialAnimeTextRelation,
    qualifyRelationRegionIds:
      runtime.animeTextRelations.qualifyAnimeTextRelationRegionIds,
  });
  runtimeResources = { runtime, groupingEvidence };
  return runtimeResources;
}

/**
 * OCR, detection and the endpoint start (which frees idle local detectors)
 * run on the local GPU. Jobs that share the model runtime take these stages
 * in turn; the remote translation request itself stays outside the section.
 */
function withLocalInferenceStages(
  port: TranslationRuntimePort,
): TranslationRuntimePort {
  const startSession = port.startPreparedHayaiSession;
  const collectPrepared = port.collectPreparedHayaiHints;
  return {
    ...port,
    startPreparedHayaiSession: startSession
      ? (options) =>
          runLocalInference(async () => {
            const session = await startSession(options);
            return {
              collect: (page: TranslationOptions) =>
                runLocalInference(
                  () => session.collect(page),
                  page.abortSignal,
                ),
              dispose: session.dispose,
            };
          }, options.abortSignal)
      : undefined,
    collectPreparedHayaiHints: collectPrepared
      ? (options) =>
          runLocalInference(() => collectPrepared(options), options.abortSignal)
      : undefined,
    startEndpointSession: (options) =>
      runLocalInference(
        () => port.startEndpointSession(options),
        options.abortSignal,
      ),
    collectOcrHints: (options) =>
      runLocalInference(
        () => port.collectOcrHints(options),
        options.abortSignal,
      ),
    collectOcrHintsBatch: (optionsList) =>
      runLocalInference(
        () => port.collectOcrHintsBatch(optionsList),
        optionsList[0]?.abortSignal,
      ),
    annotateOcrGroupingEvidenceBatch: (optionsList, results) =>
      runLocalInference(
        () => port.annotateOcrGroupingEvidenceBatch(optionsList, results),
        optionsList[0]?.abortSignal,
      ),
  };
}

export function loadTranslationRuntimePort(): TranslationRuntimePort {
  const { groupingEvidence, runtime } = getTranslationRuntimeResources();
  return withLocalInferenceStages(
    createTranslationRuntimePort({
      gpuMemory: gpuMemoryCoordinator,
      groupingEvidence,
      hayaiRegionPrepass,
      runtime,
    }),
  );
}

export async function disposeTranslationRuntimeResources(
  reason: string,
): Promise<boolean> {
  if (reason === "main-window-closed") releaseIdleLayoutResults();
  const settled = await Promise.allSettled([
    runtimeResources?.groupingEvidence.releaseIdleResources(reason) ??
      Promise.resolve(false),
    disposeCachedKoharuLayoutSessions(),
  ]);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length)
    throw new AggregateError(errors, "OCR model cleanup did not complete.");
  return settled.some(
    (result) => result.status === "fulfilled" && result.value,
  );
}

async function attachEffectReviewRegions(
  result: OcrBboxResult,
  manifest: HayaiRegionManifest,
  outputDir: string,
): Promise<OcrBboxResult> {
  if (result.effectReviewRegions) return result;
  const { recognized, hayaiRevision } = await readHayaiOutput(
    join(outputDir, "ocr-bbox-hints.json"),
  );
  const effectReviewRegions: SoundEffectReviewRegion[] =
    manifest.effectRegions.map((region) => {
      const text = recognized.get(region.regionId)?.trim();
      return {
        id: region.regionId,
        bbox: {
          x: clampNormalized((region.bbox[0] / manifest.width) * 1000),
          y: clampNormalized((region.bbox[1] / manifest.height) * 1000),
          w: clampNormalized(
            ((region.bbox[2] - region.bbox[0]) / manifest.width) * 1000,
          ),
          h: clampNormalized(
            ((region.bbox[3] - region.bbox[1]) / manifest.height) * 1000,
          ),
        },
        detectorConfidence: region.detectorConfidence,
        sourceDetectionIds: region.sourceDetectionIds,
        ...(text ? { recognizedText: text } : {}),
      };
    });
  return { ...result, effectReviewRegions, hayaiRevision };
}

async function readHayaiOutput(
  outputPath: string,
): Promise<{ recognized: Map<string, string>; hayaiRevision?: string }> {
  try {
    const payload = JSON.parse(await readFile(outputPath, "utf8")) as {
      model?: { revision?: unknown };
      effectReviewRegions?: Array<{
        regionId?: unknown;
        recognizedText?: unknown;
        ocrText?: unknown;
      }>;
    };
    const recognized = new Map(
      (payload.effectReviewRegions ?? []).flatMap((item) => {
        const id = typeof item.regionId === "string" ? item.regionId : "";
        const text =
          typeof item.recognizedText === "string"
            ? item.recognizedText
            : typeof item.ocrText === "string"
              ? item.ocrText
              : "";
        return id ? [[id, text] as const] : [];
      }),
    );
    const revision = payload.model?.revision;
    return {
      recognized,
      hayaiRevision: typeof revision === "string" ? revision : undefined,
    };
  } catch (error) {
    void error;
    return { recognized: new Map() };
  }
}

function clampNormalized(value: number): number {
  return Math.round(Math.min(1000, Math.max(0, value)) * 1000) / 1000;
}
