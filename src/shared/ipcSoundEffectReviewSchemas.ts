import { MAX_BLOCKS_PER_PAGE } from "./pageLimits";
import { z } from "zod";
import { BBoxSchema, uuid } from "./ipcSchemaPrimitives";
import {
  LEGACY_SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
  LEGACY_SOUND_EFFECT_REVIEW_V2_CONTRACT_VERSION,
  SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
  MAX_SOUND_EFFECT_SOURCE_DETECTIONS,
  normalizeSoundEffectReview,
} from "./soundEffectReview";

const SoundEffectReviewRegionSchema = z
  .object({
    id: z.string().min(1).max(80),
    bbox: BBoxSchema,
    detectorConfidence: z.number().finite().min(0).max(1),
    recognizedText: z.string().max(2000).optional(),
    sourceDetectionIds: z
      .array(z.string().min(1).max(80))
      .max(MAX_SOUND_EFFECT_SOURCE_DETECTIONS)
      .optional(),
  })
  .strict();

const LegacyDismissedSoundEffectRegionIdsSchema = z
  .array(z.string().min(1).max(80))
  .max(MAX_BLOCKS_PER_PAGE)
  .refine((ids) => new Set(ids).size === ids.length)
  .optional();

const SoundEffectReviewV1Schema = z
  .object({
    contractVersion: z.literal(LEGACY_SOUND_EFFECT_REVIEW_CONTRACT_VERSION),
    producer: z.enum(["hayai-regions-v1", "hunyuan-regions-v1"]),
    regions: z.array(SoundEffectReviewRegionSchema).max(MAX_BLOCKS_PER_PAGE),
    dismissedRegionIds: LegacyDismissedSoundEffectRegionIdsSchema,
  })
  .strict();

const SoundEffectReviewV2Schema = z
  .object({
    contractVersion: z.literal(LEGACY_SOUND_EFFECT_REVIEW_V2_CONTRACT_VERSION),
    producer: z.enum(["hayai-regions-v1", "hunyuan-regions-v1"]),
    regions: z.array(SoundEffectReviewRegionSchema).max(MAX_BLOCKS_PER_PAGE),
    resolvedRegions: z
      .array(
        z
          .object({
            regionId: z.string().min(1).max(80),
            blockId: z.string().min(1).max(200),
            resolvedAt: z.string().datetime(),
          })
          .strict(),
      )
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.regionId)).size ===
          entries.length,
      ),
    dismissedRegionIds: LegacyDismissedSoundEffectRegionIdsSchema,
  })
  .strict();

const SoundEffectReviewRegionOverrideSchema = z
  .object({
    regionId: z.string().min(1).max(80),
    bbox: BBoxSchema,
    updatedAt: z.string().datetime(),
  })
  .strict();

const ManualSoundEffectReviewRegionSchema = z
  .object({
    id: z.string().min(1).max(80),
    bbox: BBoxSchema,
    detectorConfidence: z.literal(1),
    createdAt: z.string().datetime(),
  })
  .strict();

const SoundEffectReviewV3Schema = z
  .object({
    contractVersion: z.literal(SOUND_EFFECT_REVIEW_CONTRACT_VERSION),
    producer: z.enum(["hayai-regions-v1", "hunyuan-regions-v1"]),
    regions: z.array(SoundEffectReviewRegionSchema).max(MAX_BLOCKS_PER_PAGE),
    regionOverrides: z
      .array(SoundEffectReviewRegionOverrideSchema)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.regionId)).size ===
          entries.length,
      ),
    manualRegions: z
      .array(ManualSoundEffectReviewRegionSchema)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.id)).size === entries.length,
      ),
    resolvedRegions: SoundEffectReviewV2Schema.shape.resolvedRegions,
    dismissedRegionIds: LegacyDismissedSoundEffectRegionIdsSchema,
  })
  .strict();

export const SoundEffectReviewSchema = z
  .union([
    SoundEffectReviewV3Schema,
    SoundEffectReviewV2Schema,
    SoundEffectReviewV1Schema,
  ])
  .transform(normalizeSoundEffectReview);

export const DismissSoundEffectReviewRegionRequestSchema = z
  .object({
    chapterId: uuid,
    pageId: uuid,
    regionId: z.string().min(1).max(80),
  })
  .strict();

const SoundEffectReviewDraftRegionSchema = z
  .object({
    regionId: z.string().min(1).max(80),
    bbox: BBoxSchema,
  })
  .strict();

export const PrepareSoundEffectTranslationPageSchema = z
  .object({
    pageId: uuid,
    pageRevision: z.string().regex(/^page-v1:[0-9a-f]{16}$/),
    includedRegionIds: z
      .array(z.string().min(1).max(80))
      .max(MAX_BLOCKS_PER_PAGE)
      .refine((ids) => new Set(ids).size === ids.length),
    excludedRegionIds: z
      .array(z.string().min(1).max(80))
      .max(MAX_BLOCKS_PER_PAGE)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    editedRegions: z
      .array(SoundEffectReviewDraftRegionSchema)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.regionId)).size ===
          entries.length,
      ),
    addedRegions: z
      .array(SoundEffectReviewDraftRegionSchema)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.regionId)).size ===
          entries.length,
      ),
    dismissedRegionIds: z
      .array(z.string().min(1).max(80))
      .max(MAX_BLOCKS_PER_PAGE)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();

export const PrepareSoundEffectTranslationRequestSchema = z
  .object({
    chapterId: uuid,
    pages: z
      .array(PrepareSoundEffectTranslationPageSchema)
      .min(1)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (pages) =>
          new Set(pages.map((page) => page.pageId)).size === pages.length,
      ),
  })
  .strict();

export const RestoreSoundEffectReviewRequestSchema = z
  .object({
    chapterId: uuid,
    pages: z
      .array(
        z
          .object({
            pageId: uuid,
            pageRevision:
              PrepareSoundEffectTranslationPageSchema.shape.pageRevision,
            regionIds:
              PrepareSoundEffectTranslationPageSchema.shape.includedRegionIds.refine(
                (ids) => ids.length > 0,
              ),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_BLOCKS_PER_PAGE)
      .refine(
        (pages) =>
          new Set(pages.map((page) => page.pageId)).size === pages.length,
      ),
  })
  .strict();

const confirmedSoundText = z.string().max(8000).trim().min(1);
export const SaveSoundEffectTextRequestSchema =
  DismissSoundEffectReviewRegionRequestSchema.extend({
    pageRevision: PrepareSoundEffectTranslationPageSchema.shape.pageRevision,
    sourceText: confirmedSoundText,
    translatedText: confirmedSoundText,
    edit: z
      .object({
        kind: z.enum(["add", "adjust"]),
        bbox: BBoxSchema,
      })
      .strict()
      .optional(),
  }).strict();
export type SaveSoundEffectTextRequest = z.infer<
  typeof SaveSoundEffectTextRequestSchema
>;
