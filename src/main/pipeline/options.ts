import { join } from "node:path";
import {
  buildBaseTranslationOptions,
  type TranslationOptions,
} from "../appSettings";
import { getAppPaths, type AppPaths } from "../appPaths";
import type { AppSettings } from "../../shared/settingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { parseApiKeys } from "../../shared/apiKeySettings";
import type { AutomaticFontCandidate } from "../../shared/fontMatchingTypes";
import type { WorkTypographyProfileV2 } from "../../shared/fontMatchingProfileTypes";
import { snapshotFontMatchingCandidates } from "./automaticFontMatchingV2Catalog";
import { tMain } from "./localization";

export function buildBaseOptions(
  jobId: string,
  runDir: string,
  settings: AppSettings,
  paths: AppPaths = getAppPaths(),
  env: NodeJS.ProcessEnv = process.env,
): TranslationOptions {
  return buildBaseTranslationOptions({
    jobId,
    runDir,
    paths,
    settings,
    env,
  });
}

export function buildPageOptions(
  baseOptions: TranslationOptions,
  page: MangaPage,
  index: number,
  attempt: number,
): TranslationOptions {
  return {
    ...baseOptions,
    imagePath: page.imagePath,
    imageWidth: page.width,
    imageHeight: page.height,
    pageId: page.id,
    pageIndex: index,
    translationAttempt: attempt,
    outputDir: join(
      baseOptions.outputDir,
      "pages",
      page.id,
      `attempt-${attempt}`,
    ),
    label: `page-${index + 1}-attempt-${attempt}`,
  };
}

export function applyOutputOptions(
  options: TranslationOptions,
  naturalTextLayout: boolean,
  autoFontMatching: boolean,
  context: {
    workId?: string;
    chapterId?: string;
    profile?: WorkTypographyProfileV2 | null;
  },
  fontMatchingCandidates: readonly AutomaticFontCandidate[] = [],
  aiFontSizeMatching = true,
): void {
  options.naturalTextLayout = naturalTextLayout || undefined;
  options.autoFontMatching = autoFontMatching || undefined;
  options.aiFontSizeMatching = aiFontSizeMatching;
  options.fontMatchingWorkId = autoFontMatching ? context.workId : undefined;
  options.fontMatchingChapterId = autoFontMatching
    ? context.chapterId
    : undefined;
  options.fontMatchingProfile = autoFontMatching
    ? (context.profile ?? null)
    : undefined;
  options.fontMatchingCandidates = autoFontMatching
    ? snapshotFontMatchingCandidates(fontMatchingCandidates)
    : undefined;
}

export function formatGemmaVramMode(
  mode: TranslationOptions["gemmaVramMode"],
): string {
  if (mode === "lowVram26b") {
    return tMain("translation.vram.lowVram26b");
  }
  if (mode === "minimum12b") {
    return tMain("translation.vram.minimum12b");
  }
  if (mode === "economy26b") {
    return tMain("translation.vram.economy26b");
  }
  return tMain("translation.vram.full31b");
}

