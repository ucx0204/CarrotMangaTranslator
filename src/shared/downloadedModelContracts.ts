import { z } from "zod";
import { filePath } from "./ipcSchemaPrimitives";

export const localModelPickResultSchema = z
  .object({ modelPath: filePath, detectedMmprojPath: filePath.optional() })
  .strict();

export const modelId = z.string().regex(/^[0-9a-f]{64}$/);
const model = z
  .object({
    id: modelId,
    name: z.string().min(1).max(512),
    role: z.enum([
      "translation",
      "vision",
      "speed",
      "ocr",
      "detection",
      "layout",
      "erase",
      "eraseText",
      "eraseSharedInstructions",
      "eraseLettering",
      "eraseLetteringDecoder",
      "eraseVision",
      "eraseDecoder",
      "eraseControl",
      "eraseDetection",
      "font",
      "glyph",
      "unknown",
    ]),
    path: filePath,
    source: z.string().min(1).max(1024).optional(),
    bytes: z.number().int().nonnegative(),
    legacy: z.boolean(),
    availableInPreset: z.boolean().optional(),
    selected: z.boolean(),
    research: z.boolean().optional(),
    translation: z.boolean().optional(),
    protection: z
      .enum(["shared", "custom", "unverified", "download", "required"])
      .optional(),
  })
  .strict();

export const inventory = z
  .object({
    items: z.array(model),
    busy: z.boolean(),
    incomplete: z.boolean(),
  })
  .strict();

export const removal = z
  .object({
    ids: z
      .array(modelId)
      .min(1)
      .max(256)
      .refine((ids) => new Set(ids).size === ids.length),
    confirmed: z.literal(true),
  })
  .strict();

export const result = z
  .object({
    removed: z.array(modelId),
    failures: z.array(
      z
        .object({
          id: modelId,
          reason: z.enum([
            "busy",
            "changed",
            "verification",
            "access",
            "metadata",
            "cancelled",
          ]),
        })
        .strict(),
    ),
  })
  .strict();

export type DownloadedModel = z.infer<typeof model>;
export type DownloadedModelInventory = z.infer<typeof inventory>;
export type RemoveDownloadedModels = z.infer<typeof removal>;
export type ModelRemovalResult = z.infer<typeof result>;
