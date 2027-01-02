import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  createPanelSelectionKey,
  type PanelCommand,
} from "../../../shared/panelBridgeTypes";
import { useWorkspaceWheelZoom } from "../hooks/useWorkspaceWheelZoom";
import { useLibraryDropImport } from "../hooks/useLibraryDropImport";
import { usePanelBridgeHost } from "../panels/usePanelBridgeHost";
import { createAppSessionViewProps } from "./session/createAppSessionViewProps";
import { buildPanelSyncState } from "./session/buildPanelSyncState";
import type { AppSessionViewProps } from "./session/AppSessionView";
import { useAppSessionShortcuts } from "./session/useAppSessionShortcuts";
import {
  useChapterSessionController,
  type ChapterSessionController,
} from "./session/useChapterSessionController";
import {
  useInpaintingController,
  type InpaintingController,
} from "./session/useInpaintingController";
import {
  useTranslationController,
  type TranslationController,
} from "./session/useTranslationController";
import { dispatchPanelCommand } from "./session/panelCommandDispatcher";
import { createStylePresetDeleteAction } from "./session/createStylePresetDeleteAction";
import {
  createStylePresetRenameAction,
  createStylePresetOverwriteAction,
  createStylePresetSaveAction,
} from "./session/createStylePresetSaveAction";
import type { WorkspaceWheelZoomGesture } from "../lib/workspaceZoom";
import { useLinkedWorkspaceActivityReporter } from "../hooks/useLinkedWorkspaceActivityReporter";
import type { QueueOptions } from "../hooks/useModelTaskQueue";

type SessionModel = AppSessionViewProps & { queueOptions: QueueOptions };
export function useAppSessionModel(): SessionModel {
  const chapter = useChapterSessionController();
  const linkedWorkspaceChapterIds = useMemo(
    () => chapter.core.library.works.flatMap((work) => work.chapterOrder),
    [chapter.core.library.works],
  );
  useLinkedWorkspaceActivityReporter(linkedWorkspaceChapterIds);
  const clearRetouchHistoryRef = useRef<() => void>(() => undefined);
  const clearRetouchHistory = useCallback(
    () => clearRetouchHistoryRef.current(),
    [],
  );
  const translation = useTranslationController(chapter, clearRetouchHistory);
  const inpainting = useInpaintingController(chapter, translation);
  const queueOptions = sessionTaskQueueOptions(
    chapter,
    translation,
    inpainting,
  );
  const libraryDrop = useSessionLibraryDrop(chapter, translation);
  useEffect(() => {
    clearRetouchHistoryRef.current = inpainting.clearRetouchHistory;
  }, [inpainting.clearRetouchHistory]);

  useAppSessionShortcuts({ chapter, inpainting, translation });
  useWorkspaceWheelZoom({
    workspacePanelRef: chapter.core.workspacePanelRef,
    zoom: (gesture) => dispatchWorkspaceWheelZoom(chapter, gesture),
    fitHeight: () => chapter.uiState.setWorkspaceFitMode("height"),
    overrides: chapter.settingsDialog.settings?.keybindings,
  });
  const applyPanelCommand = usePanelCommandHandler(
    chapter,
    translation,
    inpainting,
  );

  const panelBridge = usePanelBridgeHost({
    syncState: buildPanelSyncState({
      blockEditingActions: translation.blockEditingActions,
      core: chapter.core,
      derivedState: chapter.derivedState,
      inpaintingBridge: inpainting.inpaintingBridge,
      settingsDialog: chapter.settingsDialog,
      uiState: chapter.uiState,
      workspaceHistory: translation.workspaceHistory,
    }),
    onCommand: applyPanelCommand,
  });

  const view = createAppSessionViewProps({
    blockEditingActions: translation.blockEditingActions,
    bridgeActions: chapter.bridgeActions,
    completionSound: chapter.completionSound,
    commandRegistry: inpainting.commandRegistry,
    confirmController: chapter.confirmController,
    core: chapter.core,
    derivedState: chapter.derivedState,
    guidePreference: chapter.guidePreference,
    importShareActions: translation.importShareActions,
    importShareModal: chapter.importShareModal,
    inpaintingActions: inpainting.inpaintingActions,
    inpaintingBridge: inpainting.inpaintingBridge,
    libraryActions: chapter.libraryActions,
    mergeLiveChapter: chapter.mergeLiveChapter,
    linkedWorkspace: chapter.linkedWorkspace,
    operationActivity: chapter.operationActivity,
    libraryDrop,
    panelBridge,
    persistence: chapter.persistence,
    pageNavigationHandlers: inpainting.pageNavigationHandlers,
    pointerHandlers: inpainting.pointerHandlers,
    retranslatePage: translation.retranslatePage,
    settingsDialog: chapter.settingsDialog,
    statusLog: chapter.statusLog,
    translationActions: translation.translationActions,
    uiState: chapter.uiState,
    updateCurrentChapter: translation.updateCurrentChapter,
    workspaceHistory: translation.workspaceHistory,
  });
  return { ...view, queueOptions };
}

function sessionTaskQueueOptions(
  chapter: ChapterSessionController,
  translation: TranslationController,
  inpainting: InpaintingController,
) {
  const { contextValue } = inpainting.inpaintingBridge;
  return {
    busy: Boolean(
      chapter.derivedState.modelResourceBusy ||
      chapter.uiState.jobFlowActive ||
      contextValue.jobActive ||
      contextValue.retouchBusy ||
      chapter.operationActivity.active ||
      chapter.importShareModal.importBusy ||
      chapter.uiState.redactionPreparationRequest,
    ),
    flowActive: chapter.uiState.jobFlowActiveRef,
    library: chapter.core.library,
    provider: chapter.settingsDialog.settings?.modelProvider,
    translation: translation.translationActions,
    erase: inpainting.inpaintingActions.runInpaintingSelection,
    pushStatus: chapter.statusLog.pushStatus,
  };
}

