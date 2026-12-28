import { DEFAULT_GEMMA_SAMPLING } from "../../shared/gemmaSamplingSettings";
import { resolveIdeogramLetteringSettings } from "../../shared/ideogramModels";
import { DEFAULT_EXPORT_PREFERENCES } from "../../shared/exportPreferences";
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
  DEFAULT_MODEL_SOURCE,
} from "../../shared/modelPresets";
import type { AppSettings, OcrPipeline } from "../../shared/settingsTypes";
import { DEFAULT_BUBBLE_LAYOUT_PADDING_RATIO } from "../../shared/bubbleLayoutSettings";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../shared/blockFormat";
import {
  normalizeLanguageCode,
  normalizeSourceLanguageCode,
} from "../../shared/translationLanguages";
import {
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_TARGET_LANGUAGE,
} from "../../shared/translationLanguageDefaults";
import type { DetectedGpuInfo } from "../gpuInfo";
import { normalizeAmdRocmTarget } from "../gpuInfo";
import { getDefaultGemmaPresetForVramMode } from "./gemmaModelPresets";
import {
  resolveCodexReasoningEffort,
  resolveFluxBackend,
  resolveGemmaVramMode,
  resolveInpaintingModel,
  resolveKoharuInpaintingBackend,
  resolveModelProvider,
  resolveNonEmptyString,
  resolveOcrDevice,
  resolveOcrGpuBackend,
  resolveOcrGpuCudaTag,
  resolveOcrPipeline,
  resolveOcrQualityMode,
  resolveOptionalString,
} from "./appSettingsResolvers";
import {
  resolveHardwareDefaults,
  type HardwareDefaults,
} from "./hardwareDefaults";
import { resolveLlamaRuntimeProfile } from "./llamaRuntimeProfile";
import { DEFAULT_UI_LOCALE, normalizeUiLocale } from "../../shared/uiLocales";
import {
  normalizeComputeGpuIndex,
  normalizeGraphicsGpuPreference,
} from "../../shared/gpuSettings";
import { resolveDefaultRemoteSettings } from "./appSettingsRemoteDefaults";

export function resolveDefaultAppSettings(
  env: NodeJS.ProcessEnv = process.env,
  detectedGpu?: number | DetectedGpuInfo | null,
): AppSettings {
  const pipeline = resolveOcrPipeline(
    env.MANGA_TRANSLATOR_OCR_PIPELINE,
    "hayai",
  );
  const hardwareDefaults = resolveHardwareDefaults(detectedGpu, pipeline);
  const modelProvider = resolveModelProvider(
    env.MANGA_TRANSLATOR_MODEL_PROVIDER,
    hardwareDefaults.modelProvider,
  );
  const gemma = resolveDefaultGemmaSettings(env, hardwareDefaults, detectedGpu);
  const codex = resolveDefaultCodexSettings(env);
  const { api, internetResearch, generationLimits, activeLimits } =
    resolveDefaultRemoteSettings(env, modelProvider, codex);
  return {
    modelProvider,
    hardware: resolveDefaultHardwareGpuSettings(env),
    translation: resolveDefaultTranslationLanguageSettings(env),
    gemma,
    codex,
    claude: { model: "default", effort: "high" },
    imageReview: {
      provider: "codex",
      claude: { model: "default", effort: "high" },
    },
    internetResearch: {
      ...internetResearch,
      claude: { model: "default", effort: "high" },
    },
    api,
    ocr: resolveDefaultOcrSettings(env, hardwareDefaults, pipeline),
    ui: resolveDefaultUiSettings(env),
    ideogramLettering: resolveIdeogramLetteringSettings(),
    inpainting: resolveDefaultInpaintingSettings(
      env,
      hardwareDefaults,
      typeof detectedGpu === "object" ? detectedGpu : null,
    ),
    blockFormatDefaults: {
      ...DEFAULT_BLOCK_FORMAT_DEFAULTS,
      wordBreak: "keep-all-overflow",
    },
    blockStylePresets: [],
    blockStylePresetGroups: [],
    keybindings: {},
    generationLimits,
    maxTokens: activeLimits.maxTokens,
    ctx: activeLimits.contextTokens,
  };
}

function resolveDefaultHardwareGpuSettings(
  env: NodeJS.ProcessEnv,
): NonNullable<AppSettings["hardware"]> {
  const computeGpuIndex = normalizeComputeGpuIndex(
    env.MANGA_TRANSLATOR_COMPUTE_GPU_INDEX ?? env.MGT_COMPUTE_GPU_INDEX,
  );
  return {
    graphicsGpuPreference: normalizeGraphicsGpuPreference(
      env.MANGA_TRANSLATOR_GRAPHICS_GPU_PREFERENCE ??
        env.MGT_GRAPHICS_GPU_PREFERENCE,
    ),
    ...(computeGpuIndex === undefined ? {} : { computeGpuIndex }),
  };
}

