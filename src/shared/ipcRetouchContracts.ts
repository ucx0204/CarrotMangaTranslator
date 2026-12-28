import { z } from "zod";
import { defineIpcContract } from "./ipcContractCore";
import { uuid } from "./ipcSchemaPrimitives";
import {
  ApproveIdeogramLetteringSchema,
  ApprovedIdeogramLetteringSchema,
  CancelIdeogramLetteringSchema,
  IdeogramLetteringPreviewSchema,
  IdeogramLetteringRequestSchema,
} from "./ideogramContracts";
import type {
  ApproveIdeogramLetteringRequest,
  ApprovedIdeogramLettering,
  CancelIdeogramLetteringRequest,
  IdeogramLetteringPreview,
  IdeogramLetteringRequest,
} from "./ideogramLettering";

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
