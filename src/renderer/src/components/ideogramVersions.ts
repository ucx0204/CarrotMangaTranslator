import {
  DEFAULT_IDEOGRAM_MODEL,
  ideogramVariant,
  type IdeogramModel,
} from "../../../shared/ideogramModels";

export const DEFAULT_IDEOGRAM_SEED = 42;

/** The two Q4 versions share the same model files and consent record. */
export function ideogramVersion(model: IdeogramModel, lowMemory: boolean) {
  return lowMemory && model === DEFAULT_IDEOGRAM_MODEL
    ? "lowMemory"
    : ideogramVariant(model);
}
