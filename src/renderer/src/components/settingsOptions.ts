import type { IdeogramModel } from "../../../shared/ideogramModels";
import type {
  GemmaVramMode as AppGemmaVramMode,
  ApiReasoningEffort,
  CodexReasoningEffort,
  FluxBackend,
  LlamaRuntimeProfile,
  InpaintingModel,
  ModelProvider,
  ModelSource,
  OcrDevice,
  OcrGpuBackend,
  OcrQualityMode,
} from "../../../shared/settingsTypes";
import {
  CODEX_MODEL_PRESETS,
  GEMMA_MODEL_PRESETS,
  type CodexModelPreset,
  type GemmaModelPresetId,
} from "../../../shared/modelPresets";

const MODEL_PRESET_COPY: Record<
  GemmaModelPresetId,
  { labelKey: string; descriptionKey: string }
> = {
  lowVram26b: {
    labelKey: "settings.options.modelPresets.lowVram26b.label",
    descriptionKey: "settings.options.modelPresets.lowVram26b.description",
  },
  minimum12b: {
    labelKey: "settings.options.modelPresets.minimum12b.label",
    descriptionKey: "settings.options.modelPresets.minimum12b.description",
  },
  qat12b: {
    labelKey: "settings.options.modelPresets.qat12b.label",
    descriptionKey: "settings.options.modelPresets.qat12b.description",
  },
  economy26b: {
    labelKey: "settings.options.modelPresets.economy26b.label",
    descriptionKey: "settings.options.modelPresets.economy26b.description",
  },
  qat26b: {
    labelKey: "settings.options.modelPresets.qat26b.label",
    descriptionKey: "settings.options.modelPresets.qat26b.description",
  },
  full31b: {
    labelKey: "settings.options.modelPresets.full31b.label",
    descriptionKey: "settings.options.modelPresets.full31b.description",
  },
  qat31b: {
    labelKey: "settings.options.modelPresets.qat31b.label",
    descriptionKey: "settings.options.modelPresets.qat31b.description",
  },
} as const;

export const MODEL_PRESETS = {
  lowVram26b: {
    ...GEMMA_MODEL_PRESETS.lowVram26b,
    ...MODEL_PRESET_COPY.lowVram26b,
  },
  minimum12b: {
    ...GEMMA_MODEL_PRESETS.minimum12b,
    ...MODEL_PRESET_COPY.minimum12b,
  },
  qat12b: {
    ...GEMMA_MODEL_PRESETS.qat12b,
    ...MODEL_PRESET_COPY.qat12b,
  },
  economy26b: {
    ...GEMMA_MODEL_PRESETS.economy26b,
    ...MODEL_PRESET_COPY.economy26b,
  },
  qat26b: {
    ...GEMMA_MODEL_PRESETS.qat26b,
    ...MODEL_PRESET_COPY.qat26b,
  },
  full31b: {
    ...GEMMA_MODEL_PRESETS.full31b,
    ...MODEL_PRESET_COPY.full31b,
  },
  qat31b: {
    ...GEMMA_MODEL_PRESETS.qat31b,
    ...MODEL_PRESET_COPY.qat31b,
  },
} as const;
export type ModelPresetId = keyof typeof MODEL_PRESETS | "custom";

type ModelSourceOption = {
  id: ModelSource;
  labelKey: string;
  descriptionKey: string;
};

type ModelProviderOption = {
  id: ModelProvider;
  labelKey: string;
  descriptionKey: string;
};

type CodexReasoningOption = {
  id: CodexReasoningEffort;
  labelKey: string;
  descriptionKey: string;
};

type CodexModelOption = CodexModelPreset;

const CODEX_MODEL_OPTIONS: readonly CodexModelOption[] = CODEX_MODEL_PRESETS;

type ApiReasoningOption = {
  id: ApiReasoningEffort | "";
  labelKey: string;
};

type OcrRuntimeOptionId = OcrGpuBackend | "cpu";

type OcrDeviceOption = {
  id: OcrRuntimeOptionId;
  labelKey: string;
  descriptionKey: string;
  device: OcrDevice;
  gpuBackend?: OcrGpuBackend;
};

type OcrQualityOption = {
  id: OcrQualityMode;
  labelKey: string;
  descriptionKey: string;
};

type LlamaRuntimeProfileOption = {
  id: LlamaRuntimeProfile;
  labelKey: string;
  descriptionKey: string;
};

type FluxBackendOption = {
  id: FluxBackend;
  labelKey: string;
  descriptionKey: string;
};

type InpaintingModelOption = {
  id: Exclude<InpaintingModel, IdeogramModel> | "ideogram";
  labelKey: string;
  descriptionKey: string;
};

