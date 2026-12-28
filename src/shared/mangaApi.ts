/* eslint-disable max-lines -- the preload-facing API type intentionally enumerates the complete renderer contract */
import type {
  GitHubReportAuthAction,
  GitHubReportAuthState,
  SubmitGitHubReport,
  GitHubReportResult,
} from "./githubReport";
import type {
  AppUpdateState,
  AppUpdatePreparation,
  AppUpdateAcknowledgement,
} from "./appUpdate";
import type { IdeogramApi } from "./ideogramContracts";
import type { EditPageOrganizationRequest } from "./pageOrganization";
import type { ExportPreferences } from "./exportPreferences";
import type {
  McpEditorState,
  McpPageChangedEvent,
  McpLibraryChangedEvent,
} from "./mcpEditingTypes";
import type {
  ResearchWorkContextRequest,
  WorkContextResearchProposal,
} from "./workContextResearchTypes";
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
  PageImageExportPreflightResult,
  PageImageExportRequest,
  PageImageExportResult,
  PageExportSelectionRequest,
  PagePsdExportRequest,
} from "./pageImageExportTypes";
import type {
  JobEvent,
  LocalModelPickResult,
  ModelTestProgressEvent,
  ModelTestResult,
} from "./jobTypes";
import type {
  ChapterSnapshot,
  ChapterPageMetadata,
  ChapterPagesPatch,
  CustomFont,
  DeleteChaptersRequest,
  DeleteChaptersResult,
  FontLibrarySnapshot,
  FontPreferences,
  LibraryIndex,
} from "./libraryTypes";
import type { PanelCommand, PanelId, PanelSyncState } from "./panelBridgeTypes";
import type { WorkGlossaryFileOpenResult } from "./workGlossaryFile";
import type {
  PrepareSoundEffectTranslationRequest,
  PrepareSoundEffectTranslationResult,
  RegionAnalysisRequest,
  RegionBatchRequest,
  RegionBatchResult,
  RegionAnalysisResult,
  StartAnalysisRequest,
  StartAnalysisResult,
  StartSoundEffectTranslationRequest,
  StartSoundEffectTranslationResult,
} from "./analysisTypes";
import type {
  SavePageBlocksRequest,
  SavePagesBlocksRequest,
  SaveTextFileRequest,
  SaveTextFileResult,
  WorkShareExportRequest,
  WorkShareExportResult,
  WorkShareImportPreview,
  WorkShareImportRequest,
  WorkShareImportResult,
} from "./shareTypes";
import type {
  ExportReviewTextRequest,
  ImportReviewTextRequest,
  ImportReviewTextResult,
} from "./reviewTypes";
import type {
  CreateImportRequest,
  CreateImportResult,
  DroppedImportPreviewResponse,
  ImportPreviewSession,
} from "./importTypes";
import type {
  ChapterStoryMemory,
  ResetWorkContextRequest,
  ResetWorkContextResult,
  SaveWorkResearchTitleRequest,
  WorkStyleGuide,
  WorkResearchTitlePreference,
} from "./workContextTypes";
import type { WorkContextUsage } from "./workContextUsageTypes";
import type { AppSettings, UiLocale } from "./settingsTypes";
import type {
  DownloadedModelInventory,
  ModelRemovalResult,
  RemoveDownloadedModels,
} from "./downloadedModelContracts";
import type {
  ApiModelDiscoveryRequest,
  ApiModelDiscoveryResult,
  DiscoverableApiProviderId,
  VertexSetupPageId,
  VertexServiceAccountPickResult,
} from "./apiProviderPresets";
import type {
  CopyErrorReportResult,
  ErrorReportContext,
  ErrorReportDraft,
  OpenErrorReportIssueRequest,
  OpenErrorReportIssueResult,
  RestartAppResult,
} from "./errorReportTypes";
import type { BuildChannel, RuntimeCapabilities } from "./runtimeCapabilities";
import type {
  PrepareWebImportRequest,
  WebImportBooleanResult,
  WebImportProgressEvent,
  WebImportScanRequest,
  WebImportScanResponse,
} from "./webImportTypes";
import type {
  BlockLibraryEntryV1,
  BlockLibrarySnapshotV1,
  RenameBlockLibraryEntryInput,
  SaveBlockLibraryEntryInput,
  UpdateBlockLibraryEntryInput,
} from "./blockLibrary";
import type {
  ConnectLinkedWorkspaceRequest,
  LinkedWorkspaceActivityRequest,
  LinkedWorkspaceBooleanResult,
  LinkedWorkspaceStatus,
  OrganizeLinkedResultsResult,
  OrganizeLinkedResultsRequest,
  OpenPreservedLinkedResultsRequest,
  LinkedWorkspaceStatusChangedEvent,
  UpdateLinkedWorkspaceRequest,
  ViewLinkedResultsRequest,
  ViewLinkedResultsResult,
} from "./linkedWorkspaceTypes";
import type { CodexAccountSnapshot } from "./codexAccountTypes";
import type { ChatApi } from "./chatTypes";
import type { ClaudeApi } from "./claudeTypes";
import type { GrokApi } from "./grokTypes";
import type {
  FinishPageTimingSessionRequest,
  FinishPageTimingSessionResult,
  PageTimingUpdatedEvent,
} from "./pageProcessingTiming";
import type {
  TavilyUsageRequest,
  TavilyUsageSnapshot,
} from "./internetResearchTypes";
import type {
  AppOperationActivityEvent,
  AppOperationCancelResult,
} from "./appOperationTypes";
import type {
  ConditionalBatchSequenceV2,
  ConditionalBatchSnapshotV2,
  SaveConditionalBatchSchemeInput,
} from "./conditionalBatchRules";
import type {
  ConditionalBatchYamlFileResult,
  ConditionalBatchYamlSaveResult,
} from "./conditionalBatchExchangeTypes";