// eslint-disable-next-line max-lines-per-function -- the diagnostic snapshot intentionally lists every non-secret runtime option in one auditable record
export function summarizeTranslationOptions(
  options: TranslationOptions,
): Record<string, unknown> {
  return {
    label: options.label,
    imagePath: options.imagePath,
    outputDir: options.outputDir,
    ...summarizeEngineContext(options),
    port: options.port,
    strictRefineMode: options.strictRefineMode,
    autoFontMatching: options.autoFontMatching,
    aiFontSizeMatching: options.aiFontSizeMatching ?? options.fontSizeAutoFit,
    fontCandidateCount: options.fontMatchingCandidates?.length,
    naturalTextLayout: options.naturalTextLayout,
    previousBlocksForPrompt: options.previousBlocksForPrompt?.length,
    promptOverrideText: options.promptOverrideText
      ? summarizePreview(options.promptOverrideText, 600)
      : undefined,
    temperature: options.temperature,
    topP: options.topP,
    topK: options.topK,
    gemmaReasoningBudget: options.gemmaReasoningBudget,
    maxTokens: options.maxTokens,
    ctx: options.ctx,
    batch: options.batch,
    ubatch: options.ubatch,
    gemmaVramMode: options.gemmaVramMode,
    fitTargetMb: options.fitTargetMb,
    fitEnabled: options.fitEnabled,
    gpuMemoryMb: options.gpuMemoryMb,
    computeGpuIndex: options.computeGpuIndex,
    gpuLayers: options.gpuLayers,
    cpuMoe: options.cpuMoe,
    cacheTypeK: options.cacheTypeK,
    cacheTypeV: options.cacheTypeV,
    ctxCheckpoints: options.ctxCheckpoints,
    kvOffload: options.kvOffload,
    mmprojOffload: options.mmprojOffload,
    textOnlyModel: options.textOnlyModel,
    disableMmap: options.disableMmap,
    useDraft: options.useDraft,
    draftModelRepo: options.draftModelRepo,
    draftModelFile: options.draftModelFile,
    draftSpecType: options.draftSpecType,
    draftMaxTokens: options.draftMaxTokens,
    imageMinTokens: options.imageMinTokens,
    imageMaxTokens: options.imageMaxTokens,
    includeEnhancedVariant: options.includeEnhancedVariant,
    enhancedMaxLongSide: options.enhancedMaxLongSide,
    enhancedContrast: options.enhancedContrast,
    ...summarizeRegionOptions(options),
    imageFirst: options.imageFirst,
    reuseServer: options.reuseServer,
    llamaRuntimeProfile: options.llamaRuntimeProfile,
    llamaRocmTarget: options.llamaRocmTarget,
    workingDir: options.workingDir,
    toolsDir: options.toolsDir,
    serverPath: options.serverPath,
    modelRepo: options.modelRepo,
    modelFile: options.modelFile,
    mmprojRepo: options.mmprojRepo,
    mmprojFile: options.mmprojFile,
    ...summarizeRemoteModelOptions(options),
    ocrDevice: options.ocrDevice,
    ocrGpuBackend: options.ocrGpuBackend,
    ocrGpuCudaTag: options.ocrGpuCudaTag,
    ocrQualityMode: options.ocrQualityMode,
    ocrBboxMode: options.ocrBboxMode,
    ocrEngine: options.ocrEngine,
    ocrEngineDtype: options.ocrEngineDtype,
    ocrVersion: options.ocrVersion,
    ocrTextDetectionModelName: options.ocrTextDetectionModelName,
    ocrTextRecognitionModelName: options.ocrTextRecognitionModelName,
    ocrMergeMode: options.ocrMergeMode,
    ocrDetLimit: options.ocrDetLimit,
    ocrRecBatch: options.ocrRecBatch,
    hfHomeDir: options.hfHomeDir ?? null,
    hfHubCacheDir: options.hfHubCacheDir ?? null,
    workContext: summarizeWorkContext(options),
    workContextBudget: summarizeWorkContextBudget(options),
  };
}

function summarizeRemoteModelOptions(
  options: TranslationOptions,
): Record<string, unknown> {
  return {
    codexModel: options.codexModel,
    codexReasoningEffort: options.codexReasoningEffort,
    apiBaseUrl: options.apiBaseUrl,
    apiModel: options.apiModel,
    apiKeyConfigured: Boolean(options.apiKey),
    apiAccessTokenProviderConfigured: Boolean(options.apiAccessTokenProvider),
    apiKeyCount: parseApiKeys(options.apiKey).length,
    apiKeyMaxAttempts: options.apiKeyMaxAttempts,
    apiRetryDelaySeconds: options.apiRetryDelaySeconds,
    apiRequestIntervalSeconds: options.apiRequestIntervalSeconds,
    apiTemperature: options.apiTemperature,
    apiTopP: options.apiTopP,
    apiTopK: options.apiTopK,
    apiReasoningEffort: options.apiReasoningEffort,
    apiExtraBodyConfigured: Boolean(options.apiExtraBodyJson),
    apiCustomHeadersConfigured: Boolean(options.apiCustomHeadersJson),
  };
}

function summarizeEngineContext(
  options: TranslationOptions,
): Record<string, unknown> {
  return {
    modelProvider: options.modelProvider,
    sourceLanguage: options.sourceLanguage,
    targetLanguage: options.targetLanguage,
    promptMode: options.promptMode,
  };
}

function summarizeRegionOptions(
  options: TranslationOptions,
): Record<string, unknown> {
  return {
    regionCropMode: options.regionCropMode,
    regionContextImagePath: options.regionContextImagePath,
    regionContextImageWidth: options.regionContextImageWidth,
    regionContextImageHeight: options.regionContextImageHeight,
    regionContextCropRect: options.regionContextCropRect,
  };
}

function summarizeWorkContext(
  options: TranslationOptions,
): Record<string, unknown> | undefined {
  return options.workContext
    ? {
        glossaryCount: options.workContext.styleGuide.glossary.length,
        characterCount: options.workContext.styleGuide.characters.length,
        storyPageCount: options.workContext.storyMemory.pages.length,
        recentPageCount: options.workContext.recentPageCount,
      }
    : undefined;
}

function summarizeWorkContextBudget(
  options: TranslationOptions,
): Record<string, unknown> | undefined {
  return options.workContextBudget
    ? {
        originalTokens: options.workContextBudget.original.totalTokens,
        effectiveTokens: options.workContextBudget.effective.totalTokens,
        outputHeadroomTokens:
          options.workContextBudget.effective.outputHeadroomTokens,
        outputHeadroomPercent:
          options.workContextBudget.effective.outputHeadroomPercent,
        omittedParts: options.workContextBudget.omittedParts,
      }
    : undefined;
}

export function summarizePreview(text: string, maxLength = 240): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length <= maxLength
    ? compact
    : `${compact.slice(0, maxLength - 1)}…`;
}

export function readNumberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}