export const MODEL_SOURCE_OPTIONS: ModelSourceOption[] = [
  {
    id: "huggingface",
    labelKey: "settings.options.modelSources.huggingface.label",
    descriptionKey: "settings.options.modelSources.huggingface.description",
  },
  {
    id: "local",
    labelKey: "settings.options.modelSources.local.label",
    descriptionKey: "settings.options.modelSources.local.description",
  },
];

export const MODEL_PROVIDER_OPTIONS: ModelProviderOption[] = [
  {
    id: "gemma",
    labelKey: "settings.options.providers.gemma.label",
    descriptionKey: "settings.options.providers.gemma.description",
  },
  {
    id: "openai-codex",
    labelKey: "settings.options.providers.codex.label",
    descriptionKey: "settings.options.providers.codex.description",
  },
  {
    id: "claude-code",
    labelKey: "settings.options.providers.claude.label",
    descriptionKey: "settings.options.providers.claude.description",
  },
  {
    id: "openai-api",
    labelKey: "settings.options.providers.api.label",
    descriptionKey: "settings.options.providers.api.description",
  },
];

export const CODEX_REASONING_OPTIONS: CodexReasoningOption[] = [
  {
    id: "none",
    labelKey: "settings.options.reasoning.none.label",
    descriptionKey: "settings.options.reasoning.none.description",
  },
  {
    id: "low",
    labelKey: "settings.options.reasoning.low.label",
    descriptionKey: "settings.options.reasoning.low.description",
  },
  {
    id: "medium",
    labelKey: "settings.options.reasoning.medium.label",
    descriptionKey: "settings.options.reasoning.medium.description",
  },
  {
    id: "high",
    labelKey: "settings.options.reasoning.high.label",
    descriptionKey: "settings.options.reasoning.high.description",
  },
  {
    id: "xhigh",
    labelKey: "settings.options.reasoning.xhigh.label",
    descriptionKey: "settings.options.reasoning.xhigh.description",
  },
  {
    id: "max",
    labelKey: "settings.options.reasoning.max.label",
    descriptionKey: "settings.options.reasoning.max.description",
  },
  {
    id: "ultra",
    labelKey: "settings.options.reasoning.ultra.label",
    descriptionKey: "settings.options.reasoning.ultra.description",
  },
];

export function findCodexModelOption(
  model: string,
): CodexModelOption | undefined {
  const normalized = model.trim();
  return CODEX_MODEL_OPTIONS.find((option) => option.id === normalized);
}

function supportsCodexReasoningEffort(
  model: CodexModelOption,
  effort: CodexReasoningEffort,
): boolean {
  return model.reasoningEfforts.some((candidate) => candidate === effort);
}

export function resolveCodexReasoningEffortForModel(
  model: string,
  effort: CodexReasoningEffort,
): CodexReasoningEffort {
  const option = findCodexModelOption(model);
  return option && !supportsCodexReasoningEffort(option, effort)
    ? option.defaultReasoningEffort
    : effort;
}

export const API_REASONING_OPTIONS: ApiReasoningOption[] = [
  { id: "", labelKey: "settings.options.apiReasoning.omit" },
  { id: "none", labelKey: "settings.options.apiReasoning.none" },
  { id: "minimal", labelKey: "settings.options.apiReasoning.minimal" },
  { id: "low", labelKey: "settings.options.apiReasoning.low" },
  { id: "medium", labelKey: "settings.options.apiReasoning.medium" },
  { id: "high", labelKey: "settings.options.apiReasoning.high" },
  { id: "xhigh", labelKey: "settings.options.apiReasoning.xhigh" },
];

export const OCR_DEVICE_OPTIONS: OcrDeviceOption[] = [
  {
    id: "xpu",
    labelKey: "settings.options.ocrDevices.xpu.label",
    descriptionKey: "settings.options.ocrDevices.xpu.description",
    device: "gpu",
    gpuBackend: "xpu",
  },
  {
    id: "cuda",
    labelKey: "settings.options.ocrDevices.cuda.label",
    descriptionKey: "settings.options.ocrDevices.cuda.description",
    device: "gpu",
    gpuBackend: "cuda",
  },
  {
    id: "rocm-transformers",
    labelKey: "settings.options.ocrDevices.rocm.label",
    descriptionKey: "settings.options.ocrDevices.rocm.description",
    device: "gpu",
    gpuBackend: "rocm-transformers",
  },
  {
    id: "cpu",
    labelKey: "settings.options.ocrDevices.cpu.label",
    descriptionKey: "settings.options.ocrDevices.cpu.description",
    device: "cpu",
  },
];