function useSessionLibraryDrop(
  chapter: ChapterSessionController,
  translation: TranslationController,
) {
  return useLibraryDropImport({
    blocked:
      chapter.dropImportModalBlocked ||
      Boolean(translation.translationActions.regionTranslationDialog) ||
      chapter.uiState.translationFlowActive ||
      translation.workspaceHistory.busy ||
      chapter.importShareModal.importBusy,
    pushStatus: chapter.statusLog.pushStatus,
    setImportPreview: chapter.importShareModal.setImportPreview,
    setTranslationSourceOpen: chapter.importShareModal.setTranslationSourceOpen,
  });
}

function dispatchWorkspaceWheelZoom(
  chapter: ChapterSessionController,
  gesture: WorkspaceWheelZoomGesture,
): void {
  const controller = chapter.core.workspaceZoomControllerRef.current;
  if (controller) controller.zoomAtPointer(gesture);
  else if (gesture.direction === "in") chapter.uiState.zoomInWorkspace();
  else chapter.uiState.zoomOutWorkspace();
}

function createPanelStylePresetActions(chapter: ChapterSessionController) {
  const model = {
    derivedState: chapter.derivedState,
    settingsDialog: chapter.settingsDialog,
    statusLog: chapter.statusLog,
  };
  return {
    createStylePreset: createStylePresetSaveAction(model),
    deleteStylePreset: createStylePresetDeleteAction(model),
    overwriteStylePreset: createStylePresetOverwriteAction(model),
    renameStylePreset: createStylePresetRenameAction(model),
  };
}

function openConditionalBatchSuggestion(
  chapter: ChapterSessionController,
  find: string,
  replace: string,
): void {
  chapter.uiState.setConditionalBatchInitialFind(find);
  chapter.uiState.setConditionalBatchInitialReplace(replace);
  chapter.uiState.setConditionalBatchOpen(true);
}

/** The block set a panel command acts on; the active block when none. */
function usePanelSelectionIds(
  chapter: ChapterSessionController,
  selectedBlockId: string | null,
): string[] {
  const derived = chapter.derivedState.selectedBlockIds;
  return useMemo(
    () =>
      derived.length > 0 ? derived : selectedBlockId ? [selectedBlockId] : [],
    [derived, selectedBlockId],
  );
}

function usePanelCommandHandler(
  chapter: ChapterSessionController,
  translation: TranslationController,
  inpainting: InpaintingController,
): (command: PanelCommand) => void {
  const actions = translation.blockEditingActions;
  const busy =
    chapter.derivedState.selectedPageEditLocked ||
    translation.workspaceHistory.busy;
  const selectedBlockId = chapter.derivedState.selectedBlock?.id ?? null;
  const selectedBlockIds = usePanelSelectionIds(chapter, selectedBlockId);
  const selectionKey = createPanelSelectionKey(selectedBlockIds);
  const selectWorkspaceTool = chapter.uiState.selectWorkspaceTool;
  const setBlockLibraryOpen = chapter.uiState.setBlockLibraryOpen;
  const setFontManagerOpen = chapter.uiState.setFontManagerOpen;
  const openSettings = chapter.settingsDialog.openSettings;
  const startAreaTranslate =
    inpainting.commandRegistry.byId["translate-region"].run;
  const runInpainting = inpainting.inpaintingActions.runInpainting;
  const runBubbleLayout = inpainting.inpaintingActions.runBubbleLayout;
  const presetActions = createPanelStylePresetActions(chapter);
  return useCallback(
    (command: PanelCommand) => {
      dispatchPanelCommand({
        actions: {
          ...actions,
          eraseBlockOriginal: (blockId) => void runInpainting("page", blockId),
          fitBlockBubble: (blockId) => void runBubbleLayout(blockId),
          applySelectionBubblePadding: (paddingRatio) => {
            if (selectedBlockIds.length === 0) return;
            void runBubbleLayout(undefined, {
              blockIds: selectedBlockIds,
              paddingRatio,
            });
          },
          deleteStylePreset: (presetId) =>
            void presetActions.deleteStylePreset(presetId),
          createStylePreset: (input) =>
            void presetActions.createStylePreset(input),
          openStylePresetManager: () => void openSettings("style-presets"),
          openFontManager: () => setFontManagerOpen(true),
          overwriteStylePreset: (presetId) =>
            void presetActions.overwriteStylePreset(presetId),
          renameStylePreset: (presetId, name) =>
            void presetActions.renameStylePreset(presetId, name),
          openBlockLibrary: () => setBlockLibraryOpen(true),
          suggestConsistentEdit: (find, replace) =>
            openConditionalBatchSuggestion(chapter, find, replace),
          setLetteringTool: chapter.uiState.setLetteringTool,
          selectWorkspaceTool,
          startAreaTranslate,
        },
        busy,
        command,
        selectedBlockId,
        selectionKey,
      });
    },
    [
      actions,
      busy,
      chapter,
      presetActions,
      openSettings,
      runBubbleLayout,
      runInpainting,
      selectedBlockId,
      selectedBlockIds,
      selectionKey,
      selectWorkspaceTool,
      setBlockLibraryOpen,
      setFontManagerOpen,
      startAreaTranslate,
    ],
  );
}
