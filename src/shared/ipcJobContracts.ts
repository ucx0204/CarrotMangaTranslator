import * as pageEdit from "./ipcRetouchContracts";
import {
  RegionBatchOutcomesSchema,
  SoundEffectImageRecoverySchema,
} from "./ipcJobSchemas";
import { imageRedactionIpcContracts } from "./ipcImageRedactionContracts";
import { translationReviewIpcContracts } from "./ipcTranslationReviewContracts";
import { z } from "zod";
import { MAX_ID_LIST_LENGTH, uuid } from "./ipcSchemaPrimitives";
import { MAX_PAGE_EXPORT_PAGES } from "./pageExportLimits";
import type {
  RegionAnalysisRequest,
  RegionBatchRequest,
  RegionBatchResult,
  RegionAnalysisResult,
  StartAnalysisRequest,
  StartAnalysisResult,
  StartSoundEffectTranslationRequest,
  StartSoundEffectTranslationResult,
  SoundEffectImageRecovery,
} from "./analysisTypes";
import type {
  ApplyInpaintingHistoryTransactionRequest,
  ApplyInpaintingHistoryTransactionResult,
  InpaintingColorSampleRequest,
  InpaintingColorSampleResult,
  InpaintingRetouchRequest,
  InpaintingRetouchResult,
  InpaintingRevertRequest,
  InpaintingRevertResult,
  ReleaseInpaintingHistoryTransactionsRequest,
  ReleaseInpaintingHistoryTransactionsResult,
  SetPageInpaintingResultRequest,
  SetPageInpaintingResultResult,
  StartInpaintingRequest,
  StartInpaintingResult,
} from "./inpaintingTypes";
import type {
  FinishPageTimingSessionRequest,
  FinishPageTimingSessionResult,
} from "./pageProcessingTiming";
import {
  PAGE_IMAGE_EXPORT_PREFLIGHT_ISSUE_CODES,
  type PageImageExportPreflightResult,
  type PageImageExportRequest,
  type PageImageExportResult,
  type PageExportSelectionRequest,
  type PagePsdExportRequest,
} from "./pageImageExportTypes";
import {
  ApplyInpaintingHistoryTransactionRequestSchema,
  ChapterSnapshotSchema,
  InpaintingColorSampleRequestSchema,
  InpaintingRetouchRequestSchema,
  InpaintingRevertRequestSchema,
  PageImageExportRequestSchema,
  PageImageExportPreflightRequestSchema,
  PagePsdExportRequestSchema,
  RegionAnalysisRequestSchema,
  RegionBatchRequestSchema,
  ReleaseInpaintingHistoryTransactionsRequestSchema,
  SetPageInpaintingResultRequestSchema,
  StartAnalysisRequestSchema,
  StartSoundEffectTranslationRequestSchema,
  StartInpaintingRequestSchema,
} from "./ipcSchemas";
import { FinishPageTimingSessionRequestSchema } from "./ipcPageTimingSchemas";
import {
  analysisResultStatusSchema,
  defineIpcContract,
  diagnosticString,
  localPathResult,
  MAX_BLOCKS_PER_RESULT,
  MAX_WARNINGS,
  nonNegativeInteger,
  stringArg,
} from "./ipcContractCore";

const inpaintingHistoryReferenceSchema = z.strictObject({
  transactionId: uuid,
  targets: z
    .array(z.object({ chapterId: stringArg, pageId: stringArg }).strict())
    .max(MAX_ID_LIST_LENGTH)
    .optional(),
});

