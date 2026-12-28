import { z } from "zod";
import {
  DEFAULT_IDEOGRAM_MODEL,
  IDEOGRAM_MODELS,
  type IdeogramModel,
} from "./ideogramModels";

export const ideogramGuideStyle = z
  .enum(["current", "myeongjo-bold"])
  .optional();
export const ideogramSeed = z.number().int().min(0).max(2_147_483_647);

/** The guide and Q8 use no Q4 memory switch, including an explicit false. */
export function hasValidIdeogramMemoryOption(request: {
  variant: IdeogramModel | "guide";
  q4LowMemory?: boolean;
}) {
  return (
    !Object.hasOwn(request, "q4LowMemory") ||
    (request.variant === DEFAULT_IDEOGRAM_MODEL &&
      request.q4LowMemory !== undefined)
  );
}

export const IdeogramLetteringSettingsSchema = z
  .strictObject({
    model: z.enum(IDEOGRAM_MODELS),
    q4LowMemory: z.boolean(),
  })
  .refine(
    ({ model, q4LowMemory }) =>
      !q4LowMemory || model === DEFAULT_IDEOGRAM_MODEL,
  );

/** An automatic SFX run must generate real lettering. A guide is preview-only. */
export const SoundEffectIdeogramOptionsSchema = z
  .strictObject({
    variant: z.enum(IDEOGRAM_MODELS),
    q4LowMemory: z.boolean().optional(),
    guideStyle: ideogramGuideStyle,
    seed: ideogramSeed,
  })
  .refine(hasValidIdeogramMemoryOption);
