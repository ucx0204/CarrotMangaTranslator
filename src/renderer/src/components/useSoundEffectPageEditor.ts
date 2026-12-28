import {
  moveBbox,
  resizeBbox,
  type ResizeDirection,
} from "../../../shared/regionSelectionGeometry";
import React from "react";
import type { BBox } from "../../../shared/textTypes";
import {
  normalizeDrawnBbox,
  resolvePagePoint,
} from "./soundEffectTranslationDraftModel";

type Point = { x: number; y: number };
type ExistingRegionOperation = {
  mode: "move" | "resize";
  pointerId: number;
  regionId: string;
  start: Point;
  original: BBox;
  direction?: ResizeDirection;
  moved: boolean;
};
type PointerOperation =
  | ExistingRegionOperation
  | {
      mode: "create";
      pointerId: number;
      start: Point;
      current: Point;
      moved: boolean;
    };

export function useSoundEffectPageEditor({
  stageRef,
  visualSize,
  onCreateRegion,
  onUpdateRegion,
}: {
  stageRef: React.RefObject<HTMLDivElement | null>;
  visualSize: { width: number; height: number };
  onCreateRegion: (bbox: BBox) => void;
  onUpdateRegion: (regionId: string, bbox: BBox) => void;
}) {
  const operationRef = React.useRef<PointerOperation | null>(null);
  const suppressClickRef = React.useRef(false);
  const [creationBbox, setCreationBbox] = React.useState<BBox | null>(null);
  usePointerOperationLifecycle({
    operationRef,
    stageRef,
    visualSize,
    onCreateRegion,
    onUpdateRegion,
    setCreationBbox,
    suppressClickRef,
  });
  const point = React.useCallback(
    (event: Pick<PointerEvent, "clientX" | "clientY">) =>
      resolvePagePoint(stageRef.current, event, visualSize),
    [stageRef, visualSize],
  );
  return {
    operationRef,
    creationBbox,
    suppressClickRef,
    step: (
      event: React.KeyboardEvent<HTMLButtonElement>,
      page: Size,
      region: Candidate,
      direction?: ResizeDirection,
    ) => {
      if (!operationRef.current)
        stepCandidate(event, page, region, onUpdateRegion, direction);
    },
    beginCreate: (event: React.PointerEvent) => {
      if (operationRef.current) return;
      suppressClickRef.current = false;
      const start = point(event.nativeEvent);
      operationRef.current = {
        mode: "create",
        pointerId: event.pointerId,
        start,
        current: start,
        moved: false,
      };
    },
    beginMove: (event: React.PointerEvent, regionId: string, bbox: BBox) => {
      if (operationRef.current) return;
      suppressClickRef.current = false;
      operationRef.current = existingOperation(
        "move",
        event,
        regionId,
        bbox,
        point,
      );
    },
    beginResize: (
      event: React.PointerEvent,
      regionId: string,
      bbox: BBox,
      direction: ResizeDirection,
    ) => {
      if (operationRef.current) return;
      suppressClickRef.current = false;
      operationRef.current = {
        ...existingOperation("resize", event, regionId, bbox, point),
        direction,
      };
    },
  };
}

