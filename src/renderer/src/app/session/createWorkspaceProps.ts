import {
  finishRegionBatch,
  regionBatchState,
  type RegionBatchControls,
} from "../../lib/regionBatchSelection";
import type { AppSessionViewProps } from "./AppSessionView";
import type { AppSessionViewModel } from "./appSessionViewModel";
import { isWorkspaceImageReadyForSelectedPage } from "./appSessionSelectors";
import { createOriginalImageOpacityProps } from "./createOriginalImageOpacityProps";
import { createWorkspaceSoundEffectReviewProps } from "./createSoundEffectReviewViewProps";
import { createWorkspaceViewProps } from "./createWorkspaceViewProps";
import { isWorkspaceJobActive } from "./workspaceActivity";

export function createWorkspaceProps(
  model: AppSessionViewModel,
): AppSessionViewProps["workspaceProps"] {
  const {
    blockEditingActions,
    commandRegistry,
    core,
    derivedState,
    libraryActions,
    pointerHandlers,
    settingsDialog,
    uiState,
    translationActions,
    workspaceHistory,
    libraryDrop,
  } = model;
  return {
    ...createWorkspaceViewProps(uiState),
    letteringRetouch: createLetteringRetouch(
      derivedState.selectedPageEditLocked || workspaceHistory.busy,
      uiState,
      blockEditingActions.updateSelectedBlock,
    ),
    commandLabels: commandRegistry.labels,
    onToggleRegionTranslation: commandRegistry.byId["translate-region"].run,
    wheelZoomSensitivityPercent:
      settingsDialog.settings?.ui?.wheelZoomSensitivityPercent ?? 1,
    interactionPreviewStore: pointerHandlers.interactionPreviewStore,
    imageRef: core.imageRef,
    brushColor: uiState.inpaintingPaintColor,
    jobActive: isWorkspaceJobActive(
      derivedState,
      workspaceHistory,
      libraryDrop,
    ),
    jobState: core.jobState,
    maskStrokes: derivedState.patternMaskStrokes,
    lastRetouchTool: uiState.lastRetouchTool,
    ...createOriginalImageOpacityProps({ derivedState, uiState }),
    ...createWorkspaceInteractionProps({
      commandRegistry,
      blockEditingActions,
      core,
      pointerHandlers,
      uiState,
    }),
    onOpenBatchImport: commandRegistry.byId["open-batch"].run,
    onOpenSettings: commandRegistry.byId["open-settings"].run,
    onOpenShareImport: commandRegistry.byId["open-share-import"].run,
    onOpenTranslationSource: commandRegistry.byId["open-translate-source"].run,
    progressSnapshot: derivedState.progressSnapshot,
    ...createRegionSelectionProps(model),
    retouchCursor: model.inpaintingBridge.retouchCursor,
    retouchOriginalImageDataUrl: derivedState.selectedPageOriginalImageDataUrl,
    selectedBlockId: core.selectedBlockId,
    selectedBlockIds: derivedState.selectedBlockIds,
    selectedPage: derivedState.selectedPage,
    selectedPageImageDataUrl: derivedState.workspaceImageDataUrl,
    selectedPageImageLoading: derivedState.workspaceImageLoading,
    selectedPageImagePageId: derivedState.workspaceImagePageId,
    showBlockChrome: uiState.showBlockChrome,
    showTextBlocks: uiState.showTextBlocks,
    ...createWorkspaceSoundEffectReviewProps({
      derivedState,
      libraryActions,
      settingsDialog,
      uiState,
      translationActions,
    }),
    showingOriginalPeek: derivedState.showingOriginalPeek,
    stageRef: core.stageRef,
    stageSize: derivedState.stageSize,
    stageTool: uiState.stageTool,
    stageToolbarHidden: uiState.stageToolbarHidden,
    workspacePanelRef: core.workspacePanelRef,
    workspaceZoomControllerRef: core.workspaceZoomControllerRef,
  };
}

