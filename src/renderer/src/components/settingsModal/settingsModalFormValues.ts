import { DEFAULT_INPAINTING_MODEL } from "../../../../shared/inpaintingSettingsTypes";
import {
  resolveIdeogramLetteringSettings,
  type IdeogramLetteringSettings,
} from "../../../../shared/ideogramModels";
import { resolveDefaultFluxMode } from "../../../../shared/fluxHardwarePolicy";
import type { HunyuanSettings } from "../../../../shared/settingsTypes";
import {
  DEFAULT_GEMMA_SAMPLING,
  type GemmaSamplingSettings,
} from "../../../../shared/gemmaSamplingSettings";
import type { CodexImageGenerationModel } from "../../../../shared/codexSettings";
import type {
  ApiReasoningEffort,
  AppSettings,
  CodexReasoningEffort,
  FluxBackend,
  FluxMode,
  GemmaVramMode,
  InpaintingModel,
  LlamaRuntimeProfile,
  ModelProvider,
  ModelSource,
  OcrDevice,
  OcrGpuBackend,
  OcrPipeline,
  OcrQualityMode,
  UiLocale,
  WheelZoomSensitivityPercent,
} from "../../../../shared/settingsTypes";
import type {
  ResearchGemmaPreset,
  ResearchGemmaReasoningEffort,
  TavilyAnalysisProvider,
} from "../../../../shared/internetResearchTypes";
import type { GraphicsGpuPreference } from "../../../../shared/gpuSettings";
import {
  normalizeLanguageCode,
  normalizeSourceLanguageCode,
} from "../../../../shared/translationLanguages";
import {
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_TARGET_LANGUAGE,
} from "../../../../shared/translationLanguageDefaults";
import {
  DEFAULT_UI_LOCALE,
  normalizeUiLocale,
} from "../../../../shared/uiLocales";
import {
  resolveCodexReasoningEffortForModel,
  resolveModelPreset,
  type ModelPresetId,
} from "../settingsOptions";
import { DEFAULT_BUBBLE_LAYOUT_PADDING_RATIO } from "../../../../shared/bubbleLayoutSettings";
import {
  resolveApiFormValues,
  resolveGenerationLimitProfileFormValues,
  resolveResearchApiProfileFormValues,
  type ApiProfileFormValues,
  type GenerationLimitProfilesFormValues,
  type ResearchApiProfileFormValues,
} from "./settingsModalProfileFormValues";
import type { ApiProviderPresetId } from "../../../../shared/apiProviderPresets";

export type SettingsFormValues = {
  uiLocale: UiLocale;
  showPagePickerThumbnails: boolean;
  wheelZoomSensitivityPercent: WheelZoomSensitivityPercent;
  graphicsGpuPreference: GraphicsGpuPreference;
  computeGpuIndex: number | null;
  modelProvider: ModelProvider;
  generationLimitProfiles: GenerationLimitProfilesFormValues;
  sourceLanguage: string;
  targetLanguage: string;
  modelSource: ModelSource;
  selectedPreset: ModelPresetId;
  customModelRepo: string;
  customModelFile: string;
  localModelPath: string;
  localMmprojPath: string;
  customVramMode: GemmaVramMode;
  gemmaSampling: GemmaSamplingSettings;
  gemmaFitTargetMb: number;
  gemmaMmprojOffload: boolean;
  llamaRuntimeProfile: LlamaRuntimeProfile;
  allowUnsafeUnifiedMemory: boolean;
  imageReview: NonNullable<AppSettings["imageReview"]>;
  ideogramLettering: IdeogramLetteringSettings;
  claudeModel: string;
  claudeEffort: import("../../../../shared/claudeTypes").ClaudeEffort;
  codexModel: string;
  codexReasoningEffort: CodexReasoningEffort;
  codexImageReasoningEffort: CodexReasoningEffort;
  codexImageModel: string;
  codexImageGenerationModel: CodexImageGenerationModel;
  researchTavilyAnalysisProvider: TavilyAnalysisProvider;
  researchGemmaPreset: ResearchGemmaPreset;
  researchGemmaReasoningEffort: ResearchGemmaReasoningEffort;
  researchGemmaMaxOutputTokens: string;
  researchGemmaContextTokens: string;
  researchApiModel: string;
  researchApiMaxOutputTokens: string;
  researchApiContextTokens: string;
  researchApiProfiles: Partial<
    Record<ApiProviderPresetId, ResearchApiProfileFormValues>
  >;
  researchClaude: import("../../../../shared/claudeTypes").ClaudePreferences;
  researchCodexModel: string;
  researchCodexReasoningEffort: CodexReasoningEffort;
  researchCodexMaxOutputTokens: string;
  researchCodexContextTokens: string;
  tavilyApiKey: string;
  tavilyMaxCreditsPerRun: string;
  apiBaseUrl: string;
  apiProvider: ApiProviderPresetId;
  apiProfiles: Partial<Record<ApiProviderPresetId, ApiProfileFormValues>>;
  apiModel: string;
  apiKey: string;
  apiKeyCount: number;
  apiVertexAuthMode: import("../../../../shared/apiProviderPresets").VertexAuthMode;
  apiVertexServiceAccountPath: string;
  apiKeyMaxAttempts: string;
  apiRetryDelaySeconds: string;
  apiRequestIntervalSeconds: string;
  apiTemperature: string;
  apiTopP: string;
  apiTopK: string;
  apiReasoningEffort: ApiReasoningEffort | "";
  apiExtraBodyJson: string;
  apiCustomHeadersJson: string;
  apiSessionHeaderEnabled: boolean;
  apiSessionHeaderName: string;
  customApiProfiles: Record<
    string,
    import("./settingsModalProfileFormValues").CustomApiProfileForm
  >;
  activeCustomProfileId: string;
  ocrDevice: OcrDevice;
  ocrPipeline: OcrPipeline;
  hunyuanOcr: HunyuanSettings;
  ocrGpuBackend: OcrGpuBackend;
  ocrQualityMode: OcrQualityMode;
  inpaintingModel: InpaintingModel;
  fluxBackend: FluxBackend;
  fluxMode: FluxMode;
  allowUnsafeLowMemoryFlux: boolean;
  ideogramQ4LowMemory: boolean;
  bubbleLayoutPaddingRatio: number;
  maxTokens: string;
  contextTokens: string;
};

