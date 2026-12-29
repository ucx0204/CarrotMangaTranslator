import type {
  McpLibraryChangedEvent,
  McpPageChangedEvent,
} from "./mcpEditingTypes";
import { z } from "zod";
import {
  AppUpdateStateSchema,
  AppUpdatePreparationSchema,
  type AppUpdateState,
  type AppUpdatePreparation,
} from "./appUpdate";
import type { JobEvent, ModelTestProgressEvent } from "./jobTypes";
import type { IdeogramLetteringProgress } from "./ideogramContracts";
import { JobEventSchema, ModelTestProgressEventSchema } from "./ipcSchemas";
import {
  PanelCommandSchema,
  PanelIdSchema,
  PanelSyncStateSchema,
} from "./panelBridgeSchemas";
import type { PanelCommand, PanelId, PanelSyncState } from "./panelBridgeTypes";
import { SUPPORTED_UI_LOCALES, type UiLocale } from "./uiLocales";
import { defineIpcEventContract } from "./ipcContractCore";
import type { FontLibrarySnapshot } from "./libraryTypes";
import { FontLibrarySnapshotSchema } from "./ipcContextSettingsContracts";
import type { ErrorReportContext } from "./errorReportTypes";
import { ErrorReportContextSchema } from "./errorReportSchemas";
import { webImportIpcEventContracts } from "./ipcWebImportContracts";
import type { LinkedWorkspaceStatusChangedEvent } from "./linkedWorkspaceTypes";
import { LinkedWorkspaceStatusSchema } from "./linkedWorkspaceSchemas";
import type { PageTimingUpdatedEvent } from "./pageProcessingTiming";
import { MAX_ID_LIST_LENGTH, uuid } from "./ipcSchemaPrimitives";
import type { AppOperationActivityEvent } from "./appOperationTypes";
import { AppOperationActivityEventSchema } from "./ipcAppOperationContracts";
import { AppActivityStateSchema } from "./ipcAppActivityContracts";
import { ChatEventSchema } from "./chatSchemas";
import type { ChatEvent } from "./chatTypes";
import type { AppActivityState } from "./appActivityTypes";

const ideogramBlockProgress = {
  requestId: uuid,
  completed: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
};

export const ipcEventContracts = {
  appUpdateState: defineIpcEventContract<AppUpdateState>({
    eventKey: "appUpdateState",
    channel: "app-update:state",
    payload: AppUpdateStateSchema,
  }),
  appUpdatePreparation: defineIpcEventContract<AppUpdatePreparation>({
    eventKey: "appUpdatePreparation",
    channel: "app-update:preparation",
    payload: AppUpdatePreparationSchema,
  }),
  chatEvent: defineIpcEventContract<ChatEvent>({
    eventKey: "chatEvent",
    channel: "chat:event",
    payload: ChatEventSchema,
  }),
  appActivities: defineIpcEventContract<AppActivityState>({
    eventKey: "appActivities",
    channel: "app-activity:changed",
    payload: AppActivityStateSchema,
  }),
  mcpEditorProbe: defineIpcEventContract<{ id: number }>({
    eventKey: "mcpEditorProbe",
    channel: "mcp:editor-probe",
    payload: z.object({ id: z.number().int().positive() }).strict(),
  }),
  mcpLibraryChanged: defineIpcEventContract<McpLibraryChangedEvent>({
    eventKey: "mcpLibraryChanged",
    channel: "mcp:library-changed",
    payload: z.object({ workId: uuid, chapterId: uuid.optional() }).strict(),
  }),
  mcpPageChanged: defineIpcEventContract<McpPageChangedEvent>({
    eventKey: "mcpPageChanged",
    channel: "mcp:page-changed",
    payload: z
      .object({
        chapterId: uuid,
        pageIds: z.array(uuid).min(1).max(MAX_ID_LIST_LENGTH),
      })
      .strict(),
  }),
  ...webImportIpcEventContracts,
  appOperationActivity: defineIpcEventContract<AppOperationActivityEvent>({
    eventKey: "appOperationActivity",
    channel: "app-operation:activity",
    payload: AppOperationActivityEventSchema,
  }),
  linkedWorkspaceStatusChanged:
    defineIpcEventContract<LinkedWorkspaceStatusChangedEvent>({
      eventKey: "linkedWorkspaceStatusChanged",
      channel: "linked-workspace:status-changed",
      payload: z
        .object({ statuses: z.array(LinkedWorkspaceStatusSchema).max(2000) })
        .strict(),
    }),
  errorIncident: defineIpcEventContract<ErrorReportContext>({
    eventKey: "errorIncident",
    channel: "error-report:incident",
    payload: ErrorReportContextSchema,
  }),
  fontLibraryChanged: defineIpcEventContract<FontLibrarySnapshot>({
    eventKey: "fontLibraryChanged",
    channel: "fonts:library-changed",
    payload: FontLibrarySnapshotSchema,
  }),
  uiLocaleChanged: defineIpcEventContract<UiLocale>({
    eventKey: "uiLocaleChanged",
    channel: "settings:ui-locale-changed",
    payload: z.enum(SUPPORTED_UI_LOCALES),
  }),
  pageTimingUpdated: defineIpcEventContract<PageTimingUpdatedEvent>({
    eventKey: "pageTimingUpdated",
    channel: "page-timing:updated",
    payload: z
      .object({
        chapterId: uuid,
        pageIds: z.array(uuid).max(MAX_ID_LIST_LENGTH),
      })
      .strict(),
  }),
  jobEvent: defineIpcEventContract<JobEvent>({
    eventKey: "jobEvent",
    channel: "job:event",
    payload: JobEventSchema,
  }),
  modelTestProgress: defineIpcEventContract<ModelTestProgressEvent>({
    eventKey: "modelTestProgress",
    channel: "settings:model-test-progress",
    payload: ModelTestProgressEventSchema,
  }),
  ideogramLetteringProgress: defineIpcEventContract<IdeogramLetteringProgress>({
    eventKey: "ideogramLetteringProgress",
    channel: "ideogram:lettering-progress",
    payload: z.discriminatedUnion("phase", [
      z.strictObject({
        ...ideogramBlockProgress,
        phase: z.enum(["preparing", "erasing", "downloading", "rendering"]),
        progressPercent: z.number().min(0).max(1).optional(),
        progressBytes: z.number().finite().nonnegative().optional(),
        progressTotalBytes: z.number().finite().nonnegative().optional(),
      }),
      z.strictObject({
        ...ideogramBlockProgress,
        phase: z.literal("waiting"),
        gpuWaitReason: z.enum(["memory", "inference", "telemetry"]),
      }),
    ]),
  }),
  panelState: defineIpcEventContract<PanelSyncState>({
    eventKey: "panelState",
    channel: "panel:state",
    payload: PanelSyncStateSchema,
  }),
  panelCommand: defineIpcEventContract<PanelCommand>({
    eventKey: "panelCommand",
    channel: "panel:command",
    payload: PanelCommandSchema,
  }),
  panelWindowsChanged: defineIpcEventContract<PanelId[]>({
    eventKey: "panelWindowsChanged",
    channel: "panel:windows-changed",
    payload: z.array(PanelIdSchema).max(32),
  }),
} as const;