const startAnalysisResultSchema = z.strictObject({
  status: analysisResultStatusSchema,
  failureScope: z.literal("page").optional(),
  chapter: ChapterSnapshotSchema.optional(),
  warnings: z.array(diagnosticString).max(MAX_WARNINGS).optional(),
  error: diagnosticString.optional(),
  failureGuidance: z
    .enum([
      "increase-max-output-tokens",
      "increase-work-context-budget",
      "increase-context-length",
    ])
    .optional(),
});
const regionAnalysisResultSchema = startAnalysisResultSchema
  .extend({
    status: z.enum(["completed", "partial", "cancelled", "failed"]),
    history: inpaintingHistoryReferenceSchema.optional(),
    pageId: stringArg.optional(),
    blockIds: z
      .array(z.string().min(1).max(200))
      .max(MAX_BLOCKS_PER_RESULT)
      .optional(),
  })
  .strict();
const startSoundEffectTranslationResultSchema = z.strictObject({
  status: z.enum(["completed", "partial", "cancelled", "failed"]),
  chapter: ChapterSnapshotSchema.optional(),
  createdBlocksByPage: z
    .array(
      z
        .object({
          pageId: stringArg,
          blockIds: z
            .array(z.string().min(1).max(200))
            .max(MAX_BLOCKS_PER_RESULT),
        })
        .strict(),
    )
    .max(MAX_ID_LIST_LENGTH),
  translatedRegionCount: nonNegativeInteger,
  remainingRegionCount: nonNegativeInteger,
  warnings: z.array(diagnosticString).max(MAX_WARNINGS).optional(),
  error: diagnosticString.optional(),
});
const inpaintingResultStatusSchema = z.enum([
  "completed",
  "partial",
  "cancelled",
  "failed",
]);
const startInpaintingResultSchema = z.strictObject({
  status: inpaintingResultStatusSchema,
  chapter: ChapterSnapshotSchema.optional(),
  chapters: z.array(ChapterSnapshotSchema).max(MAX_ID_LIST_LENGTH).optional(),
  pagesChanged: nonNegativeInteger.optional(),
  blocksErased: nonNegativeInteger.optional(),
  pagesIncomplete: nonNegativeInteger.optional(),
  blocksIncomplete: nonNegativeInteger.optional(),
  historyTransaction: inpaintingHistoryReferenceSchema.optional(),
  error: diagnosticString.optional(),
});
const inpaintingRetouchResultSchema = z.strictObject({
  chapter: ChapterSnapshotSchema,
  pageId: stringArg,
  historyTransaction: inpaintingHistoryReferenceSchema.optional(),
});
const inpaintingRevertResultSchema = z.strictObject({
  chapter: ChapterSnapshotSchema,
  pagesChanged: nonNegativeInteger,
  historyTransaction: inpaintingHistoryReferenceSchema.optional(),
});
const inpaintingColorSampleResultSchema = z
  .object({ color: z.string().min(1).max(40) })
  .strict();
const applyInpaintingHistoryTransactionResultSchema = z
  .object({
    transactionId: z.string().uuid(),
    direction: z.enum(["undo", "redo"]),
    chapters: z.array(ChapterSnapshotSchema).max(MAX_ID_LIST_LENGTH),
    pagesChanged: nonNegativeInteger,
    invalidated: z.boolean(),
  })
  .strict();
const releaseInpaintingHistoryTransactionsResultSchema = z
  .object({ released: nonNegativeInteger })
  .strict();
const pageImageExportResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("completed"),
      outputDir: localPathResult,
      pageCount: nonNegativeInteger,
      openError: diagnosticString.optional(),
    })
    .strict(),
  z.object({ status: z.literal("cancelled") }).strict(),
]);
const pageExportIssueSchema = z
  .object({
    code: z.enum(PAGE_IMAGE_EXPORT_PREFLIGHT_ISSUE_CODES),
    severity: z.enum(["warning", "info"]),
    chapterId: stringArg,
    chapterTitle: z.string().min(1).max(300),
    pageId: stringArg,
    pageName: z.string().min(1).max(300),
  })
  .strict();
const pageExportTargetSchema = z
  .object({
    chapterId: stringArg,
    pageId: stringArg,
    revision: z.string().regex(/^page-v1:[0-9a-f]{16}$/),
  })
  .strict();
