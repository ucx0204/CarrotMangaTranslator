import { useMcpEditorSync } from "../../hooks/useMcpEditorSync";
import { useChapterPersistence } from "../../hooks/useChapterPersistence";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useEventCallback } from "../../hooks/useEventCallback";
import { libraryGateway } from "../../api/libraryGateway";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useJobEvents } from "../../hooks/useJobEvents";
import { useLibraryActions } from "../../hooks/useLibraryActions";
import { useLiveChapterSync } from "../../hooks/useLiveChapterSync";
import { useStatusLog } from "../../hooks/useStatusLog";
import { useCompletionSoundController } from "../../hooks/useCompletionSound";
import { toast } from "../../lib/toastStore";
import {
  openErrorReport,
  useErrorReportIncident,
} from "../../lib/errorReportStore";
import { resolveSessionModalState } from "./appSessionSelectors";
import { useAppSessionBridgeActions } from "./useAppSessionBridgeActions";
import {
  useAppSessionCoreState,
  type AppSessionCoreState,
} from "./useAppSessionCoreState";
import { useAppSessionDerivedState } from "./useAppSessionDerivedState";
import { useAppSessionLifecycleEffects } from "./useAppSessionLifecycleEffects";
import { useAppSessionUiState } from "./useAppSessionUiState";
import { useModalController } from "./useModalController";
import { useLinkedWorkspaceController } from "../../hooks/useLinkedWorkspaceController";
import { useAppOperationActivity } from "../../hooks/useAppOperationActivity";
import { useAppActivities } from "../../hooks/useAppActivities";
import {
  usePageEditHandoff,
  usePageInputActivity,
} from "../../hooks/usePageEditHandoff";

export function useChapterSessionController() {
  const core = useAppSessionCoreState();
  const activities = useAppActivities();
  const activeInputPages = usePageInputActivity(
    core.currentChapter?.id,
    core.selectedPageId,
    activities,
    "handoff",
  );
  const { currentChapter, library } = core;
  const statusLog = useStatusLog({ currentChapter, library });
  const uiState = useAppSessionUiState();
  const completionSound = useCompletionSoundController();
  const errorReportIncident = useErrorReportIncident();
  usePruneRemovedPageMasks(core.currentChapter, uiState);
  const modalController = useModalController({
    pushStatus: statusLog.pushStatus,
    uiState,
  });
  const operationActivity = useAppOperationActivity({
    appendStatusLine: statusLog.appendStatusLine,
    onBackupPreviewReady: useEventCallback(() =>
      modalController.settingsDialog.openSettings("general"),
    ),
  });
  const recoverUnavailableImage = useUnavailableChapterImageRecovery(
    core,
    (latest) => runtime.mergeLiveChapter(latest),
  );
  const derivedState = useAppSessionDerivedState({
    recoverUnavailableImage,
    activities,
    activeInputPages,
    currentChapter: core.currentChapter,
    imageRef: core.imageRef,
    inpaintingTool: uiState.inpaintingTool,
    jobFlowActive: uiState.jobFlowActive,
    jobState: core.jobState,
    modelProvider: modalController.settingsDialog.settings?.modelProvider,
    patternMaskStrokesByPage: uiState.patternMaskStrokesByPage,
    peekOriginal: uiState.peekOriginal,
    regionSelection: core.regionSelection,
    selectedBlockId: core.selectedBlockId,
    selectedBlockIds: core.selectedBlockIds,
    selectedPageId: core.selectedPageId,
  });
  const runtime = useChapterRuntimeController({
    core,
    completionSound,
    derivedState,
    modalController,
    errorReportIncident,
    statusLog,
    uiState,
  });
  usePageEditHandoff(
    activities,
    runtime.persistence.savePageNow,
    core.currentChapter
      ? {
          chapterId: core.currentChapter.id,
          pageIds: core.currentChapter.pages.map((page) => page.id),
        }
      : undefined,
  );

  return {
    ...modalController,
    ...runtime,
    completionSound,
    operationActivity,
    core,
    derivedState,
    statusLog,
    uiState,
  };
}

function useUnavailableChapterImageRecovery(
  core: Pick<AppSessionCoreState, "currentChapterRef">,
  merge: (chapter: NonNullable<AppSessionCoreState["currentChapter"]>) => void,
): (pageId: string, imagePath: string) => Promise<boolean> {
  const imageRecoveryRead = useRef<{
    chapterId: string;
    read: ReturnType<typeof libraryGateway.openChapter>;
  } | null>(null);
  return useEventCallback(async (pageId, imagePath) => {
    const currentChapter = core.currentChapterRef.current;
    if (!currentChapter || !currentChapter.id) return true;
    const chapterId = currentChapter.id;
    const read =
      imageRecoveryRead.current?.chapterId === chapterId
        ? imageRecoveryRead.current.read
        : libraryGateway.openChapter(chapterId, currentChapter.workId);
    imageRecoveryRead.current = { chapterId, read };
    try {
      const latest = await read;
      if (
        latest.id !== chapterId ||
        core.currentChapterRef.current?.id !== chapterId
      )
        return true;
      const page = latest.pages.find((page) => page.id === pageId);
      if (
        !page ||
        [page.imagePath, page.inpaintedImagePath].includes(imagePath)
      )
        return false;
      merge(latest);
      return true;
    } finally {
      if (imageRecoveryRead.current?.read === read)
        imageRecoveryRead.current = null;
    }
  });
}

