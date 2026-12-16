import {
  useCallback,
  useRef,
  type MutableRefObject,
  type PointerEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { MangaPage } from "../../../shared/libraryTypes";
import {
  MIN_REGION_SELECTION_SIZE,
  isUsableRegionBbox,
} from "../../../shared/region";
import type { BBox } from "../../../shared/textTypes";
import type { InpaintingTool } from "../inpainting/inpaintingTypes";
import {
  regionSelectionToBbox,
  type RegionSelectionState,
} from "../lib/appHelpers";
import type { WorkspaceInteractionPreviewStore } from "../lib/workspaceInteractionPreview";
import {
  capturePointerSafely,
  releasePointerCaptureSafely,
} from "./workspacePointerCapture";
import {
  resolveNormalizedImagePoint,
  type PointerRect,
} from "./workspacePointerGeometry";

import { regionBatchState } from "../lib/regionBatchSelection";
import {
  useRegionBatchInteraction,
  beginRegionDrag,
  appendBatchRegion,
  updateBatchDrag,
  type ActiveRegionSelection,
} from "./useRegionBatchInteraction";

type UseWorkspaceRegionSelectionHandlersOptions = {
  getImagePointerRect: () => PointerRect | null;
  interactionPreviewStore: WorkspaceInteractionPreviewStore;
  jobActive: boolean;
  pushStatus: (line: string) => void;
  regionSelection: RegionSelectionState | null;
  selectedPage: MangaPage | null;
  regionTranslationReady: boolean;
  setInpaintingTool: (tool: InpaintingTool) => void;
  setRegionSelection: (
    updater:
      | RegionSelectionState
      | null
      | ((current: RegionSelectionState | null) => RegionSelectionState | null),
  ) => void;
  setSelectedBlockId: (blockId: string | null) => void;
  stageRef: RefObject<HTMLDivElement | null>;
  translateSelectedRegion: (bbox: BBox) => Promise<void>;
};

export function useWorkspaceRegionSelectionHandlers(
  options: UseWorkspaceRegionSelectionHandlersOptions,
): {
  cancelRegionSelection: () => boolean;
  onRegionPointerDown: (event: PointerEvent) => boolean;
  onRegionPointerMove: (event: PointerEvent) => boolean;
  onRegionPointerUp: (event: PointerEvent) => boolean;
  startRegionTranslationSelection: () => void;
} {
  const activeRef = useRef<ActiveRegionSelection | null>(null);
  const cancelRegionSelection = useCancelRegionSelection(options, activeRef);
  const startRegionTranslationSelection = useStartRegionTranslationSelection(
    options,
    cancelRegionSelection,
  );

  useRegionBatchInteraction(options, activeRef, cancelRegionSelection);
  return {
    cancelRegionSelection,
    onRegionPointerDown: useRegionPointerDown(options, activeRef),
    onRegionPointerMove: useRegionPointerMove(options, activeRef),
    onRegionPointerUp: useRegionPointerUp(options, activeRef),
    startRegionTranslationSelection,
  };
}

function useCancelRegionSelection(
  {
    interactionPreviewStore,
    pushStatus,
    regionSelection,
    setRegionSelection,
    stageRef,
  }: UseWorkspaceRegionSelectionHandlersOptions,
  activeRef: MutableRefObject<ActiveRegionSelection | null>,
): () => boolean {
  const { t } = useTranslation("renderer");
  return useCallback(() => {
    const active = activeRef.current;
    if (!regionSelection?.active && !active) {
      return false;
    }
    if (active) {
      releasePointerCaptureSafely(stageRef.current, active.pointerId);
      activeRef.current = null;
    }
    interactionPreviewStore.set({ regionSelectionRect: null });
    if (active?.batch) {
      setRegionSelection(regionBatchState(active.batch));
      return true;
    }
    setRegionSelection(null);
    pushStatus(t("regionTranslation.cancelledSelection"));
    return true;
  }, [
    activeRef,
    interactionPreviewStore,
    pushStatus,
    regionSelection?.active,
    setRegionSelection,
    stageRef,
    t,
  ]);
}

function useStartRegionTranslationSelection(
  {
    jobActive,
    pushStatus,
    regionTranslationReady,
    selectedPage,
    setInpaintingTool,
    setRegionSelection,
    setSelectedBlockId,
  }: UseWorkspaceRegionSelectionHandlersOptions,
  cancelRegionSelection: () => boolean,
): () => void {
  const { t } = useTranslation("renderer");
  return useCallback(() => {
    if (!selectedPage || !regionTranslationReady || jobActive) {
      return;
    }
    if (cancelRegionSelection()) {
      return;
    }
    setSelectedBlockId(null);
    setInpaintingTool("none");
    setRegionSelection({
      active: true,
      dragging: false,
      start: { x: 0, y: 0 },
      current: { x: 0, y: 0 },
    });
    pushStatus(t("regionTranslation.dragPrompt"));
  }, [
    cancelRegionSelection,
    jobActive,
    pushStatus,
    regionTranslationReady,
    selectedPage,
    setInpaintingTool,
    setRegionSelection,
    setSelectedBlockId,
    t,
  ]);
}

function useRegionPointerDown(
  {
    getImagePointerRect,
    selectedPage,
    interactionPreviewStore,
    regionTranslationReady,
    regionSelection,
    setRegionSelection,
    setSelectedBlockId,
    stageRef,
  }: UseWorkspaceRegionSelectionHandlersOptions,
  activeRef: MutableRefObject<ActiveRegionSelection | null>,
): (event: PointerEvent) => boolean {
  return useCallback(
    (event) => {
      if (!regionSelection?.active) {
        return false;
      }
      const batch = regionSelection.batch;
      if (activeRef.current || !stageRef.current) return true;
      if (!regionTranslationReady) {
        setRegionSelection(null);
        return true;
      }
      const active = beginRegionDrag(
        event,
        getImagePointerRect(),
        batch,
        selectedPage?.id,
      );
      if (!active) return true;
      event.preventDefault();
      event.stopPropagation();
      setSelectedBlockId(null);
      activeRef.current = active;
      const { targetId } = active;
      if (batch && targetId)
        setRegionSelection(
          regionBatchState({ ...batch, selectedId: targetId }),
        );
      else
        interactionPreviewStore.set({
          regionSelectionRect: selectionToBbox(activeRef.current),
        });
      capturePointerSafely(stageRef.current, event.pointerId);
      return true;
    },
    [
      activeRef,
      getImagePointerRect,
      interactionPreviewStore,
      regionTranslationReady,
      regionSelection,
      selectedPage?.id,
      setRegionSelection,
      setSelectedBlockId,
      stageRef,
    ],
  );
}

function useRegionPointerMove(
  {
    interactionPreviewStore,
    regionTranslationReady,
    setRegionSelection,
  }: UseWorkspaceRegionSelectionHandlersOptions,
  activeRef: MutableRefObject<ActiveRegionSelection | null>,
): (event: PointerEvent) => boolean {
  return useCallback(
    (event) => {
      const active = activeRef.current;
      if (!active || active.pointerId !== event.pointerId) {
        return false;
      }
      if (!regionTranslationReady) {
        activeRef.current = null;
        interactionPreviewStore.set({ regionSelectionRect: null });
        setRegionSelection(null);
        return true;
      }
      const point = resolveNormalizedImagePoint(event, active.pointerRect);
      if (point) {
        active.current = point;
        if (active.targetId) updateBatchDrag(active, setRegionSelection);
        else
          interactionPreviewStore.queue({
            regionSelectionRect: selectionToBbox(active),
          });
      }
      return true;
    },
    [
      activeRef,
      interactionPreviewStore,
      regionTranslationReady,
      setRegionSelection,
    ],
  );
}

function useRegionPointerUp(
  {
    interactionPreviewStore,
    pushStatus,
    selectedPage,
    regionTranslationReady,
    setRegionSelection,
    stageRef,
    translateSelectedRegion,
  }: UseWorkspaceRegionSelectionHandlersOptions,
  activeRef: MutableRefObject<ActiveRegionSelection | null>,
): (event: PointerEvent) => boolean {
  const { t } = useTranslation("renderer");
  const { t: tc } = useTranslation("components");
  return useCallback(
    (event) => {
      const active = activeRef.current;
      if (!active || active.pointerId !== event.pointerId) {
        return false;
      }
      releasePointerCaptureSafely(stageRef.current, active.pointerId);
      activeRef.current = null;
      interactionPreviewStore.set({ regionSelectionRect: null });
      if (active.pageId !== selectedPage?.id) return true;
      if (!active.batch) setRegionSelection(null);
      if (
        regionPointerCancelled(
          event,
          active,
          regionTranslationReady,
          setRegionSelection,
        )
      ) {
        return true;
      }
      const finalPoint = resolveNormalizedImagePoint(event, active.pointerRect);
      if (finalPoint) active.current = finalPoint;
      if (active.targetId) {
        updateBatchDrag(active, setRegionSelection);
        return true;
      }
      const bbox = selectionToBbox(active);
      if (!isUsableRegionBbox(bbox, MIN_REGION_SELECTION_SIZE)) {
        pushStatus(t("regionTranslation.tooSmall"));
        return true;
      }
      if (active.batch) {
        if (!appendBatchRegion(active.batch, bbox, setRegionSelection))
          pushStatus(tc("regionBatch.limit"));
      } else void translateSelectedRegion(bbox);
      return true;
    },
    [
      activeRef,
      interactionPreviewStore,
      pushStatus,
      regionTranslationReady,
      setRegionSelection,
      stageRef,
      translateSelectedRegion,
      selectedPage?.id,
      tc,
      t,
    ],
  );
}

function regionPointerCancelled(
  event: PointerEvent,
  active: ActiveRegionSelection,
  ready: boolean,
  set: UseWorkspaceRegionSelectionHandlersOptions["setRegionSelection"],
) {
  if (ready && event.type !== "pointercancel") return false;
  if (active.batch) set(regionBatchState(active.batch));
  return true;
}

function selectionToBbox(selection: {
  current: { x: number; y: number };
  start: { x: number; y: number };
}): BBox {
  return regionSelectionToBbox({
    active: true,
    dragging: true,
    start: selection.start,
    current: selection.current,
  });
}
