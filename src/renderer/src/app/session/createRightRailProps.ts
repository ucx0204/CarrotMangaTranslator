import { resolveSourceReadingDirection } from "../../../../shared/translationLanguages";
import { resolveReadingDirection } from "../../../../shared/blockReadingOrder";
import type { AutoInpaintingEntryScope } from "../../lib/autoInpaintingSelection";
import type { AppSessionViewProps } from "./AppSessionView";
import type { AppSessionViewModel } from "./appSessionViewModel";
import { openManualErrorReport } from "../../lib/errorReportStore";
import { createPageRevision } from "../../../../shared/pageRevision";
import { createLetteringReview } from "./createTranslationModalProps";

export function createLetteringEditorProps(model: AppSessionViewModel) {
  const selection = model.uiState.letteringSelection;
  const page = model.derivedState.selectedPage;
  if (
    !selection ||
    selection.pageId !== page?.id ||
    selection.chapterId !== model.core.currentChapter?.id
  )
    return null;
  return createLetteringReview(model, page, selection, createPageRevision);
}

type RightRailProps = AppSessionViewProps["rightRailProps"];
type RightRailViewModel = {
  commandRegistry?: AppSessionViewModel["commandRegistry"];
  blockEditingActions: Pick<
    AppSessionViewModel["blockEditingActions"],
    "updateBlock"
  > &
    Partial<
      Pick<
        AppSessionViewModel["blockEditingActions"],
        "moveSelectedBlockInReadingOrder" | "sortPageReadingOrder"
      >
    >;
  bridgeActions: Pick<AppSessionViewModel["bridgeActions"], "cancelJob">;
  core: Pick<
    AppSessionViewModel["core"],
    | "currentChapter"
    | "jobState"
    | "selectedBlockId"
    | "selectedBlockIdRef"
    | "setRegionSelection"
    | "setSelectedBlockId"
    | "setSelectedBlockIds"
  > & {
    library?: AppSessionViewModel["core"]["library"];
    selectedBlockIds?: AppSessionViewModel["core"]["selectedBlockIds"];
  };
  derivedState: Pick<
    AppSessionViewModel["derivedState"],
    | "peekAvailable"
    | "progressSnapshot"
    | "selectedBlock"
    | "selectedPage"
    | "selectedPageEditLocked"
    | "showingOriginalPeek"
    | "showProgressBar"
  >;
  inpaintingActions: Pick<
    AppSessionViewModel["inpaintingActions"],
    "revertInpainting" | "runBubbleLayout"
  >;
  inpaintingBridge: {
    contextValue: Pick<
      AppSessionViewModel["inpaintingBridge"]["contextValue"],
      | "aiUnavailable"
      | "codexErasureAvailable"
      | "codexErasureBusy"
      | "brushColor"
      | "brushRadius"
      | "jobActive"
      | "maskStrokeCount"
      | "onBrushColorChange"
      | "onBrushRadiusChange"
      | "onClearPatternMask"
      | "onPeekToggle"
      | "onRunDrawnPattern"
    > &
      Partial<
        Pick<
          AppSessionViewModel["inpaintingBridge"]["contextValue"],
          "onAdjustPatternMask"
        >
      >;
  };
  linkedWorkspace?: AppSessionViewModel["linkedWorkspace"];
  importShareModal?: Pick<
    AppSessionViewModel["importShareModal"],
    "importBusy"
  >;
  operationActivity?: AppSessionViewModel["operationActivity"];
  completionSound: Pick<
    AppSessionViewModel["completionSound"],
    | "muted"
    | "volume"
    | "translationMuted"
    | "soundEffectMuted"
    | "sourceErasingMuted"
    | "researchMuted"
    | "failureMuted"
    | "setPreferences"
  >;
  persistence: Pick<
    AppSessionViewModel["persistence"],
    "saveNow" | "saveStatus"
  >;
  retranslatePage: AppSessionViewModel["retranslatePage"];
  settingsDialog: Pick<AppSessionViewModel["settingsDialog"], "settings"> &
    Partial<Pick<AppSessionViewModel["settingsDialog"], "saveSettingsQuietly">>;
  statusLog: Pick<
    AppSessionViewModel["statusLog"],
    "clearStatusLines" | "statusEntries" | "statusLines"
  >;
  uiState: Pick<
    AppSessionViewModel["uiState"],
    | "openTranslateOptions"
    | "rightRailMode"
    | "selectWorkspaceTool"
    | "setAutoInpaintingEntryScope"
    | "setAutoInpaintingOptionsOpen"
    | "setExportOptionsOpen"
    | "setPeekOriginal"
    | "setRightRailMode"
    | "setShowBlockChrome"
    | "setShowTextBlocks"
    | "setStyleGuideOpen"
    | "setStyleGuideWorkId"
    | "openTextView"
    | "showBlockChrome"
    | "showTextBlocks"
    | "stageTool"
    | "translationFlowActive"
  > &
    Partial<
      Pick<
        AppSessionViewModel["uiState"],
        "openExportOptions" | "chatOpen" | "openChat" | "setChatOpen"
      >
    >;
  workspaceHistory: Pick<
    AppSessionViewModel["workspaceHistory"],
    "busy" | "canRedo" | "canUndo" | "redo" | "redoLabel" | "undo" | "undoLabel"
  >;
};