function usePruneRemovedPageMasks(
  currentChapter: AppSessionCoreState["currentChapter"],
  uiState: ReturnType<typeof useAppSessionUiState>,
): void {
  const { setPatternMaskStrokesByPage } = uiState;
  const chapterId = currentChapter?.id ?? null;
  const pageIdsKey =
    currentChapter?.pages.map((page) => page.id).join("\u0000") ?? "";
  useEffect(() => {
    if (!chapterId) return;
    const pageIds = new Set(pageIdsKey ? pageIdsKey.split("\u0000") : []);
    setPatternMaskStrokesByPage((current) => {
      const validEntries = Object.entries(current).filter(([pageId]) =>
        pageIds.has(pageId),
      );
      return validEntries.length === Object.keys(current).length
        ? current
        : Object.fromEntries(validEntries);
    });
  }, [chapterId, pageIdsKey, setPatternMaskStrokesByPage]);
}

export type ChapterSessionController = ReturnType<
  typeof useChapterSessionController
>;

type ChapterRuntimeArgs = Pick<
  ChapterSessionController,
  "derivedState" | "statusLog" | "uiState"
> & {
  completionSound: ReturnType<typeof useCompletionSoundController>;
  core: AppSessionCoreState;
  errorReportIncident: ReturnType<typeof useErrorReportIncident>;
  modalController: Pick<
    ChapterSessionController,
    "confirmController" | "importShareModal" | "settingsDialog"
  >;
};

// eslint-disable-next-line max-lines-per-function -- chapter persistence, linked sync, live merge, and library actions must share one hook call order
function useChapterRuntimeController({
  core,
  completionSound,
  derivedState,
  errorReportIncident,
  modalController,
  statusLog,
  uiState,
}: ChapterRuntimeArgs) {
  const { t } = useTranslation("renderer");
  const { patternMaskStrokesByPage, setPatternMaskStrokesByPage } = uiState;
  const hasPendingInpaintingMask = useMemo(
    () => hasPendingMasks(patternMaskStrokesByPage),
    [patternMaskStrokesByPage],
  );
  const clearPendingInpaintingMasks = useCallback(
    () => setPatternMaskStrokesByPage({}),
    [setPatternMaskStrokesByPage],
  );
  const persistence = useNotifyingChapterPersistence(core, statusLog, t);
  const linkedWorkspace = useLinkedWorkspaceController({
    currentChapter: core.currentChapter,
    currentPageId: core.selectedPageId,
    library: core.library,
    pushStatus: statusLog.pushStatus,
    saveNow: persistence.saveNow,
  });
  const bridgeActions = useAppSessionBridgeActions(
    statusLog.pushStatus,
    uiState.requestJobFlowCancellation,
    core.jobState.id,
  );
  const libraryActions = useLibraryActions({
    askConfirm: modalController.confirmController.askConfirm,
    clearDirtyTracking: persistence.clearDirtyTracking,
    currentChapter: core.currentChapter,
    currentChapterRef: core.currentChapterRef,
    dirty: persistence.dirty,
    hasPendingInpaintingMask,
    patternMaskStrokesByPage,
    library: core.library,
    pushStatus: statusLog.pushStatus,
    clearPendingInpaintingMasks,
    onChapterOpened: uiState.resetChapterScopedUi,
    resetSaveBaseline: persistence.resetSaveBaseline,
    saveNow: persistence.saveNow,
    setCurrentChapter: core.setCurrentChapter,
    setLibrary: core.setLibrary,
    setSelectedBlockId: core.setSelectedBlockId,
    setSelectedPageId: core.setSelectedPageId,
  });
  const modalState = resolveRuntimeModalState({
    errorReportIncident,
    libraryActions,
    modalController,
    uiState,
  });
  const mergeLiveChapter = useLiveChapterSync({
    currentChapter: core.currentChapter,
    currentChapterRef: core.currentChapterRef,
    dirtyPageIdsRef: persistence.dirtyPageIdsRef,
    replaceDirtyPageIds: persistence.replaceDirtyPageIds,
    selectedBlockId: core.selectedBlockId,
    selectedBlockIdRef: core.selectedBlockIdRef,
    selectedPageId: core.selectedPageId,
    selectedPageIdRef: core.selectedPageIdRef,
    setCurrentChapter: core.setCurrentChapter,
    setSelectedBlockId: core.setSelectedBlockId,
    setSelectedPageId: core.setSelectedPageId,
  });
  useMcpEditorSync({
    setLibrary: core.setLibrary,
    currentChapterRef: core.currentChapterRef,
    dirtyPageIdsRef: persistence.dirtyPageIdsRef,
    hasPendingInpaintingMask,
    mergeLiveChapter,
  });
  useChapterRuntimeEffects({
    core,
    completionSound,
    derivedState,
    libraryActions,
    mergeLiveChapter,
    statusLog,
    uiState,
  });

  return {
    bridgeActions,
    dropImportModalBlocked: modalState.dropImportModalBlocked,
    libraryActions,
    linkedWorkspace,
    mergeLiveChapter,
    modalOpen: modalState.modalOpen,
    overlayModalsOpen: modalState.overlayModalsOpen,
    persistence,
  };
}

