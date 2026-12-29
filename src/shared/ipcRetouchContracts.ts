import { z } from "zod";
import { defineIpcContract, stringArg } from "./ipcContractCore";
import { MAX_ID_LIST_LENGTH, uuid } from "./ipcSchemaPrimitives";
import { ChapterSnapshotSchema } from "./ipcSchemas";
import type { InpaintingRetouchResult } from "./inpaintingTypes";
import {
  ApproveIdeogramLetteringSchema,
  ApprovedIdeogramLetteringSchema,
  CancelIdeogramLetteringSchema,
  CommitIdeogramLetteringSchema,
  IdeogramLetteringPreviewSchema,
  IdeogramLetteringRequestSchema,
} from "./ideogramContracts";
import type {
  ApproveIdeogramLetteringRequest,
  ApprovedIdeogramLettering,
  CancelIdeogramLetteringRequest,
  CommitIdeogramLetteringRequest,
  IdeogramLetteringPreview,
  IdeogramLetteringRequest,
} from "./ideogramLettering";

export const inpaintingHistoryReferenceSchema = z.strictObject({
  transactionId: uuid,
  targets: z
    .array(z.object({ chapterId: stringArg, pageId: stringArg }).strict())
    .max(MAX_ID_LIST_LENGTH)
    .optional(),
});
export const inpaintingRetouchResultSchema = z.strictObject({
  chapter: ChapterSnapshotSchema,
  pageId: stringArg,
  historyTransaction: inpaintingHistoryReferenceSchema.optional(),
});

export const retouchIpcContracts = {
  cancelInpaintingRetouch: defineIpcContract<[string | null], void>({
    apiKey: "cancelInpaintingRetouch",
    channel: "inpainting:cancel-retouch",
    args: z.tuple([uuid.nullable()]),
    result: z.void(),
  }),
};

export const ideogramIpcContracts = {
  previewIdeogramLettering: defineIpcContract<
    [IdeogramLetteringRequest],
    IdeogramLetteringPreview
  >({
    apiKey: "previewIdeogramLettering",
    channel: "ideogram:preview-lettering",
    args: z.tuple([IdeogramLetteringRequestSchema]),
    result: IdeogramLetteringPreviewSchema,
  }),
  approveIdeogramLettering: defineIpcContract<
    [ApproveIdeogramLetteringRequest],
    ApprovedIdeogramLettering
  >({
    apiKey: "approveIdeogramLettering",
    channel: "ideogram:approve-lettering",
    args: z.tuple([ApproveIdeogramLetteringSchema]),
    result: ApprovedIdeogramLetteringSchema,
  }),
  commitIdeogramLettering: defineIpcContract<
    [CommitIdeogramLetteringRequest],
    InpaintingRetouchResult
  >({
    apiKey: "commitIdeogramLettering",
    channel: "ideogram:commit-lettering",
    args: z.tuple([CommitIdeogramLetteringSchema]),
    result: inpaintingRetouchResultSchema,
  }),
  cancelIdeogramLettering: defineIpcContract<
    [CancelIdeogramLetteringRequest],
    void
  >({
    apiKey: "cancelIdeogramLettering",
    channel: "ideogram:cancel-lettering",
    args: z.tuple([CancelIdeogramLetteringSchema]),
    result: z.void(),
  }),
};