const pageImageExportPreflightResultSchema = z
  .object({
    workTitle: z.string().min(1).max(300),
    chapterCount: nonNegativeInteger,
    pageCount: nonNegativeInteger,
    sampleRelativePath: z.string().min(1).max(800),
    outputPolicy: z.enum(["new-timestamped-folder", "fixed-folder"]),
    collisionPolicy: PageImageExportRequestSchema.shape.collisionPolicy,
    hasProtectedOutputNames: z.boolean().optional(),
    issues: z.array(pageExportIssueSchema).max(MAX_PAGE_EXPORT_PAGES * 4),
    targets: z.array(pageExportTargetSchema).max(MAX_PAGE_EXPORT_PAGES),
  })
  .strict();
const disposeInpaintingResultSchema = z
  .object({ disposed: z.boolean() })
  .strict();
const cancelJobResultSchema = z.object({ cancelled: z.boolean() }).strict();
const finishPageTimingSessionResultSchema = z
  .object({ updated: z.boolean() })
  .strict();

export const translationJobIpcContracts = {
  getSoundEffectImageRecovery: defineIpcContract<
    [string],
    SoundEffectImageRecovery | null
  >({
    apiKey: "getSoundEffectImageRecovery",
    channel: "job:get-sound-effect-image-recovery",
    args: z.tuple([uuid]),
    result: SoundEffectImageRecoverySchema,
  }),
  startAnalysis: defineIpcContract<[StartAnalysisRequest], StartAnalysisResult>(
    {
      apiKey: "startAnalysis",
      channel: "job:start-analysis",
      args: z.tuple([StartAnalysisRequestSchema]),
      result: startAnalysisResultSchema,
    },
  ),
  ...imageRedactionIpcContracts,
  ...translationReviewIpcContracts,
  translateRegions: defineIpcContract<[RegionBatchRequest], RegionBatchResult>({
    apiKey: "translateRegions",
    channel: "job:translate-regions",
    args: z.tuple([RegionBatchRequestSchema]),
    result: regionAnalysisResultSchema.extend({
      outcomes: RegionBatchOutcomesSchema.optional(),
    }),
  }),
  translateRegion: defineIpcContract<
    [RegionAnalysisRequest],
    RegionAnalysisResult
  >({
    apiKey: "translateRegion",
    channel: "job:translate-region",
    args: z.tuple([RegionAnalysisRequestSchema]),
    result: regionAnalysisResultSchema,
  }),
  startSoundEffectTranslation: defineIpcContract<
    [StartSoundEffectTranslationRequest],
    StartSoundEffectTranslationResult
  >({
    apiKey: "startSoundEffectTranslation",
    channel: "job:start-sound-effect-translation",
    args: z.tuple([StartSoundEffectTranslationRequestSchema]),
    result: startSoundEffectTranslationResultSchema,
  }),
} as const;