type McpApi = {
  onMcpEditorProbe: (callback: (event: { id: number }) => void) => () => void;
  reportMcpEditorState: (
    state: McpEditorState,
  ) => Promise<{ completed: boolean }>;
  onMcpLibraryChanged: (
    callback: (event: McpLibraryChangedEvent) => void,
  ) => () => void;
  onMcpPageChanged: (
    callback: (event: McpPageChangedEvent) => void,
  ) => () => void;
  getMcpStatus: () => Promise<import("./mcpDesktopTypes").McpDesktopStatus>;
  setMcpEnabled: (
    enabled: boolean,
  ) => Promise<import("./mcpDesktopTypes").McpDesktopStatus>;
  configureMcp: (
    value: import("./mcpDesktopTypes").McpPreferences,
  ) => Promise<import("./mcpDesktopTypes").McpDesktopStatus>;
  resolveMcpPairing: (
    id: string,
    approve: boolean,
  ) => Promise<import("./mcpDesktopTypes").McpDesktopStatus>;
  revokeMcpConnection: (
    id: string,
  ) => Promise<import("./mcpDesktopTypes").McpDesktopStatus>;
  diagnoseMcp: () => Promise<import("./mcpDesktopTypes").McpDiagnostics>;
  openMcpHelp: (
    page:
      | "tailscale"
      | "setup"
      | "chatgpt"
      | "codex"
      | "claude"
      | "claude-code"
      | "opencode"
      | "grok"
      | "grok-build"
      | "generic",
  ) => Promise<{ completed: boolean }>;
  copyMcpUrl: () => Promise<{ completed: boolean }>;
};