function resolveDefaultTranslationLanguageSettings(
  env: NodeJS.ProcessEnv,
): NonNullable<AppSettings["translation"]> {
  return {
    sourceLanguage: normalizeSourceLanguageCode(
      env.MANGA_TRANSLATOR_SOURCE_LANGUAGE,
      DEFAULT_SOURCE_LANGUAGE,
    ),
    targetLanguage: normalizeLanguageCode(
      env.MANGA_TRANSLATOR_TARGET_LANGUAGE,
      DEFAULT_TARGET_LANGUAGE,
    ),
  };
}

function resolveDefaultGemmaSettings(
  env: NodeJS.ProcessEnv,
  hardwareDefaults: HardwareDefaults,
  detectedGpu?: number | DetectedGpuInfo | null,
): AppSettings["gemma"] {
  const vramMode = resolveGemmaVramMode(
    env.MANGA_TRANSLATOR_GEMMA_VRAM_MODE,
    hardwareDefaults.gemmaVramMode,
  );
  const defaultGemmaPreset = getDefaultGemmaPresetForVramMode(vramMode);
  const llamaRuntimeProfile = resolveLlamaRuntimeProfile(
    env,
    hardwareDefaults.llamaRuntimeProfile,
  );
  const llamaRocmTarget =
    normalizeAmdRocmTarget(
      env.MANGA_TRANSLATOR_AMD_ROCM_TARGET ?? env.MANGA_TRANSLATOR_AMD_GFX_ARCH,
    ) ?? hardwareDefaults.llamaRocmTarget;
  const memoryDefaults = resolveDefaultGemmaVramSettings({
    detectedGpu,
    llamaRuntimeProfile,
    vramMode,
  });
  return {
    modelSource: DEFAULT_MODEL_SOURCE,
    modelRepo: resolveNonEmptyString(
      env.MANGA_TRANSLATOR_MODEL_HF,
      defaultGemmaPreset.modelRepo,
    ),
    modelFile: resolveNonEmptyString(
      env.LLAMA_ARG_HF_FILE,
      defaultGemmaPreset.modelFile,
    ),
    mmprojRepo:
      resolveOptionalString(env.MANGA_TRANSLATOR_MMPROJ_HF) ??
      defaultGemmaPreset.mmprojRepo,
    mmprojFile:
      resolveOptionalString(env.LLAMA_ARG_MMPROJ_FILE) ??
      defaultGemmaPreset.mmprojFile,
    vramMode,
    ...memoryDefaults,
    ...DEFAULT_GEMMA_SAMPLING,
    llamaRuntimeProfile,
    ...(llamaRocmTarget ? { llamaRocmTarget } : {}),
    ...(resolveUnsafeUnifiedMemoryOverride(
      env.MANGA_TRANSLATOR_MAC_ALPHA_ALLOW_UNSAFE_UNIFIED_MEMORY ??
        env.MGT_MAC_ALPHA_ALLOW_UNSAFE_UNIFIED_MEMORY,
    )
      ? { allowUnsafeUnifiedMemory: true }
      : {}),
  };
}

// eslint-disable-next-line complexity -- GPU vendor, capacity, Metal unified memory, and model tier determine one conservative default tuple
function resolveDefaultGemmaVramSettings({
  detectedGpu,
  llamaRuntimeProfile,
  vramMode,
}: {
  detectedGpu?: number | DetectedGpuInfo | null;
  llamaRuntimeProfile: AppSettings["gemma"]["llamaRuntimeProfile"];
  vramMode: AppSettings["gemma"]["vramMode"];
}): Pick<AppSettings["gemma"], "fitTargetMb" | "mmprojOffload"> {
  const fitTargetMb =
    vramMode === "minimum12b" ? 512 : vramMode === "full31b" ? 1536 : 1024;
  const gpuMemoryMb =
    typeof detectedGpu === "number"
      ? detectedGpu
      : detectedGpu?.vendor === "apple"
        ? null
        : detectedGpu?.memoryMb;
  if (
    typeof gpuMemoryMb === "number" &&
    Number.isFinite(gpuMemoryMb) &&
    gpuMemoryMb > 0 &&
    gpuMemoryMb <= 8 * 1024 &&
    vramMode !== "lowVram26b"
  ) {
    return { fitTargetMb, mmprojOffload: false };
  }
  // Preserve the existing conservative Metal headroom. Apple Silicon uses
  // unified memory, so the dedicated-VRAM 8 GiB rule does not apply to it.
  if (llamaRuntimeProfile === "metal" && vramMode !== "full31b") {
    return { fitTargetMb: 4096, mmprojOffload: true };
  }
  return { fitTargetMb, mmprojOffload: true };
}