export function createRightRailProps(
  model: RightRailViewModel,
): RightRailProps {
  const {
    bridgeActions,
    core,
    derivedState,
    inpaintingBridge,
    persistence,
    statusLog,
    uiState,
    workspaceHistory,
  } = model;
  const inpainting = inpaintingBridge.contextValue;
  return {
    ...createRightRailActions(model),
    ...resolveLinkedWorkspaceProps(model),
    ...createChatContext(model),
    blockReadingDirection: resolveRightRailReadingDirection(model),
    blockReadingSize: model.settingsDialog.settings?.ui?.blockReadingSize ?? 15,
    onBlockReadingSizeChange: (size) => {
      const settings = model.settingsDialog.settings;
      if (settings)
        void model.settingsDialog.saveSettingsQuietly?.({
          ...settings,
          ui: { ...settings.ui, blockReadingSize: size },
        });
    },
    brushColor: inpainting.brushColor,
    brushRadius: inpainting.brushRadius,
    canRedo: workspaceHistory.canRedo,
    canRunBubbleLayout: canRunRightRailBubbleLayout(model),
    canUndo: workspaceHistory.canUndo,
    compareAvailable: derivedState.peekAvailable,
    completionSoundMuted: model.completionSound.muted,
    completionSoundVolume: model.completionSound.volume,
    completionSoundTranslationMuted: model.completionSound.translationMuted,
    completionSoundSoundEffectMuted: model.completionSound.soundEffectMuted,
    completionSoundSourceErasingMuted: model.completionSound.sourceErasingMuted,
    completionSoundResearchMuted: model.completionSound.researchMuted,
    completionSoundFailureMuted: model.completionSound.failureMuted,
    currentChapter: core.currentChapter,
    editorDisabled: isRightRailEditorDisabled(model),
    exclusiveActivityActive:
      Boolean(model.operationActivity?.active) ||
      Boolean(model.importShareModal?.importBusy),
    flowActive: uiState.translationFlowActive,
    jobActive: isRightRailJobActive(model),
    jobState: core.jobState,
    operationActivity: model.operationActivity?.activity ?? null,
    maskStrokeCount: inpainting.maskStrokeCount,
    codexErasureAvailable: inpainting.codexErasureAvailable,
    codexErasureBusy: inpainting.codexErasureBusy,
    peeking: derivedState.showingOriginalPeek,
    progressSnapshot: derivedState.progressSnapshot,
    redoLabel: workspaceHistory.redoLabel,
    resetAvailable: Boolean(derivedState.selectedPage?.inpaintedImagePath),
    rightRailMode: uiState.rightRailMode,
    selectedBlock: derivedState.selectedBlock,
    selectedBlockId: core.selectedBlockId,
    selectedBlockIds: core.selectedBlockIds ?? [],
    selectedPage: derivedState.selectedPage,
    saveStatus: persistence.saveStatus,
    showBlockChrome: uiState.showBlockChrome,
    showProgressBar: derivedState.showProgressBar,
    showTextBlocks: uiState.showTextBlocks,
    stageTool: uiState.stageTool,
    statusEntries: statusLog.statusEntries,
    statusLines: statusLog.statusLines,
    undoLabel: workspaceHistory.undoLabel,
    onCancelJob: bridgeActions.cancelJob,
    onClearStatusLines: () => {
      statusLog.clearStatusLines();
      model.operationActivity?.clearTerminal();
    },
    onCancelOperation: () => void model.operationActivity?.cancel(),
    onCompletionSoundChange: model.completionSound.setPreferences,
    onOpenErrorReport: openManualErrorReport,
  };
}