function usePointerOperationLifecycle({
  operationRef,
  stageRef,
  visualSize,
  onCreateRegion,
  onUpdateRegion,
  setCreationBbox,
  suppressClickRef,
}: {
  operationRef: React.RefObject<PointerOperation | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  visualSize: { width: number; height: number };
  onCreateRegion: (bbox: BBox) => void;
  onUpdateRegion: (regionId: string, bbox: BBox) => void;
  setCreationBbox: (bbox: BBox | null) => void;
  suppressClickRef: React.RefObject<boolean>;
}): void {
  React.useEffect(() => {
    const handleMove = (event: PointerEvent): void => {
      const operation = operationRef.current;
      if (!operation || event.pointerId !== operation.pointerId) return;
      const point = resolvePagePoint(stageRef.current, event, visualSize);
      const dx = point.x - operation.start.x;
      const dy = point.y - operation.start.y;
      if (operation.mode === "create") {
        operation.current = point;
        setCreationBbox(normalizeDrawnBbox(operation.start, point));
        return;
      }
      const bbox =
        operation.mode === "move"
          ? moveBbox(operation.original, dx, dy)
          : resizeBbox(operation.original, operation.direction ?? "se", dx, dy);
      // The click after a drag is synthetic even when a precise edit was
      // smaller than two normalized units or the hand returned to its start.
      if (bbox.x !== operation.original.x || bbox.y !== operation.original.y)
        operation.moved = true;
      onUpdateRegion(operation.regionId, bbox);
    };
    const handleUp = (event: PointerEvent): void => {
      const operation = operationRef.current;
      if (!operation || event.pointerId !== operation.pointerId) return;
      // A move ends with a synthetic click on the candidate button, while a
      // resize ends on its handle (whose click is already stopped). Suppress
      // only the former so the next intentional candidate click is never lost.
      suppressClickRef.current = operation.mode === "move" && operation.moved;
      if (operation.mode === "create") {
        const bbox = normalizeDrawnBbox(operation.start, operation.current);
        if (bbox.w >= 4 && bbox.h >= 4) onCreateRegion(bbox);
      }
      setCreationBbox(null);
      operationRef.current = null;
    };
    const reset = () => {
      suppressClickRef.current = false;
      setCreationBbox(null);
      operationRef.current = null;
    };
    const handleCancel = (event: PointerEvent) => {
      if (operationRef.current?.pointerId === event.pointerId) reset();
    };
    window.addEventListener("blur", reset);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    return () => {
      window.removeEventListener("blur", reset);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
    };
  }, [
    onCreateRegion,
    onUpdateRegion,
    operationRef,
    setCreationBbox,
    stageRef,
    suppressClickRef,
    visualSize,
  ]);
}

function existingOperation(
  mode: "move" | "resize",
  event: React.PointerEvent,
  regionId: string,
  bbox: BBox,
  point: (event: Pick<PointerEvent, "clientX" | "clientY">) => Point,
): ExistingRegionOperation {
  return {
    mode,
    pointerId: event.pointerId,
    regionId,
    start: point(event.nativeEvent),
    original: bbox,
    moved: false,
  };
}

type Size = { width: number; height: number };
type Candidate = { id: string; bbox: BBox };
function arrowDelta(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey
  )
    return;
  switch (event.key) {
    case "ArrowLeft":
      return { dx: -1, dy: 0 };
    case "ArrowRight":
      return { dx: 1, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -1 };
    case "ArrowDown":
      return { dx: 0, dy: 1 };
    default:
      return;
  }
}

function stepCandidate(
  event: React.KeyboardEvent<HTMLButtonElement>,
  page: Size,
  region: Candidate,
  update: (regionId: string, bbox: BBox) => void,
  direction?: ResizeDirection,
) {
  const step = arrowDelta(event);
  if (!step) return;
  const { dx, dy } = step;
  if (
    direction &&
    !((dx && /[ew]/.test(direction)) || (dy && /[ns]/.test(direction)))
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  const x = (dx * 1000) / Math.max(1, page.width);
  const y = (dy * 1000) / Math.max(1, page.height);
  const { id, bbox } = region;
  const next = direction
    ? resizeBbox(bbox, direction, x, y)
    : moveBbox(bbox, x, y);
  if (
    next.x === bbox.x &&
    next.y === bbox.y &&
    next.w === bbox.w &&
    next.h === bbox.h
  )
    return;
  update(id, next);
  revealStep(event.currentTarget);
}

function revealStep(button: HTMLButtonElement) {
  if (button === document.activeElement && button.scrollIntoView)
    requestAnimationFrame(() => {
      if (button.isConnected && button === document.activeElement)
        button.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
}