export const inpaintingIpcContracts = {
  ...pageEdit.ideogramIpcContracts,
  ...pageEdit.retouchIpcContracts,
  startInpainting: defineIpcContract<
    [StartInpaintingRequest],
    StartInpaintingResult
  >({
    apiKey: "startInpainting",
    channel: "job:start-inpainting",
    args: z.tuple([StartInpaintingRequestSchema]),
    result: startInpaintingResultSchema,
  }),
  applyInpaintingRetouch: defineIpcContract<
    [InpaintingRetouchRequest],
    InpaintingRetouchResult
  >({
    apiKey: "applyInpaintingRetouch",
    channel: "inpainting:apply-retouch",
    args: z.tuple([InpaintingRetouchRequestSchema]),
    result: inpaintingRetouchResultSchema,
  }),
  setPageInpaintingResult: defineIpcContract<
    [SetPageInpaintingResultRequest],
    SetPageInpaintingResultResult
  >({
    apiKey: "setPageInpaintingResult",
    channel: "inpainting:set-page-result",
    args: z.tuple([SetPageInpaintingResultRequestSchema]),
    result: inpaintingRetouchResultSchema,
  }),
  revertInpainting: defineIpcContract<
    [InpaintingRevertRequest],
    InpaintingRevertResult
  >({
    apiKey: "revertInpainting",
    channel: "inpainting:revert",
    args: z.tuple([InpaintingRevertRequestSchema]),
    result: inpaintingRevertResultSchema,
  }),
  applyInpaintingHistoryTransaction: defineIpcContract<
    [ApplyInpaintingHistoryTransactionRequest],
    ApplyInpaintingHistoryTransactionResult
  >({
    apiKey: "applyInpaintingHistoryTransaction",
    channel: "inpainting:apply-history-transaction",
    args: z.tuple([ApplyInpaintingHistoryTransactionRequestSchema]),
    result: applyInpaintingHistoryTransactionResultSchema,
  }),
  releaseInpaintingHistoryTransactions: defineIpcContract<
    [ReleaseInpaintingHistoryTransactionsRequest],
    ReleaseInpaintingHistoryTransactionsResult
  >({
    apiKey: "releaseInpaintingHistoryTransactions",
    channel: "inpainting:release-history-transactions",
    args: z.tuple([ReleaseInpaintingHistoryTransactionsRequestSchema]),
    result: releaseInpaintingHistoryTransactionsResultSchema,
  }),
  sampleInpaintingColor: defineIpcContract<
    [InpaintingColorSampleRequest],
    InpaintingColorSampleResult
  >({
    apiKey: "sampleInpaintingColor",
    channel: "inpainting:sample-color",
    args: z.tuple([InpaintingColorSampleRequestSchema]),
    result: inpaintingColorSampleResultSchema,
  }),
  disposeInpaintingEngine: defineIpcContract<[], { disposed: boolean }>({
    apiKey: "disposeInpaintingEngine",
    channel: "inpainting:dispose-engine",
    args: z.tuple([]),
    result: disposeInpaintingResultSchema,
  }),
} as const;

export const pageImageExportIpcContracts = {
  preflightPageImages: defineIpcContract<
    [PageExportSelectionRequest],
    PageImageExportPreflightResult
  >({
    apiKey: "preflightPageImages",
    channel: "page-images:preflight",
    args: z.tuple([PageImageExportPreflightRequestSchema]),
    result: pageImageExportPreflightResultSchema,
  }),
  exportPageImages: defineIpcContract<
    [PageImageExportRequest],
    PageImageExportResult | null
  >({
    apiKey: "exportPageImages",
    channel: "page-images:export",
    args: z.tuple([PageImageExportRequestSchema]),
    result: pageImageExportResultSchema.nullable(),
  }),
  exportPagePsd: defineIpcContract<
    [PagePsdExportRequest],
    PageImageExportResult | null
  >({
    apiKey: "exportPagePsd",
    channel: "page-images:export-psd",
    args: z.tuple([PagePsdExportRequestSchema]),
    result: pageImageExportResultSchema.nullable(),
  }),
} as const;

export const jobControlIpcContracts = {
  cancelJob: defineIpcContract<
    [request?: { reason?: "codex-disconnected"; jobId: string }],
    { cancelled: boolean }
  >({
    apiKey: "cancelJob",
    channel: "job:cancel",
    args: z.union([
      z.tuple([]),
      z.tuple([
        z
          .object({
            reason: z.literal("codex-disconnected").optional(),
            jobId: z.string().min(1).max(200),
          })
          .strict()
          .optional(),
      ]),
    ]),
    result: cancelJobResultSchema,
  }),
  finishPageTimingSession: defineIpcContract<
    [FinishPageTimingSessionRequest],
    FinishPageTimingSessionResult
  >({
    apiKey: "finishPageTimingSession",
    channel: "page-timing:finish-session",
    args: z.tuple([FinishPageTimingSessionRequestSchema]),
    result: finishPageTimingSessionResultSchema,
  }),
} as const;