function resolveRightRailReadingDirection(model: RightRailViewModel) {
  const work = model.core.library?.works.find(
    (candidate) => candidate.id === model.core.currentChapter?.workId,
  );
  return resolveReadingDirection(
    work?.readingDirection,
    resolveSourceReadingDirection(
      model.settingsDialog.settings?.translation?.sourceLanguage,
    ),
  );
}

/** Output-area result state; actions run the same commands as menus and palette. */
function resolveLinkedWorkspaceProps(model: RightRailViewModel) {
  const { commandRegistry, linkedWorkspace } = model;
  const chapter = model.core.currentChapter;
  return {
    linkedWorkspaceStatus: linkedWorkspace?.status ?? null,
    linkedWorkspaceViewBusy: linkedWorkspace?.viewBusy ?? false,
    linkedWorkspaceOrganizing: Boolean(
      chapter &&
      linkedWorkspace?.isOrganizing({
        workId: chapter.workId,
        chapterId: chapter.id,
      }),
    ),
    onViewLinkedResults:
      commandRegistry?.byId["view-linked-results"].run ??
      (() => void linkedWorkspace?.viewResults()),
    onRetryLinkedResults: commandRegistry?.byId["organize-linked-results"].run,
    onOpenPreviousLinkedResults:
      commandRegistry?.byId["open-previous-linked-results"].run ??
      (() => void linkedWorkspace?.openPreviousFolder()),
  };
}

function canRunRightRailBubbleLayout(model: RightRailViewModel): boolean {
  const page = model.derivedState.selectedPage;
  return Boolean(page?.inpaintedImagePath && page.blocks.length);
}

function isRightRailEditorDisabled(model: RightRailViewModel): boolean {
  return (
    model.derivedState.selectedPageEditLocked || model.workspaceHistory.busy
  );
}

function isRightRailJobActive(model: RightRailViewModel): boolean {
  return (
    model.inpaintingBridge.contextValue.jobActive ||
    model.uiState.translationFlowActive ||
    model.workspaceHistory.busy
  );
}

