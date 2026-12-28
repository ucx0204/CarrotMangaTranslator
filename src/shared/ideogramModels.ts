export const IDEOGRAM_MODELS = ["ideogram-4.6-q8", "ideogram-4.6-q4"] as const;
export type IdeogramModel = (typeof IDEOGRAM_MODELS)[number];
export const DEFAULT_IDEOGRAM_MODEL = "ideogram-4.6-q4";
export type IdeogramLetteringSettings = {
  model: IdeogramModel;
  q4LowMemory: boolean;
};

/** Only model files and consent are shared with the eraser. */
export function resolveIdeogramLetteringSettings(
  value?: { model?: unknown; q4LowMemory?: unknown } | null,
): IdeogramLetteringSettings {
  return {
    model: isIdeogramModel(value?.model) ? value.model : DEFAULT_IDEOGRAM_MODEL,
    q4LowMemory:
      value?.model === DEFAULT_IDEOGRAM_MODEL && value.q4LowMemory === true,
  };
}

export type IdeogramVariant = "q8" | "q4";

export function isIdeogramModel(value: unknown): value is IdeogramModel {
  return IDEOGRAM_MODELS.some((model) => model === value);
}

export function ideogramVariant(model: IdeogramModel): IdeogramVariant {
  switch (model) {
    case "ideogram-4.6-q8":
      return "q8";
    case "ideogram-4.6-q4":
      return "q4";
    default:
      throw new Error("지원하지 않는 Ideogram 모델입니다.");
  }
}
