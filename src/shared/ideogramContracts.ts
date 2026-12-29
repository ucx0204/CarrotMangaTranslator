import { z } from "zod";
import { generatedLettering } from "./blockFormatValueSchemas";
import { IDEOGRAM_MODELS } from "./ideogramModels";
import {
  hasValidIdeogramMemoryOption,
  ideogramGuideStyle,
  ideogramSeed,
} from "./ideogramGenerationSchemas";
import type {
  ApproveIdeogramLetteringRequest,
  ApprovedIdeogramLettering,
  CancelIdeogramLetteringRequest,
  CommitIdeogramLetteringRequest,
  IdeogramLetteringPreview,
  IdeogramLetteringRequest,
} from "./ideogramLettering";
import type { InpaintingRetouchResult } from "./inpaintingTypes";
import { PageJobTargetSnapshotSchema } from "./ipcJobSchemas";
import { TranslationBlockObjectSchema, uuid } from "./ipcSchemaPrimitives";
import { MAX_BLOCKS_PER_PAGE } from "./pageLimits";

export type IdeogramLetteringProgress = {
  requestId: string;
  phase: "preparing" | "erasing" | "downloading" | "waiting" | "rendering";
  gpuWaitReason?: "memory" | "inference" | "telemetry";
  completed?: number;
  total?: number;
  progressPercent?: number;
  progressBytes?: number;
  progressTotalBytes?: number;
};

export type IdeogramApi = {
  previewIdeogramLettering: (
    request: IdeogramLetteringRequest,
  ) => Promise<IdeogramLetteringPreview>;
  approveIdeogramLettering: (
    request: ApproveIdeogramLetteringRequest,
  ) => Promise<ApprovedIdeogramLettering>;
  commitIdeogramLettering: (
    request: CommitIdeogramLetteringRequest,
  ) => Promise<InpaintingRetouchResult>;
  cancelIdeogramLettering: (
    request: CancelIdeogramLetteringRequest,
  ) => Promise<void>;
  onIdeogramLetteringProgress: (
    callback: (event: IdeogramLetteringProgress) => void,
  ) => () => void;
};

const blockId = TranslationBlockObjectSchema.shape.id;
const { dataUrl, sourceText, translatedText } = generatedLettering.shape;
const target = PageJobTargetSnapshotSchema;
const uniqueBlocks = (entries: { blockId: string }[]) =>
  new Set(entries.map((entry) => entry.blockId)).size === entries.length;

export const CancelIdeogramLetteringSchema = z.strictObject({
  requestId: uuid,
  retryId: uuid.optional(),
});
export const CommitIdeogramLetteringSchema = z.strictObject({
  requestId: uuid,
  target,
  blockIds: z
    .array(blockId)
    .min(1)
    .max(MAX_BLOCKS_PER_PAGE)
    .refine((ids) => new Set(ids).size === ids.length),
});
const letteringInput = CommitIdeogramLetteringSchema.extend({
  variant: z.enum(["guide", ...IDEOGRAM_MODELS]),
  guideStyle: ideogramGuideStyle,
  matchOriginal: z.boolean().optional(),
  eraseOriginal: z.boolean().optional(),
  seed: ideogramSeed,
});

export const IdeogramLetteringRequestSchema = letteringInput
  .extend({ q4LowMemory: z.boolean().optional() })
  .refine(hasValidIdeogramMemoryOption);

const candidate = z.strictObject({
  blockId,
  sourceText,
  translatedText,
  guide: dataUrl.optional(),
  generated: dataUrl.optional(),
  erased: z
    .strictObject({
      rect: z.strictObject({
        x: z.number().int().nonnegative(),
        y: z.number().int().nonnegative(),
        w: z.number().int().positive(),
        h: z.number().int().positive(),
      }),
      dataUrl,
    })
    .optional(),
  retrySeed: ideogramSeed.optional(),
  hollow: z.boolean().optional(),
  issue: z
    .enum([
      "blocked",
      "empty",
      "guide",
      "generation",
      "matte",
      "edge",
      "coverage",
      "storage",
    ])
    .optional(),
});

export const IdeogramLetteringPreviewSchema = letteringInput
  .extend({
    items: z
      .array(candidate)
      .min(1)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(uniqueBlocks),
  })
  .refine(({ blockIds, items, variant }) => {
    const ids = new Set(blockIds);
    return (
      ids.size === items.length &&
      items.every(
        (item) =>
          ids.has(item.blockId) &&
          (item.generated
            ? variant !== "guide" &&
              item.guide &&
              !item.issue &&
              (item.retrySeed === undefined || item.hollow === undefined)
            : item.retrySeed === undefined && item.hollow === undefined),
      )
    );
  });

export const ApproveIdeogramLetteringSchema = z.strictObject({
  requestId: uuid,
  holdId: uuid.optional(),
  retryId: uuid.optional(),
  target,
  selections: z
    .array(
      z.strictObject({
        blockId,
        choice: z.enum(["guide", "generated"]),
      }),
    )
    .min(1)
    .max(MAX_BLOCKS_PER_PAGE)
    .refine(uniqueBlocks),
});

export const ApprovedIdeogramLetteringSchema = z.strictObject({
  target,
  patches: z
    .array(z.strictObject({ blockId, generatedLettering }))
    .min(1)
    .max(MAX_BLOCKS_PER_PAGE)
    .refine(uniqueBlocks),
});