function createRightRailActions({
  commandRegistry,
  blockEditingActions,
  core,
  inpaintingActions,
  inpaintingBridge,
  persistence,
  retranslatePage,
  uiState,
  workspaceHistory,
}: RightRailViewModel) {
  const inpainting = inpaintingBridge.contextValue;
  const selectBlock = (blockId: string): void => {
    core.selectedBlockIdRef.current = blockId;
    core.setSelectedBlockId(blockId);
    core.setSelectedBlockIds([blockId]);
  };
  return {
    aiUnavailable: inpainting.aiUnavailable,
    onBrushColorChange: inpainting.onBrushColorChange,
    onBrushRadiusChange: inpainting.onBrushRadiusChange,
    onAdjustPatternMask: inpainting.onAdjustPatternMask ?? (() => undefined),
    onClearPatternMask: inpainting.onClearPatternMask,
    onChangeBlockSelection: (
      blockIds: string[],
      primaryBlockId: string | null,
    ) => {
      core.selectedBlockIdRef.current = primaryBlockId;
      core.setSelectedBlockId(primaryBlockId);
      core.setSelectedBlockIds(blockIds);
      if (blockIds.length > 1) uiState.setRightRailMode("block-editor");
    },
    onOpenAutoInpaintingOptions: (scope: AutoInpaintingEntryScope) => {
      prepareAutoInpainting(core, uiState, scope);
    },
    onOpenBlockEditor: (blockId: string) => {
      selectBlock(blockId);
      uiState.setRightRailMode("block-editor");
    },
    onOpenExport: () => openExportOptions(uiState, "raster"),
    onOpenPsdExport: () => openExportOptions(uiState, "psd"),
    onReviewResults: () => uiState.setRightRailMode("page-blocks"),
    onRetryPage: (pageId: string) => void retranslatePage(pageId),
    onOpenStyleGuide:
      commandRegistry?.byId["open-work-context"].run ??
      (() => {
        uiState.setStyleGuideWorkId(null);
        uiState.setStyleGuideOpen(true);
      }),
    onOpenTextView: () => uiState.openTextView(),
    onOpenTranslateOptions: () => uiState.openTranslateOptions(),
    onPeekToggle: inpainting.onPeekToggle,
    onMoveBlockInReadingOrder: (blockId: string, direction: -1 | 1) => {
      selectBlock(blockId);
      blockEditingActions.moveSelectedBlockInReadingOrder?.(direction, blockId);
    },
    onRedo: () => void workspaceHistory.redo(),
    onResetPage: () => {
      uiState.setPeekOriginal(false);
      void inpaintingActions.revertInpainting("page");
    },
    onRunBubbleLayout: () => void inpaintingActions.runBubbleLayout(),
    onRunDrawnPattern: inpainting.onRunDrawnPattern,
    onRetrySave: () => void persistence.saveNow(),
    onSelectBlock: (blockId: string) => {
      selectBlock(blockId);
      uiState.setRightRailMode("page-blocks");
    },
    onSortReadingOrder:
      blockEditingActions.sortPageReadingOrder ?? (() => undefined),
    onToggleBlocks: () => uiState.setShowTextBlocks((visible) => !visible),
    onToggleChrome: () => uiState.setShowBlockChrome((visible) => !visible),
    onUndo: () => void workspaceHistory.undo(),
    onUpdateBlock: blockEditingActions.updateBlock,
  };
}

function openExportOptions(
  uiState: RightRailViewModel["uiState"],
  kind: "raster" | "psd",
): void {
  if (uiState.openExportOptions) {
    uiState.openExportOptions(kind);
    return;
  }
  uiState.setExportOptionsOpen(true);
}

function prepareAutoInpainting(
  core: RightRailViewModel["core"],
  uiState: RightRailViewModel["uiState"],
  scope: AutoInpaintingEntryScope,
): void {
  core.setRegionSelection(null);
  uiState.selectWorkspaceTool("select");
  uiState.setPeekOriginal(false);
  uiState.setAutoInpaintingEntryScope(scope);
  uiState.setAutoInpaintingOptionsOpen(true);
}

function createChatContext(model: RightRailViewModel) {
  const chapter = model.core.currentChapter;
  const page = model.derivedState.selectedPage;
  return {
    chatOpen: Boolean(model.uiState.chatOpen),
    onOpenChat: model.uiState.openChat,
    onCloseChat: () => model.uiState.setChatOpen?.(false),
    chatContext: {
      ...chatPageContext(chapter, page),
      workTitle:
        model.core.library?.works.find(
          (work) => work.id === model.core.currentChapter?.workId,
        )?.title ?? null,
      blockIds: model.core.selectedBlockIds ?? [],
    },
  };
}
function chatPageContext(
  chapter: RightRailViewModel["core"]["currentChapter"],
  page: RightRailViewModel["derivedState"]["selectedPage"],
) {
  return {
    workId: chapter?.workId ?? null,
    chapterId: chapter?.id ?? null,
    chapterTitle: chapter ? chapter.title : null,
    pageId: page?.id ?? null,
    pageNumber:
      page && chapter ? chapter.pageOrder.indexOf(page.id) + 1 || null : null,
    revision: page ? createPageRevision(page) : null,
  };
}