export function createSettingsFormValues(
  settings: AppSettings,
): SettingsFormValues {
  return {
    ...resolveGeneralFormValues(settings),
    ...resolveModelFormValues(settings),
    ...resolveResearchFormValues(settings),
    ...resolveApiFormValues(settings),
    ...resolveGpuFormValues(settings),
    ...resolveHardwareFormValues(settings),
    maxTokens: String(settings.maxTokens),
    contextTokens: String(settings.ctx),
    generationLimitProfiles: resolveGenerationLimitProfileFormValues(settings),
  };
}

function resolveResearchFormValues(
  settings: AppSettings,
): Pick<
  SettingsFormValues,
  | "researchTavilyAnalysisProvider"
  | "researchGemmaPreset"
  | "researchGemmaReasoningEffort"
  | "researchGemmaMaxOutputTokens"
  | "researchGemmaContextTokens"
  | "researchApiModel"
  | "researchApiMaxOutputTokens"
  | "researchApiContextTokens"
  | "researchApiProfiles"
  | "researchClaude"
  | "researchCodexModel"
  | "researchCodexReasoningEffort"
  | "researchCodexMaxOutputTokens"
  | "researchCodexContextTokens"
  | "tavilyApiKey"
  | "tavilyMaxCreditsPerRun"
> {
  const research = settings.internetResearch;
  return {
    researchTavilyAnalysisProvider: research.tavilyAnalysisProvider,
    researchGemmaPreset: research.gemmaPreset,
    researchGemmaReasoningEffort: research.gemmaReasoningEffort,
    researchGemmaMaxOutputTokens: String(research.gemmaMaxOutputTokens),
    researchGemmaContextTokens: String(research.gemmaContextTokens),
    researchApiModel: research.apiModel,
    researchApiMaxOutputTokens: String(research.apiMaxOutputTokens),
    researchApiContextTokens: String(research.apiContextTokens),
    researchApiProfiles: resolveResearchApiProfileFormValues(settings),
    researchClaude: research.claude ?? { model: "default", effort: "high" },
    researchCodexModel: research.codexModel,
    researchCodexReasoningEffort: research.codexReasoningEffort,
    researchCodexMaxOutputTokens: String(research.codexMaxOutputTokens),
    researchCodexContextTokens: String(research.codexContextTokens),
    tavilyApiKey: research.tavilyApiKey ?? "",
    tavilyMaxCreditsPerRun: String(research.tavilyMaxCreditsPerRun),
  };
}

function resolveGeneralFormValues(
  settings: AppSettings,
): Pick<
  SettingsFormValues,
  | "uiLocale"
  | "showPagePickerThumbnails"
  | "wheelZoomSensitivityPercent"
  | "modelProvider"
  | "sourceLanguage"
  | "targetLanguage"
> {
  return {
    uiLocale: normalizeUiLocale(settings.ui?.locale, DEFAULT_UI_LOCALE),
    showPagePickerThumbnails: settings.ui?.showPagePickerThumbnails ?? true,
    wheelZoomSensitivityPercent: settings.ui?.wheelZoomSensitivityPercent ?? 1,
    modelProvider: settings.modelProvider,
    sourceLanguage: normalizeSourceLanguageCode(
      settings.translation?.sourceLanguage,
      DEFAULT_SOURCE_LANGUAGE,
    ),
    targetLanguage: normalizeLanguageCode(
      settings.translation?.targetLanguage,
      DEFAULT_TARGET_LANGUAGE,
    ),
  };
}

