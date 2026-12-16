import {
  useEffect,
  type MutableRefObject,
  type PointerEvent,
  type RefObject,
} from "react";
import type { MangaPage } from "../../../shared/libraryTypes";
import { MAX_BLOCKS_PER_PAGE } from "../../../shared/pageLimits";
import {
  isUsableRegionBbox,
  MIN_REGION_SELECTION_SIZE,
} from "../../../shared/region";
import {
  moveBbox,
  resizeBbox,
  RESIZE_DIRECTIONS,
  type ResizeDirection,
} from "../../../shared/regionSelectionGeometry";
import type { BBox } from "../../../shared/textTypes";
import { isEditableTarget, type RegionSelectionState } from "../lib/appHelpers";
import {
  addRegion,
  regionBatchState,
  removeRegion,
  type RegionBatchSelection,
} from "../lib/regionBatchSelection";
import type { WorkspaceInteractionPreviewStore } from "../lib/workspaceInteractionPreview";
import { releasePointerCaptureSafely } from "./workspacePointerCapture";
import {
  resolveNormalizedImagePoint,
  type PointerRect,
} from "./workspacePointerGeometry";

export type ActiveRegionSelection = {
  pageId?: string;
  batch?: RegionBatchSelection;
  targetId?: string;
  direction?: ResizeDirection;
  current: { x: number; y: number };
  pointerId: number;
  pointerRect: PointerRect;
  start: { x: number; y: number };
};
type Options = {
  regionSelection: RegionSelectionState | null;
  selectedPage: MangaPage | null;
  stageRef: RefObject<HTMLDivElement | null>;
  interactionPreviewStore: WorkspaceInteractionPreviewStore;
  setRegionSelection: (selection: RegionSelectionState | null) => void;
};

function resolveRegionTarget(
  batch: RegionBatchSelection | undefined,
  event: PointerEvent,
) {
  const target =
    batch && event.target instanceof Element ? event.target : undefined;
  const targetId =
    target?.closest<HTMLElement>("[data-region-id]")?.dataset.regionId;
  const direction = RESIZE_DIRECTIONS.find(
    (d) =>
      target?.closest<HTMLElement>("[data-resize-handle]")?.dataset
        .resizeHandle === d,
  );

  return { targetId, direction };
}

export function beginRegionDrag(
  event: PointerEvent,
  pointerRect: PointerRect | null,
  batch: RegionBatchSelection | undefined,
  pageId?: string,
): ActiveRegionSelection | null {
  if (
    !pointerRect ||
    event.button !== 0 ||
    batch?.pending ||
    (batch && batch.pageId !== pageId)
  )
    return null;
  const point = resolveNormalizedImagePoint(event, pointerRect);
  if (!point) return null;
  const { targetId, direction } = resolveRegionTarget(batch, event);
  if (batch?.summary && !targetId) return null;
  return {
    pageId,
    batch,
    targetId,
    direction,
    current: point,
    pointerId: event.pointerId,
    pointerRect,
    start: point,
  };
}

export function appendBatchRegion(
  batch: RegionBatchSelection,
  bbox: BBox,
  set: Options["setRegionSelection"],
) {
  if (batch.items.length >= MAX_BLOCKS_PER_PAGE) return false;
  set(regionBatchState(addRegion(batch, bbox)));
  return true;
}

export function updateBatchDrag(
  active: ActiveRegionSelection,
  set: Options["setRegionSelection"],
) {
  const { batch, targetId, direction, start, current } = active;
  if (!batch || !targetId) return;
  const dx = Math.round(current.x - start.x),
    dy = Math.round(current.y - start.y);
  const items = batch.items.map((item) => {
    if (item.id !== targetId) return item;
    const bbox = direction
      ? resizeBbox(item.bbox, direction, dx, dy)
      : moveBbox(item.bbox, dx, dy);
    return isUsableRegionBbox(bbox, MIN_REGION_SELECTION_SIZE)
      ? { ...item, bbox }
      : item;
  });
  set(regionBatchState({ ...batch, selectedId: targetId, items }));
}

export function useRegionBatchInteraction(
  {
    regionSelection,
    selectedPage,
    setRegionSelection,
    stageRef,
    interactionPreviewStore,
  }: Options,
  activeRef: MutableRefObject<ActiveRegionSelection | null>,
  cancel: () => boolean,
) {
  const batch = regionSelection?.batch;
  useEffect(() => {
    const active = activeRef.current;
    if (
      !active ||
      (active.pageId === selectedPage?.id && regionSelection?.active)
    )
      return;
    releasePointerCaptureSafely(stageRef.current, active.pointerId);
    activeRef.current = null;
    interactionPreviewStore.set({ regionSelectionRect: null });
  }, [
    activeRef,
    interactionPreviewStore,
    regionSelection?.active,
    selectedPage?.id,
    stageRef,
  ]);

  useEffect(() => {
    if (!batch) return;
    const keyDown = (event: KeyboardEvent) => {
      if (
        (event.key !== "Escape" && event.key !== "Delete") ||
        event.defaultPrevented ||
        isEditableTarget(event.target) ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (batch.pending || event.repeat) return;
      if (event.key === "Escape") cancel();
      else if (!activeRef.current && batch.selectedId)
        setRegionSelection(
          regionBatchState(removeRegion(batch, batch.selectedId)),
        );
    };
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [activeRef, batch, cancel, setRegionSelection]);
}