function createWorkspaceInteractionProps({
  commandRegistry,
  blockEditingActions,
  core,
  pointerHandlers,
  uiState,
}: Pick<
  AppSessionViewModel,
  | "blockEditingActions"
  | "core"
  | "pointerHandlers"
  | "uiState"
  | "commandRegistry"
>) {
  return {
    hasLibraryWorks: Boolean(core.library.works.length),
    onBlockPointerDown: (
      ...args: Parameters<typeof pointerHandlers.onBlockPointerDown>
    ) => {
      uiState.resetEditorTextSelection();
      pointerHandlers.onBlockPointerDown(...args);
    },
    onEditBlockText: commandRegistry.byId["edit-block-text"].run,
    onWarpTransformCommit: (
      blockId: Parameters<typeof blockEditingActions.updateBlock>[0],
      transform: Parameters<
        typeof blockEditingActions.updateBlock
      >[1]["warpTransform"],
    ) => blockEditingActions.updateBlock(blockId, { warpTransform: transform }),
    onApplyBubbleLayoutDraft: pointerHandlers.applyBubbleLayoutDraft,
    onCancelBubbleLayoutDraft: pointerHandlers.cancelBubbleLayoutDraft,
    onSelectStageTool: (
      tool: Parameters<typeof uiState.selectWorkspaceTool>[0],
    ) => {
      if (tool === "clone" || tool === "heal") {
        commandRegistry.run(
          tool === "clone" ? "retouch-tool-clone" : "retouch-tool-heal",
        );
        return;
      }
      core.setRegionSelection(null);
      uiState.selectWorkspaceTool(tool);
    },
    onStagePointerDown: pointerHandlers.onStagePointerDown,
    onStagePointerLeave: pointerHandlers.onStagePointerLeave,
    onStagePointerMove: pointerHandlers.onStagePointerMove,
    onStagePointerUp: pointerHandlers.onStagePointerUp,
    onUndoBubbleLayoutPoint: pointerHandlers.undoBubbleLayoutPoint,
    onToggleStageToolbarHidden: () =>
      uiState.setStageToolbarHidden((hidden) => !hidden),
  };
}

function createLetteringRetouch(
  locked: boolean,
  uiState: AppSessionViewModel["uiState"],
  onUpdate: AppSessionViewModel["blockEditingActions"]["updateSelectedBlock"],
) {
  if (locked || uiState.stageTool !== "select") return undefined;
  return {
    tool: uiState.letteringTool,
    onUpdate,
  };
}
function createRegionSelectionProps({
  core,
  translationActions,
  derivedState,
  inpaintingBridge,
}: AppSessionViewModel) {
  return {
    regionBatch: createBatchControls({
      core,
      translationActions,
      derivedState,
    }),
    regionSelectionActive: Boolean(core.regionSelection?.active),
    regionTranslationAvailable:
      isWorkspaceImageReadyForSelectedPage(derivedState) &&
      !inpaintingBridge.contextValue.aiUnavailable,
    regionSelectionRect: derivedState.regionSelectionRect,
  };
}
function createBatchControls({
  core,
  translationActions,
  derivedState,
}: Pick<AppSessionViewModel, "core" | "translationActions" | "derivedState">):
  RegionBatchControls | undefined {
  const selection = core.regionSelection?.batch;
  if (!selection || selection.pageId !== derivedState.selectedPage?.id)
    return undefined;
  const disabled =
    !!selection.pending ||
    derivedState.selectedPageEditLocked ||
    !isWorkspaceImageReadyForSelectedPage(derivedState);
  const change: RegionBatchControls["change"] = (next) =>
    core.setRegionSelection((current) =>
      current?.batch === selection ? next && regionBatchState(next) : current,
    );
  return {
    selection,
    disabled,
    change,
    run: async () => {
      if (disabled || !selection.items.length) return;
      const pending = { ...selection, pending: true };
      change(pending);
      const result = await translationActions.translateSelectedRegions(
        selection.items.map(({ id, bbox }) => ({ id, bbox })),
      );
      const next = finishRegionBatch(selection, result);
      core.setRegionSelection((current) =>
        current?.batch === pending ? next && regionBatchState(next) : current,
      );
    },
  };
}