function resolveModelFormValues(
  settings: AppSettings,
): Pick<
  SettingsFormValues,
  | "modelSource"
  | "selectedPreset"
  | "customModelRepo"
  | "customModelFile"
  | "localModelPath"
  | "localMmprojPath"
  | "customVramMode"
  | "gemmaSampling"
  | "gemmaFitTargetMb"
  | "gemmaMmprojOffload"
  | "llamaRuntimeProfile"
  | "allowUnsafeUnifiedMemory"
  | "codexModel"
  | "imageReview"
  | "ideogramLettering"
  | "claudeModel"
  | "claudeEffort"
  | "codexReasoningEffort"
  | "codexImageReasoningEffort"
  | "codexImageModel"
  | "codexImageGenerationModel"
> {
  return {
    modelSource: settings.gemma.modelSource,
    selectedPreset: resolveModelPreset(
      settings.gemma.modelRepo,
      settings.gemma.modelFile,
      settings.gemma.vramMode,
    ),
    customModelRepo: settings.gemma.modelRepo,
    customModelFile: settings.gemma.modelFile,
    localModelPath: settings.gemma.localModelPath ?? "",
    localMmprojPath: settings.gemma.localMmprojPath ?? "",
    customVramMode: settings.gemma.vramMode,
    gemmaSampling: {
      temperature:
        settings.gemma.temperature ?? DEFAULT_GEMMA_SAMPLING.temperature,
      topP: settings.gemma.topP ?? DEFAULT_GEMMA_SAMPLING.topP,
      topK: settings.gemma.topK ?? DEFAULT_GEMMA_SAMPLING.topK,
    },
    gemmaFitTargetMb: settings.gemma.fitTargetMb ?? 512,
    gemmaMmprojOffload: settings.gemma.mmprojOffload ?? true,
    llamaRuntimeProfile: settings.gemma.llamaRuntimeProfile ?? "cuda12",
    allowUnsafeUnifiedMemory: settings.gemma.allowUnsafeUnifiedMemory === true,
    ...resolveClaudeFormValues(settings),
    ideogramLettering: resolveIdeogramLetteringSettings(
      settings.ideogramLettering,
    ),
    codexModel: settings.codex.model,
    codexImageReasoningEffort: settings.codex.imageReasoningEffort ?? "low",
    codexImageModel: settings.codex.imageModel ?? "gpt-6-astra",
    codexImageGenerationModel:
      settings.codex.imageGenerationModel ?? "gpt-image-2.6-flare",
    codexReasoningEffort: resolveCodexReasoningEffortForModel(
      settings.codex.model,
      settings.codex.reasoningEffort,
    ),
  };
}

function resolveHardwareFormValues(
  settings: AppSettings,
): Pick<
  SettingsFormValues,
  | "ocrDevice"
  | "ocrPipeline"
  | "hunyuanOcr"
  | "ocrGpuBackend"
  | "ocrQualityMode"
  | "inpaintingModel"
  | "fluxBackend"
  | "fluxMode"
  | "allowUnsafeLowMemoryFlux"
  | "ideogramQ4LowMemory"
  | "bubbleLayoutPaddingRatio"
> {
  const inpainting = settings.inpainting ?? {};
  return {
    ocrDevice: settings.ocr.device,
    ocrPipeline: settings.ocr.pipeline ?? "paddle-legacy",
    hunyuanOcr: normalizeHunyuanSettings(settings.ocr.hunyuan),
    ocrGpuBackend: settings.ocr.gpuBackend ?? "cuda",
    ocrQualityMode: settings.ocr.qualityMode ?? "economy",
    inpaintingModel: inpainting.model ?? DEFAULT_INPAINTING_MODEL,
    fluxBackend: inpainting.fluxBackend ?? "cuda-native",
    fluxMode:
      inpainting.fluxMode ??
      resolveDefaultFluxMode(
        settings.runtimeHardware?.gpuVendor === "amd",
        settings.runtimeHardware?.gpuMemoryMb,
      ),
    allowUnsafeLowMemoryFlux: inpainting.allowUnsafeLowMemoryFlux === true,
    ideogramQ4LowMemory: inpainting.ideogramQ4LowMemory === true,
    bubbleLayoutPaddingRatio:
      inpainting.bubbleLayoutPaddingRatio ??
      DEFAULT_BUBBLE_LAYOUT_PADDING_RATIO,
  };
}

function resolveGpuFormValues(
  settings: AppSettings,
): Pick<SettingsFormValues, "graphicsGpuPreference" | "computeGpuIndex"> {
  return {
    graphicsGpuPreference: settings.hardware?.graphicsGpuPreference ?? "auto",
    computeGpuIndex: settings.hardware?.computeGpuIndex ?? null,
  };
}

function resolveClaudeFormValues(settings: AppSettings) {
  return {
    imageReview: settings.imageReview ?? {
      provider: "codex",
      claude: { model: "default", effort: "high" },
    },
    claudeModel: settings.claude?.model ?? "default",
    claudeEffort: settings.claude?.effort ?? "high",
  };
}
import { normalizeHunyuanSettings } from "../../../../shared/hunyuanOcr";