export interface MangaApi
  extends McpApi, ChatApi, ClaudeApi, GrokApi, IdeogramApi {
  discardEnvironmentBackup: (id: string) => Promise<null>;
  getEnvironmentRestoreReceipt: () => Promise<
    import("./environmentBackup").BackupStatus["restored"]
  >;
  getEnvironmentBackupStatus: () => Promise<
    import("./environmentBackup").BackupStatus
  >;
  exportEnvironmentBackup: (
    ui: import("./environmentBackup").BackupUiPreferences,
  ) => Promise<string | null>;
  previewEnvironmentBackup: (
    recoveryId?: string,
  ) => Promise<import("./environmentBackup").BackupPreview | null>;
  restoreEnvironmentBackup: (
    id: string,
    ui: import("./environmentBackup").BackupUiPreferences,
    choice: import("./environmentBackup").BackupRestoreChoice,
  ) => Promise<null>;
  recoverEnvironmentBackup: (
    id: string,
    ui: import("./environmentBackup").BackupUiPreferences,
  ) => Promise<null>;
  preflightPageWorkflow: (
    request: import("./pageWorkflowTypes").PageWorkflowRequest,
  ) => Promise<import("./pageWorkflowTypes").PageWorkflowPreflight>;
  startPageWorkflow: (
    request: import("./pageWorkflowTypes").PageWorkflowRequest,
  ) => Promise<import("./pageWorkflowTypes").PageWorkflowResult>;
  getPageWorkflowRun: (
    runId: string,
  ) => Promise<import("./pageWorkflowTypes").PageWorkflowRequest>;
  getPageWorkflowTimings: (
    chapterId: string,
  ) => Promise<import("./pageWorkflowTiming").PageWorkflowTiming[]>;
  saveSoundEffectText: (
    request: import("./ipcSoundEffectReviewSchemas").SaveSoundEffectTextRequest,
  ) => Promise<ChapterSnapshot>;
  restoreSoundEffectReview: (
    request: import("./analysisTypes").RestoreSoundEffectReviewRequest,
  ) => Promise<ChapterSnapshot>;
  dismissSoundEffectReviewRegion: (
    chapterId: string,
    pageId: string,
    regionId: string,
  ) => Promise<ChapterSnapshot>;
  prepareSoundEffectTranslation: (
    request: PrepareSoundEffectTranslationRequest,
  ) => Promise<PrepareSoundEffectTranslationResult>;
  startSoundEffectTranslation: (
    request: StartSoundEffectTranslationRequest,
  ) => Promise<StartSoundEffectTranslationResult>;
  getSoundEffectImageRecovery: (
    chapterId: string,
  ) => Promise<import("./analysisTypes").SoundEffectImageRecovery | null>;
  getAppActivities: () => Promise<
    import("./appActivityTypes").AppActivityState
  >;
  getActiveJobs: () => Promise<JobEvent[]>;
  finishPageEditHandoff: (
    response: import("./appActivityTypes").PageEditHandoffResponse,
  ) => Promise<boolean>;
  retryPageEditHandoff: (requestId: string) => Promise<boolean>;
  getActiveAppOperations: () => Promise<AppOperationActivityEvent[]>;
  getActiveAppOperation: () => Promise<AppOperationActivityEvent | null>;
  cancelAppOperation: (id: string) => Promise<AppOperationCancelResult>;
  listConditionalBatchSchemes: () => Promise<ConditionalBatchSnapshotV2>;
  saveConditionalBatchScheme: (
    input: SaveConditionalBatchSchemeInput,
  ) => Promise<ConditionalBatchSnapshotV2>;
  deleteConditionalBatchScheme: (
    id: string,
  ) => Promise<ConditionalBatchSnapshotV2>;
  saveConditionalBatchSequence: (
    sequence: ConditionalBatchSequenceV2,
  ) => Promise<ConditionalBatchSnapshotV2>;
  deleteConditionalBatchSequence: (
    id: string,
  ) => Promise<ConditionalBatchSnapshotV2>;
  exportConditionalBatchYaml: (input: { ids?: string[] }) => Promise<string>;
  importConditionalBatchYaml: (input: {
    yaml: string;
    conflictPolicy: "duplicate" | "overwrite";
  }) => Promise<ConditionalBatchSnapshotV2>;
  openConditionalBatchYamlFile: () => Promise<ConditionalBatchYamlFileResult | null>;
  saveConditionalBatchYamlFile: (input: {
    yaml: string;
    defaultName: string;
  }) => Promise<ConditionalBatchYamlSaveResult | null>;
  getLinkedWorkspaceStatus: (
    chapterId: string,
  ) => Promise<LinkedWorkspaceStatus>;
  organizeLinkedResults: (
    target?: OrganizeLinkedResultsRequest,
  ) => Promise<OrganizeLinkedResultsResult>;
  openPreservedLinkedResults: (
    request: OpenPreservedLinkedResultsRequest,
  ) => Promise<ViewLinkedResultsResult>;
  listLinkedWorkspaceStatuses: (
    chapterIds: string[],
  ) => Promise<LinkedWorkspaceStatus[]>;
  connectLinkedWorkspace: (
    request: ConnectLinkedWorkspaceRequest,
  ) => Promise<LinkedWorkspaceStatus | null>;
  updateLinkedWorkspace: (
    request: UpdateLinkedWorkspaceRequest,
  ) => Promise<LinkedWorkspaceStatus>;
  reconnectLinkedWorkspace: (
    connectionId: string,
  ) => Promise<LinkedWorkspaceStatus | null>;
  resetLinkedWorkspaceLocation: (
    connectionId: string,
  ) => Promise<LinkedWorkspaceStatus>;
  disconnectLinkedWorkspace: (
    connectionId: string,
  ) => Promise<LinkedWorkspaceBooleanResult>;
  viewLinkedResults: (
    request: ViewLinkedResultsRequest,
  ) => Promise<ViewLinkedResultsResult>;
  reportLinkedWorkspaceActivity: (
    request: LinkedWorkspaceActivityRequest,
  ) => Promise<LinkedWorkspaceBooleanResult>;
  listBlockLibraryEntries: () => Promise<BlockLibrarySnapshotV1>;
  saveBlockLibraryEntry: (
    input: SaveBlockLibraryEntryInput,
  ) => Promise<BlockLibrarySnapshotV1>;
  renameBlockLibraryEntry: (
    input: RenameBlockLibraryEntryInput,
  ) => Promise<BlockLibrarySnapshotV1>;
  updateBlockLibraryEntry: (
    input: UpdateBlockLibraryEntryInput,
  ) => Promise<BlockLibrarySnapshotV1>;
  deleteBlockLibraryEntry: (id: string) => Promise<BlockLibrarySnapshotV1>;
  useBlockLibraryEntry: (id: string) => Promise<BlockLibraryEntryV1>;
  getPathForFile: (file: File) => string;
  previewImagesImport: () => Promise<ImportPreviewSession | null>;
  previewFolderImport: () => Promise<ImportPreviewSession | null>;
  previewZipImport: () => Promise<ImportPreviewSession | null>;
  previewPdfImport: () => Promise<ImportPreviewSession | null>;
  previewZipFolderImport: () => Promise<ImportPreviewSession | null>;
  previewDroppedImport: (
    filePaths: string[],
  ) => Promise<DroppedImportPreviewResponse>;
  createImport: (request: CreateImportRequest) => Promise<CreateImportResult>;
  scanWebImport: (
    request: WebImportScanRequest,
  ) => Promise<WebImportScanResponse>;
  cancelWebImportScan: (requestId: string) => Promise<WebImportBooleanResult>;
  discardWebImportSession: (
    sessionId: string,
  ) => Promise<WebImportBooleanResult>;
  prepareWebImport: (
    request: PrepareWebImportRequest,
  ) => Promise<ImportPreviewSession>;
  discardImportPreview: (previewId: string) => Promise<WebImportBooleanResult>;
  exportWorkShare: (
    request: WorkShareExportRequest,
  ) => Promise<WorkShareExportResult | null>;
  previewWorkShareImport: () => Promise<WorkShareImportPreview | null>;
  importWorkShare: (
    request: WorkShareImportRequest,
  ) => Promise<WorkShareImportResult>;
  getLibrary: () => Promise<LibraryIndex>;
  openLibraryFolder: () => Promise<unknown>;
  openChapter: (chapterId: string, workId?: string) => Promise<ChapterSnapshot>;
  getChapterPageMetadata: (
    workId: string,
    chapterId: string,
  ) => Promise<ChapterPageMetadata[]>;
  savePagesBlocksPatch: (
    request: SavePagesBlocksRequest,
  ) => Promise<ChapterPagesPatch>;
  getWorkResearchTitle: (
    workId: string,
  ) => Promise<WorkResearchTitlePreference | null>;
  saveWorkResearchTitle: (
    request: SaveWorkResearchTitleRequest,
  ) => Promise<WorkResearchTitlePreference>;
  getWorkStyleGuide: (workId: string) => Promise<WorkStyleGuide>;
  saveWorkStyleGuide: (guide: WorkStyleGuide) => Promise<WorkStyleGuide>;
  getChapterStoryMemory: (chapterId: string) => Promise<ChapterStoryMemory>;
  saveChapterStoryMemory: (
    memory: ChapterStoryMemory,
  ) => Promise<ChapterStoryMemory>;
  resetWorkContext: (
    request: ResetWorkContextRequest,
  ) => Promise<ResetWorkContextResult>;
  getWorkContextUsage: (workId: string) => Promise<WorkContextUsage>;
  openWorkGlossaryFile: () => Promise<WorkGlossaryFileOpenResult>;
  saveWorkGlossaryFile: (request: {
    defaultName: string;
    content: string;
  }) => Promise<{ saved: true; path: string } | null>;
  researchWorkContext: (
    request: ResearchWorkContextRequest,
  ) => Promise<WorkContextResearchProposal>;
  cancelWorkContextResearch: (runId: string) => Promise<{ cancelled: boolean }>;
  getPageImageDataUrl: (
    imagePath: string,
    thumbnailMaxEdge?: number,
  ) => Promise<string>;
  savePageBlocks: (request: SavePageBlocksRequest) => Promise<ChapterSnapshot>;
  savePagesBlocks: (
    request: SavePagesBlocksRequest,
  ) => Promise<ChapterSnapshot>;
  saveTextFile: (
    request: SaveTextFileRequest,
  ) => Promise<SaveTextFileResult | null>;
  exportReviewText: (
    request: ExportReviewTextRequest,
  ) => Promise<SaveTextFileResult | null>;
  importReviewText: (
    request: ImportReviewTextRequest,
  ) => Promise<ImportReviewTextResult>;
  renameWork: (
    workId: string,
    title: string,
    moveResultFolders?: boolean,
  ) => Promise<LibraryIndex>;
  renameChapter: (
    chapterId: string,
    title: string,
    moveResultFolders?: boolean,
  ) => Promise<LibraryIndex>;
  deleteWork: (
    workId: string,
    removeCustomOutputs?: boolean,
  ) => Promise<LibraryIndex>;
  deleteChapter: (
    chapterId: string,
    removeCustomOutputs?: boolean,
  ) => Promise<LibraryIndex>;
  deleteChapters: (
    request: DeleteChaptersRequest,
  ) => Promise<DeleteChaptersResult>;
  reorderChapters: (
    workId: string,
    chapterIds: string[],
  ) => Promise<LibraryIndex>;
  editPageOrganization: (
    request: EditPageOrganizationRequest,
  ) => Promise<ChapterSnapshot>;
  reorderPages: (
    chapterId: string,
    pageIds: string[],
  ) => Promise<ChapterSnapshot>;
  deletePage: (chapterId: string, pageId: string) => Promise<ChapterSnapshot>;
  getFontLibrary: () => Promise<FontLibrarySnapshot>;
  saveFontPreferences: (
    preferences: FontPreferences,
  ) => Promise<FontLibrarySnapshot>;
  listCustomFonts: () => Promise<CustomFont[]>;
  registerCustomFont: () => Promise<CustomFont | null>;
  removeCustomFont: (id: string) => Promise<CustomFont[]>;
  getUiLocale: () => Promise<UiLocale>;
  getSettings: () => Promise<AppSettings>;
  getDefaultSettings: () => Promise<AppSettings>;
  getCodexAccount: () => Promise<CodexAccountSnapshot>;
  loginCodexAccount: () => Promise<CodexAccountSnapshot>;
  logoutCodexAccount: () => Promise<CodexAccountSnapshot>;
  getTavilyUsage: (
    request?: TavilyUsageRequest,
  ) => Promise<TavilyUsageSnapshot>;
  saveCodexTypesettingPreferences: (
    value: import("./codexTypesettingTypes").CodexTypesettingPreferences,
  ) => Promise<import("./codexTypesettingTypes").CodexTypesettingPreferences>;
  saveSettings: (settings: AppSettings) => Promise<AppSettings>;
  saveExportPreferences: (
    preferences: ExportPreferences,
  ) => Promise<ExportPreferences>;
  resetSettings: () => Promise<AppSettings>;
  recoverSettingsCredentials: (confirmed: true) => Promise<AppSettings>;
  pickLocalModelFile: () => Promise<LocalModelPickResult | null>;
  pickLocalMmprojFile: () => Promise<string | null>;
  pickVertexServiceAccountFile: () => Promise<VertexServiceAccountPickResult | null>;
  openAmdHipSdkDownload: () => Promise<unknown>;
  getAppUpdateState: () => Promise<AppUpdateState>;
  checkAppUpdate: () => Promise<AppUpdateState>;
  downloadAppUpdate: () => Promise<AppUpdateState>;
  cancelAppUpdate: () => Promise<AppUpdateState>;
  installAppUpdate: () => Promise<AppUpdateState>;
  setAppUpdateCheckOnStartup: (enabled: boolean) => Promise<AppUpdateState>;
  acknowledgeAppUpdate: (ack: AppUpdateAcknowledgement) => Promise<boolean>;
  onAppUpdateState: (callback: (state: AppUpdateState) => void) => () => void;
  onAppUpdatePreparation: (
    callback: (request: AppUpdatePreparation) => void,
  ) => () => void;
  getAppUpdateInfo: () => Promise<{
    currentVersion: string;
    releasesUrl: string;
    buildChannel: BuildChannel;
  }>;
  getRuntimeCapabilities: () => Promise<RuntimeCapabilities>;
  openReleasesPage: () => Promise<unknown>;
  openResearchSource: (
    url: string,
  ) => Promise<{ opened: boolean; url: string }>;
  testModelSettings: (
    settings: AppSettings,
    testId?: string,
  ) => Promise<ModelTestResult>;
  discoverApiModels: (
    request: ApiModelDiscoveryRequest,
  ) => Promise<ApiModelDiscoveryResult>;
  openApiProviderPage: (
    provider: DiscoverableApiProviderId,
  ) => Promise<{ opened: boolean; url: string }>;
  openVertexSetupPage: (
    page: VertexSetupPageId,
  ) => Promise<{ opened: boolean; url: string }>;
  getLogPath: () => Promise<string>;
  openModelFolder: () => Promise<{ opened: boolean }>;
  listDownloadedModels: () => Promise<DownloadedModelInventory>;
  revealDownloadedModel: (id: string) => Promise<boolean>;
  removeDownloadedModels: (
    request: RemoveDownloadedModels,
  ) => Promise<ModelRemovalResult>;
  openLogFolder: () => Promise<unknown>;
  writeLog: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    detail?: unknown,
  ) => Promise<unknown>;
  prepareErrorReport: (
    context: ErrorReportContext,
  ) => Promise<ErrorReportDraft>;
  githubReportAccount: (
    action: GitHubReportAuthAction,
  ) => Promise<GitHubReportAuthState>;
  submitGitHubReport: (
    request: SubmitGitHubReport,
  ) => Promise<GitHubReportResult>;
  copyErrorReport: (body: string) => Promise<CopyErrorReportResult>;
  openErrorReportIssue: (
    request: OpenErrorReportIssueRequest,
  ) => Promise<OpenErrorReportIssueResult>;
  restartApp: () => Promise<RestartAppResult>;
  startAnalysis: (
    request: StartAnalysisRequest,
  ) => Promise<StartAnalysisResult>;
  confirmImageRedaction: (
    request: import("./imageRedaction").ConfirmImageRedaction,
  ) => Promise<boolean>;
  openRedactionWorkspace: (
    request: import("./imageRedactionWorkspace").OpenRedactionWorkspace,
  ) => Promise<import("./imageRedactionWorkspace").RedactionWorkspace>;
  saveRedactionWorkspace: (
    request: import("./imageRedactionWorkspace").SaveRedactionWorkspace,
  ) => Promise<number>;
  closeRedactionWorkspace: (sessionId: string) => Promise<boolean>;
  getRedactionWorkspacePreview: (
    request: import("./imageRedactionWorkspace").RedactionPreviewRequest,
  ) => Promise<string>;
  getImageRedactionEnabled: () => Promise<boolean>;
  setImageRedactionEnabled: (enabled: boolean) => Promise<boolean>;
  confirmRegionTranslation: (
    request: import("./regionTextReview").ConfirmRegionTranslationRequest,
  ) => Promise<boolean>;
  confirmSoundEffectTextReview: (
    request: import("./soundEffectTextReview").ConfirmSoundEffectTextReview,
  ) => Promise<boolean>;
  translateRegions: (request: RegionBatchRequest) => Promise<RegionBatchResult>;
  translateRegion: (
    request: RegionAnalysisRequest,
  ) => Promise<RegionAnalysisResult>;
  startInpainting: (
    request: StartInpaintingRequest,
  ) => Promise<StartInpaintingResult>;
  applyInpaintingRetouch: (
    request: InpaintingRetouchRequest,
  ) => Promise<InpaintingRetouchResult>;
  cancelInpaintingRetouch: (requestId: string | null) => Promise<void>;
  setPageInpaintingResult: (
    request: SetPageInpaintingResultRequest,
  ) => Promise<SetPageInpaintingResultResult>;
  revertInpainting: (
    request: InpaintingRevertRequest,
  ) => Promise<InpaintingRevertResult>;
  applyInpaintingHistoryTransaction: (
    request: ApplyInpaintingHistoryTransactionRequest,
  ) => Promise<ApplyInpaintingHistoryTransactionResult>;
  releaseInpaintingHistoryTransactions: (
    request: ReleaseInpaintingHistoryTransactionsRequest,
  ) => Promise<ReleaseInpaintingHistoryTransactionsResult>;
  sampleInpaintingColor: (
    request: InpaintingColorSampleRequest,
  ) => Promise<InpaintingColorSampleResult>;
  exportPageImages: (
    request: PageImageExportRequest,
  ) => Promise<PageImageExportResult | null>;
  exportPagePsd: (
    request: PagePsdExportRequest,
  ) => Promise<PageImageExportResult | null>;
  preflightPageImages: (
    request: PageExportSelectionRequest,
  ) => Promise<PageImageExportPreflightResult>;
  disposeInpaintingEngine: () => Promise<{ disposed: boolean }>;
  cancelJob: (request?: {
    reason?: "codex-disconnected";
    jobId: string;
  }) => Promise<unknown>;
  finishPageTimingSession: (
    request: FinishPageTimingSessionRequest,
  ) => Promise<FinishPageTimingSessionResult>;
  getPanelState: () => Promise<PanelSyncState | null>;
  openPanelWindow: (panelId: PanelId) => Promise<{ opened: boolean }>;
  closePanelWindow: (panelId: PanelId) => Promise<{ closed: boolean }>;
  publishPanelState: (state: PanelSyncState) => Promise<{ published: boolean }>;
  sendPanelCommand: (command: PanelCommand) => Promise<{ sent: boolean }>;
  onJobEvent: (callback: (event: JobEvent) => void) => () => void;
  onAppActivities: (
    callback: (state: import("./appActivityTypes").AppActivityState) => void,
  ) => () => void;
  onAppOperationActivity: (
    callback: (event: AppOperationActivityEvent) => void,
  ) => () => void;
  onPageTimingUpdated: (
    callback: (event: PageTimingUpdatedEvent) => void,
  ) => () => void;
  onModelTestEvent: (
    callback: (event: ModelTestProgressEvent) => void,
  ) => () => void;
  onWebImportProgress: (
    callback: (event: WebImportProgressEvent) => void,
  ) => () => void;
  onUiLocaleChanged: (callback: (locale: UiLocale) => void) => () => void;
  onFontLibraryChanged: (
    callback: (snapshot: FontLibrarySnapshot) => void,
  ) => () => void;
  onPanelState: (callback: (state: PanelSyncState) => void) => () => void;
  onPanelCommand: (callback: (command: PanelCommand) => void) => () => void;
  onPanelWindowsChanged: (
    callback: (openPanelIds: PanelId[]) => void,
  ) => () => void;
  onErrorIncident: (
    callback: (context: ErrorReportContext) => void,
  ) => () => void;
  onLinkedWorkspaceStatusChanged: (
    callback: (event: LinkedWorkspaceStatusChangedEvent) => void,
  ) => () => void;
}