function useNotifyingChapterPersistence(
  core: AppSessionCoreState,
  statusLog: ChapterRuntimeArgs["statusLog"],
  t: TFunction<"renderer">,
): ReturnType<typeof useChapterPersistence> {
  return useChapterPersistence({
    currentChapter: core.currentChapter,
    currentChapterRef: core.currentChapterRef,
    onSaveError: (message) => {
      const localized = t("chapter.saveFailed", { message });
      statusLog.pushStatus(localized);
      toast.error(localized);
    },
    setCurrentChapter: core.setCurrentChapter,
  });
}

function hasPendingMasks(
  masks: ReturnType<typeof useAppSessionUiState>["patternMaskStrokesByPage"],
): boolean {
  return Object.values(masks).some((strokes) => strokes.length > 0);
}

type RuntimeModalStateArgs = {
  errorReportIncident: ReturnType<typeof useErrorReportIncident>;
  libraryActions: ReturnType<typeof useLibraryActions>;
  modalController: Pick<
    ReturnType<typeof useModalController>,
    "confirmController" | "importShareModal" | "settingsDialog"
  >;
  uiState: ReturnType<typeof useAppSessionUiState>;
};

function resolveRuntimeModalState({
  errorReportIncident,
  libraryActions,
  modalController,
  uiState,
}: RuntimeModalStateArgs): ReturnType<typeof resolveSessionModalState> {
  return resolveSessionModalState({
    commandPaletteOpen: uiState.commandPaletteOpen,
    overlayModalValues: [
      modalController.importShareModal.importModalOpen,
      modalController.importShareModal.webImportOpen &&
        !modalController.importShareModal.webImportBackgrounded,
      modalController.importShareModal.shareExportOpen,
      modalController.importShareModal.shareImportPreview,
      libraryActions.renameTarget,
      libraryActions.pageEditor,
      modalController.settingsDialog.settingsOpen,
      modalController.confirmController.confirmDialog,
      uiState.redactionPreparationRequest,
      uiState.letteringSelection,
      uiState.inpaintingGuideOpen,
      uiState.autoInpaintingOptionsOpen,
      uiState.exportOptionsOpen,
      uiState.textViewOpen,
      uiState.styleGuideOpen && !uiState.styleGuideBackgrounded,
      uiState.conditionalBatchOpen,
      uiState.translateOptionsOpen,
      uiState.retranslatePageId,
      errorReportIncident,
    ],
    shortcutHelpOpen: uiState.shortcutHelpOpen,
    translationSourceOpen:
      modalController.importShareModal.translationSourceOpen,
  });
}

function useChapterRuntimeEffects({
  core,
  completionSound,
  derivedState,
  libraryActions,
  mergeLiveChapter,
  statusLog,
  uiState,
}: Pick<
  ChapterSessionController,
  | "core"
  | "completionSound"
  | "derivedState"
  | "libraryActions"
  | "mergeLiveChapter"
  | "statusLog"
  | "uiState"
>): void {
  const { selectWorkspaceTool, setPeekOriginal, setRightRailMode } = uiState;
  const { setSelectedBlockIds } = core;
  const handleJobStart = useCallback(
    () => selectWorkspaceTool("select"),
    [selectWorkspaceTool],
  );
  const handlePageChange = useCallback(() => {
    setPeekOriginal(false);
    setRightRailMode("page-blocks");
    setSelectedBlockIds([]);
  }, [setPeekOriginal, setRightRailMode, setSelectedBlockIds]);
  const onJobTerminal = useAppSessionLifecycleEffects({
    currentChapter: core.currentChapter,
    jobState: core.jobState,
    onAudibleCompletion: completionSound.playCompletionSound,
    onJobStart: handleJobStart,
    onPageChange: handlePageChange,
    openErrorReport,
    refreshLibrary: libraryActions.refreshLibrary,
    resetChapterScopedUi: uiState.resetChapterScopedUi,
    selectedPageId: derivedState.selectedPage?.id ?? null,
    setRegionSelection: core.setRegionSelection,
    translationFlowActive: uiState.exclusiveFlowActive,
  });

  useJobEvents({
    appendStatusLine: statusLog.appendStatusLine,
    currentChapterRef: core.currentChapterRef,
    jobState: core.jobState,
    mergeLiveChapter,
    onJobTerminal,
    setLibrary: core.setLibrary,
    setJobState: core.setJobState,
    suppressTerminalEvents: uiState.exclusiveFlowActive,
  });
}
