import type { SoundEffectIdeogramOptions } from "../../../shared/analysisTypes";
import { DEFAULT_IDEOGRAM_MODEL } from "../../../shared/ideogramModels";
import { isIdeogramCudaBackend } from "../../../shared/inpaintingSettingsTypes";
import type { AppSettings } from "../../../shared/settingsTypes";

export type ImageTranslationChoices = {
  output: "text" | "image";
  generator?: "codex" | "ideogram";
  eraseOriginal: boolean;
  invertColors?: boolean;
  eraseEngine?: "default" | "codex";
};

export const DEFAULT_IDEOGRAM_SEED = 42;

export function supportsIdeogramQ4LowMemory(
  settings: AppSettings | null,
  backend = settings?.inpainting?.fluxBackend,
): boolean {
  return (
    settings?.runtimeHardware?.gpuVendor === "nvidia" &&
    isIdeogramCudaBackend(backend)
  );
}

export function letteringOptions(
  settings: AppSettings | null | undefined,
  lowMemory = supportsIdeogramQ4LowMemory(settings ?? null) &&
    settings?.ideogramLettering?.q4LowMemory === true,
): SoundEffectIdeogramOptions {
  const model = settings?.ideogramLettering?.model ?? DEFAULT_IDEOGRAM_MODEL;
  return {
    variant: model,
    ...(model === DEFAULT_IDEOGRAM_MODEL ? { q4LowMemory: lowMemory } : {}),
    seed: DEFAULT_IDEOGRAM_SEED,
    guideStyle: "current",
  };
}