function resolveUnsafeUnifiedMemoryOverride(value: unknown): boolean {
  return ["1", "true", "yes", "y", "on"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
}

function resolveDefaultCodexSettings(
  env: NodeJS.ProcessEnv,
): AppSettings["codex"] {
  return {
    imageReasoningEffort: "low",
    imageModel: "gpt-6-astra",
    imageGenerationModel: "gpt-image-2.6-flare",
    model: resolveNonEmptyString(
      env.MANGA_TRANSLATOR_CODEX_MODEL,
      DEFAULT_CODEX_MODEL,
    ),
    reasoningEffort: resolveCodexReasoningEffort(
      env.MANGA_TRANSLATOR_CODEX_REASONING_EFFORT,
      DEFAULT_CODEX_REASONING_EFFORT,
    ),
  };
}

function resolveDefaultOcrSettings(
  env: NodeJS.ProcessEnv,
  hardwareDefaults: HardwareDefaults,
  pipeline: OcrPipeline,
): AppSettings["ocr"] {
  const device = resolveOcrDevice(
    env.MANGA_TRANSLATOR_OCR_DEVICE,
    hardwareDefaults.ocrDevice,
  );
  return {
    hunyuan: { model: "f16", device: "auto" },
    pipeline,
    device,
    qualityMode: resolveOcrQualityMode(
      env.MANGA_TRANSLATOR_OCR_QUALITY_MODE ??
        (pipeline === "paddle-legacy"
          ? (env.MANGA_TRANSLATOR_PADDLEOCR_QUALITY_MODE ??
            env.MANGA_TRANSLATOR_PADDLEOCR_PRESET)
          : undefined),
      hardwareDefaults.ocrQualityMode,
    ),
    gpuBackend: resolveOcrGpuBackend(
      env.MANGA_TRANSLATOR_OCR_GPU_BACKEND,
      hardwareDefaults.ocrGpuBackend,
    ),
    gpuCudaTag: resolveOcrGpuCudaTag(
      env.MANGA_TRANSLATOR_OCR_GPU_CUDA_TAG ??
        (pipeline === "paddle-legacy"
          ? env.MANGA_TRANSLATOR_PADDLEOCR_CUDA_TAG
          : undefined) ??
        env.MANGA_TRANSLATOR_OCR_GPU_CUDA,
      hardwareDefaults.ocrGpuCudaTag,
    ),
  };
}

function resolveDefaultUiSettings(
  env: NodeJS.ProcessEnv,
): NonNullable<AppSettings["ui"]> {
  return {
    locale: normalizeUiLocale(
      env.MANGA_TRANSLATOR_UI_LOCALE,
      DEFAULT_UI_LOCALE,
    ),
    inpaintingGuideHidden: false,
    translationWorkflowDefault: "cumulative",
    cumulativeContextDetailDefault: "detailed",
    naturalTextLayoutDefault: false,
    autoFontMatchingDefault: false,
    aiFontSizeMatchingDefault: true,
    sfxAutoFontMatchingDefault: false,
    sfxInpaintAfterTranslationDefault: false,
    eraseOriginalWorkflowDefault: false,
    bubbleLayoutWorkflowDefault: true,
    codexErasureDefault: false,
    showPagePickerThumbnails: true,
    wheelZoomSensitivityPercent: 1,
    hayaiTranslationUi: "workflow",
    blockReadingSize: 15,
    checkUpdatesOnStartup: true,
    exportPreferences: { ...DEFAULT_EXPORT_PREFERENCES },
  };
}

function resolveDefaultInpaintingSettings(
  env: NodeJS.ProcessEnv,
  hardwareDefaults: HardwareDefaults,
  gpu?: DetectedGpuInfo | null,
): NonNullable<AppSettings["inpainting"]> {
  return {
    model: resolveInpaintingModel(
      env.MANGA_TRANSLATOR_INPAINTING_MODEL ?? env.MGT_INPAINTING_MODEL,
      resolveDefaultInpaintingModel(hardwareDefaults, gpu),
    ),
    fluxMode: hardwareDefaults.fluxMode,
    fluxBackend: resolveFluxBackend(
      env.MANGA_TRANSLATOR_FLUX_BACKEND ?? env.MGT_FLUX_BACKEND,
      hardwareDefaults.fluxBackend,
    ),
    koharuBackend: resolveKoharuInpaintingBackend(
      env.MANGA_TRANSLATOR_KOHARU_INPAINT_BACKEND ??
        env.MGT_KOHARU_INPAINT_BACKEND,
      "auto",
    ),
    ideogramQ4LowMemory: false,
    allowUnsafeLowMemoryFlux: false,
    bubbleLayoutAfterInpainting: false,
    bubbleLayoutPaddingRatio: DEFAULT_BUBBLE_LAYOUT_PADDING_RATIO,
  };
}

function resolveDefaultInpaintingModel(
  hardwareDefaults: HardwareDefaults,
  gpu?: DetectedGpuInfo | null,
) {
  return (
    hardwareDefaults.inpaintingModel ??
    (hardwareDefaults.fluxBackend === "cpu-native"
      ? "aot-inpainting"
      : gpu?.vendor === "apple" &&
          (gpu.unifiedMemoryMb ?? gpu.memoryMb ?? 0) < 16 * 1024
        ? "lama-manga"
        : gpu?.supportsQwenMetal === false
          ? "flux-klein"
          : undefined)
  );
}
