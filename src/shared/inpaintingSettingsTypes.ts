import { IDEOGRAM_MODELS, isIdeogramModel } from "./ideogramModels";

export type FluxMode = "normal" | "light";

export type FluxBackend =
  | "cuda-native"
  | "cuda-sm75-experimental"
  | "rocm-native"
  | "vulkan-native"
  | "zluda-native"
  | "metal-native"
  | "cpu-native";

export function isIdeogramCudaBackend(
  backend: FluxBackend | undefined,
): boolean {
  return (
    backend === undefined ||
    backend === "cuda-native" ||
    backend === "cuda-sm75-experimental"
  );
}

export const DEFAULT_INPAINTING_MODEL = "qwen-image-2.1" as const;

export const INPAINTING_MODELS = [
  "flux-klein",
  "lama-manga",
  "aot-inpainting",
  "qwen-image-2.1",
  ...IDEOGRAM_MODELS,
] as const;

export type InpaintingModel = (typeof INPAINTING_MODELS)[number];
export type KoharuInpaintingModel = Extract<
  InpaintingModel,
  "lama-manga" | "aot-inpainting"
>;

export function usesRegionInpainting(
  model: InpaintingModel | "codex" | undefined,
): boolean {
  return model === "flux-klein" || usesTypographyInpainting(model);
}

/** Request the contextual print masks shared by the source-resolution editors. */
export function usesTypographyInpainting(
  model: InpaintingModel | "codex" | undefined,
): boolean {
  return model === "qwen-image-2.1" || isIdeogramModel(model);
}

export type KoharuInpaintingBackend =
  | "auto"
  | "cuda-native"
  | "rocm-native"
  | "zluda-native"
  | "metal-native"
  | "cpu";