export const OCR_QUALITY_OPTIONS: OcrQualityOption[] = [
  {
    id: "economy",
    labelKey: "settings.options.ocrQuality.economy.label",
    descriptionKey: "settings.options.ocrQuality.economy.description",
  },
  {
    id: "full",
    labelKey: "settings.options.ocrQuality.full.label",
    descriptionKey: "settings.options.ocrQuality.full.description",
  },
];

export const LLAMA_RUNTIME_PROFILE_OPTIONS: LlamaRuntimeProfileOption[] = [
  {
    id: "cpu",
    labelKey: "settings.options.ocrDevices.cpu.label",
    descriptionKey: "settings.options.llamaRuntimes.cpu.description",
  },
  {
    id: "metal",
    labelKey: "settings.options.llamaRuntimes.metal.label",
    descriptionKey: "settings.options.llamaRuntimes.metal.description",
  },
  {
    id: "cuda12",
    labelKey: "settings.options.llamaRuntimes.cuda12.label",
    descriptionKey: "settings.options.llamaRuntimes.cuda12.description",
  },
  {
    id: "rtx50",
    labelKey: "settings.options.llamaRuntimes.rtx50.label",
    descriptionKey: "settings.options.llamaRuntimes.rtx50.description",
  },
  {
    id: "vulkan",
    labelKey: "settings.options.llamaRuntimes.vulkan.label",
    descriptionKey: "settings.options.llamaRuntimes.vulkan.description",
  },
  {
    id: "rocm",
    labelKey: "settings.options.llamaRuntimes.rocm.label",
    descriptionKey: "settings.options.llamaRuntimes.rocm.description",
  },
];

export const FLUX_BACKEND_OPTIONS: FluxBackendOption[] = [
  {
    id: "metal-native",
    labelKey: "settings.options.fluxBackends.metal.label",
    descriptionKey: "settings.options.fluxBackends.metal.description",
  },
  {
    id: "cuda-native",
    labelKey: "settings.options.fluxBackends.cuda.label",
    descriptionKey: "settings.options.fluxBackends.cuda.description",
  },
  {
    id: "cuda-sm75-experimental",
    labelKey: "settings.options.fluxBackends.sm75.label",
    descriptionKey: "settings.options.fluxBackends.sm75.description",
  },
  {
    id: "rocm-native",
    labelKey: "settings.options.fluxBackends.rocm.label",
    descriptionKey: "settings.options.fluxBackends.rocm.description",
  },
  {
    id: "vulkan-native",
    labelKey: "settings.options.fluxBackends.vulkan.label",
    descriptionKey: "settings.options.fluxBackends.vulkan.description",
  },
  {
    id: "cpu-native",
    labelKey: "settings.options.fluxBackends.cpu.label",
    descriptionKey: "settings.options.fluxBackends.cpu.description",
  },
];

export const INPAINTING_MODEL_OPTIONS: InpaintingModelOption[] = [
  {
    id: "ideogram",
    labelKey: "ideogram.name",
    descriptionKey: "ideogram.description",
  },
  {
    id: "qwen-image-2.1",
    labelKey: "settings.options.inpaintingModels.qwen.label",
    descriptionKey: "settings.options.inpaintingModels.qwen.description",
  },
  {
    id: "flux-klein",
    labelKey: "settings.options.inpaintingModels.flux.label",
    descriptionKey: "settings.options.inpaintingModels.flux.description",
  },
  {
    id: "lama-manga",
    labelKey: "settings.options.inpaintingModels.lama.label",
    descriptionKey: "settings.options.inpaintingModels.lama.description",
  },
  {
    id: "aot-inpainting",
    labelKey: "settings.options.inpaintingModels.aot.label",
    descriptionKey: "settings.options.inpaintingModels.aot.description",
  },
];

export function resolveModelPreset(
  modelRepo: string,
  modelFile: string,
  vramMode?: AppGemmaVramMode,
): ModelPresetId {
  const trimmedModelRepo = modelRepo.trim();
  const trimmedModelFile = modelFile.trim();

  for (const [presetId, preset] of Object.entries(MODEL_PRESETS) as Array<
    [
      keyof typeof MODEL_PRESETS,
      (typeof MODEL_PRESETS)[keyof typeof MODEL_PRESETS],
    ]
  >) {
    if (presetId === "lowVram26b" && vramMode !== "lowVram26b") continue;
    if (matchesPreset(preset, trimmedModelRepo, trimmedModelFile)) {
      return presetId;
    }
  }

  return "custom";
}

function matchesPreset(
  preset: (typeof MODEL_PRESETS)[keyof typeof MODEL_PRESETS],
  modelRepo: string,
  modelFile: string,
): boolean {
  return preset.modelRepo === modelRepo && preset.modelFile === modelFile;
}
