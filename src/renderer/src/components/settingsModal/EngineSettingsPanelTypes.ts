import type { IntelGpuSupport } from "../../../../shared/intelHardware";
import type { GemmaSamplingSettings } from "../../../../shared/gemmaSamplingSettings";
import type { AppSettings } from "../../../../shared/settingsTypes";
import type { IdeogramLetteringSettings } from "../../../../shared/ideogramModels";
import type { CodexImageGenerationModel } from "../../../../shared/codexSettings";
import type React from "react";
import type {
  ApiReasoningEffort,
  CodexReasoningEffort,
  GemmaVramMode,
  LlamaRuntimeProfile,
  ModelProvider,
  ModelSource,
} from "../../../../shared/settingsTypes";
import type { VertexAuthMode } from "../../../../shared/apiProviderPresets";
import type { ApiProviderPresetId } from "../../../../shared/apiProviderPresets";
import type { ModelPresetId } from "../settingsOptions";

export type EngineSettingsPanelProps = {
  apiSessionHeaderEnabled?: boolean;
  apiSessionHeaderName?: string;
  setApiSessionHeaderEnabled?: React.Dispatch<React.SetStateAction<boolean>>;
  setApiSessionHeaderName?: React.Dispatch<React.SetStateAction<string>>;
  apiBaseUrl: string;
  apiProvider: ApiProviderPresetId;
  apiKey: string;
  apiKeyCount: number;
  apiVertexAuthMode: VertexAuthMode;
  apiVertexServiceAccountPath: string;
  apiKeyMaxAttempts: string;
  apiRetryDelaySeconds: string;
  apiRequestIntervalSeconds: string;
  apiModel: string;
  apiTemperature: string;
  apiTopP: string;
  apiTopK: string;
  apiReasoningEffort: ApiReasoningEffort | "";
  apiExtraBodyJson: string;
  apiCustomHeadersJson: string;
  clearTestState: () => void;
  ideogramLettering?: IdeogramLetteringSettings;
  setIdeogramLettering?: React.Dispatch<
    React.SetStateAction<IdeogramLetteringSettings>
  >;
  imageReview?: AppSettings["imageReview"];
  setImageReview?: React.Dispatch<
    React.SetStateAction<NonNullable<AppSettings["imageReview"]>>
  >;
  claudeModel?: string;
  claudeEffort?: import("../../../../shared/claudeTypes").ClaudeEffort;
  setClaudeModel?: React.Dispatch<React.SetStateAction<string>>;
  setClaudeEffort?: React.Dispatch<
    React.SetStateAction<import("../../../../shared/claudeTypes").ClaudeEffort>
  >;
  codexModel: string;
  codexReasoningEffort: CodexReasoningEffort;
  codexImageReasoningEffort?: CodexReasoningEffort;
  codexImageModel?: string;
  codexImageGenerationModel?: CodexImageGenerationModel;
  setCodexImageGenerationModel?: React.Dispatch<
    React.SetStateAction<CodexImageGenerationModel>
  >;
  setCodexImageModel?: React.Dispatch<React.SetStateAction<string>>;
  setCodexImageReasoningEffort?: React.Dispatch<
    React.SetStateAction<CodexReasoningEffort>
  >;
  contextTokens: string;
  controlsBusy: boolean;
  detectedGpuName?: string | null;
  gpuMemoryMb: number | null;
  customModelFile: string;
  customModelRepo: string;
  gemmaSampling: GemmaSamplingSettings;
  setGemmaSampling: React.Dispatch<React.SetStateAction<GemmaSamplingSettings>>;
  gemmaFitTargetMb: number;
  gemmaMmprojOffload: boolean;
  isLlamaRuntimeOptionDisabled: (profile: LlamaRuntimeProfile) => boolean;
  llamaRuntimeProfile: LlamaRuntimeProfile;
  allowUnsafeUnifiedMemory: boolean;
  unifiedMemoryMb: number | null;
  localMmprojPath: string;
  localModelInputRef: React.RefObject<HTMLInputElement | null>;
  localModelPath: string;
  maxTokens: string;
  modelProvider: ModelProvider;
  modelRepoInputRef: React.RefObject<HTMLInputElement | null>;
  modelSource: ModelSource;
  pickLocalMmprojFile: () => Promise<void>;
  pickLocalModelFile: () => Promise<void>;
  selectedPreset: ModelPresetId;
  setCodexModel: React.Dispatch<React.SetStateAction<string>>;
  setCodexReasoningEffort: React.Dispatch<
    React.SetStateAction<CodexReasoningEffort>
  >;
  setContextTokens: React.Dispatch<React.SetStateAction<string>>;
  setCustomModelFile: React.Dispatch<React.SetStateAction<string>>;
  setCustomModelRepo: React.Dispatch<React.SetStateAction<string>>;
  setCustomVramMode: React.Dispatch<React.SetStateAction<GemmaVramMode>>;
  setGemmaFitTargetMb: React.Dispatch<React.SetStateAction<number>>;
  setGemmaMmprojOffload: React.Dispatch<React.SetStateAction<boolean>>;
  setLlamaRuntimeProfile: React.Dispatch<
    React.SetStateAction<LlamaRuntimeProfile>
  >;
  setAllowUnsafeUnifiedMemory: React.Dispatch<React.SetStateAction<boolean>>;
  setLocalMmprojPath: React.Dispatch<React.SetStateAction<string>>;
  setLocalModelPath: React.Dispatch<React.SetStateAction<string>>;
  setMaxTokens: React.Dispatch<React.SetStateAction<string>>;
  setModelProvider: React.Dispatch<React.SetStateAction<ModelProvider>>;
  setModelSource: React.Dispatch<React.SetStateAction<ModelSource>>;
  setSourceLanguage: React.Dispatch<React.SetStateAction<string>>;
  setTargetLanguage: React.Dispatch<React.SetStateAction<string>>;
  sourceLanguage: string;
  targetLanguage: string;
  setSelectedPreset: React.Dispatch<React.SetStateAction<ModelPresetId>>;
  setApiBaseUrl: React.Dispatch<React.SetStateAction<string>>;
  setApiProvider: React.Dispatch<React.SetStateAction<ApiProviderPresetId>>;
  setApiCustomHeadersJson: React.Dispatch<React.SetStateAction<string>>;
  setApiExtraBodyJson: React.Dispatch<React.SetStateAction<string>>;
  setApiKey: React.Dispatch<React.SetStateAction<string>>;
  setApiVertexAuthMode: React.Dispatch<React.SetStateAction<VertexAuthMode>>;
  setApiVertexServiceAccountPath: React.Dispatch<React.SetStateAction<string>>;
  setApiKeyMaxAttempts: React.Dispatch<React.SetStateAction<string>>;
  setApiRetryDelaySeconds: React.Dispatch<React.SetStateAction<string>>;
  setApiRequestIntervalSeconds: React.Dispatch<React.SetStateAction<string>>;
  setApiModel: React.Dispatch<React.SetStateAction<string>>;
  setApiReasoningEffort: React.Dispatch<
    React.SetStateAction<ApiReasoningEffort | "">
  >;
  setApiTemperature: React.Dispatch<React.SetStateAction<string>>;
  setApiTopK: React.Dispatch<React.SetStateAction<string>>;
  setApiTopP: React.Dispatch<React.SetStateAction<string>>;
  submit: () => void;
  intel?: IntelGpuSupport;
  usesAmdHardware: boolean;
  usesAppleHardware: boolean;
  usesNvidiaHardware: boolean;
  usesRtx50Hardware: boolean;
};
