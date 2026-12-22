import React from "react";
import { comboFromEvent } from "../lib/shortcuts/comboFromEvent";
import { flushSync } from "react-dom";
import type { LibraryWorkSummary } from "../../../shared/libraryTypes";
import type { LibraryReorderActions } from "../hooks/libraryActionTypes";
import {
  CHAPTER_MOVE_SHORTCUTS,
  type ChapterGroupMove,
} from "../lib/chapterBulkSelection";

type Edge = ChapterGroupMove["edge"];
type Target = { id: string; edge: Edge };
type Pointer = Pick<React.DragEvent, "clientX" | "clientY" | "target">;
type Reorder = LibraryReorderActions["reorderChapterInLibrary"];

/** Native row dragging leaves checkbox clicks, Shift-clicks and list scrolling intact. */
export function useChapterSelectionDrag(
  work: LibraryWorkSummary,
  selectedIds: string[],
  disabled: boolean,
  reorder: Reorder,
) {
  const [dragged, setDragged] = React.useState<string[] | null>(null);
  const [target, setTarget] = React.useState<Target | null>(null);
  const countRef = React.useRef<HTMLSpanElement>(null);
  const controlsRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const selected = new Set(selectedIds);
  const enabled =
    !disabled && selected.size > 0 && selected.size < work.chapters.length;
  const moving =
    enabled &&
    dragged?.length === selected.size &&
    dragged.every((id) => selected.has(id));
  const getViewport = () =>
    chapterViewport(listRef.current, controlsRef.current);
  const scroll = useDragScroll(moving, getViewport, setTarget);
  const keys = useChapterMoveKeys(
    work,
    selectedIds,
    reorder,
    getViewport,
    listRef,
  );
  function end() {
    scroll.stop();
    setDragged(null);
    setTarget(null);
  }
  function rowProps(id: string) {
    const draggable = enabled && selected.has(id);
    return {
      draggable,
      "data-chapter-id": id,
      "data-drop-edge": moving && target?.id === id ? target.edge : undefined,
      onDragStart(event: React.DragEvent) {
        if (!draggable) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(
          "application/x-carrot-chapter-selection",
          work.id,
        );
        // Chromium snapshots the drag image before dragstart returns.
        flushSync(() => setDragged(selectedIds));
        if (countRef.current)
          event.dataTransfer.setDragImage(countRef.current, 0, 0);
      },
      onDragEnd: end,
    };
  }
  function drop(event: React.DragEvent) {
    if (!moving || !dragged) return;
    event.preventDefault();
    const to = dropTarget(event, getViewport());
    if (to) reorder(work.id, { chapterIds: dragged, edge: to.edge }, to.id);
    end();
  }
  return {
    countRef,
    controlsRef,
    listRef,
    moving,
    rowProps,
    sectionProps: {
      "aria-keyshortcuts": enabled
        ? CHAPTER_MOVE_SHORTCUTS.join(" ")
        : undefined,
      onKeyDown: enabled && !moving ? keys : undefined,
      onDragOver: moving ? scroll.over : undefined,
      onDragLeave: moving ? scroll.leave : undefined,
      onDrop: drop,
    },
  };
}

function chapterViewport(
  list: HTMLElement | null,
  controls: HTMLElement | null,
) {
  const owner = list?.closest<HTMLElement>(".library-scroll");
  if (!owner || !list || !controls) return null;
  const bounds = owner.getBoundingClientRect();
  const top = Math.max(bounds.top, controls.getBoundingClientRect().bottom);
  return { owner, list, top, bottom: bounds.bottom };
}

type Viewport = ReturnType<typeof chapterViewport>;

// A stationary pointer can be above a different row after every scroll frame.
// Project the sticky header onto the first visible row so dropping at the top works.
function dropTarget(pointer: Pointer, viewport: Viewport): Target | null {
  const { clientX, clientY, target } = pointer;
  const hit = viewport
    ? document.elementFromPoint(
        clientX,
        Math.max(viewport.top + 5, Math.min(clientY, viewport.bottom - 5)),
      )
    : target;
  const row =
    hit instanceof Element
      ? hit.closest<HTMLElement>("[data-chapter-id]")
      : null;
  if (
    !row?.dataset.chapterId ||
    row.draggable ||
    (viewport && !viewport.list.contains(row))
  )
    return null;
  const rect = row.getBoundingClientRect();
  const edge = clientY < rect.top + rect.height / 2 ? "before" : "after";
  return { id: row.dataset.chapterId, edge };
}

function useDragScroll(
  moving: boolean,
  viewport: () => Viewport,
  setTarget: React.Dispatch<React.SetStateAction<Target | null>>,
) {
  const frame = React.useRef<number | null>(null);
  const stop = React.useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  React.useLayoutEffect(() => (moving ? stop : undefined), [moving, stop]);
  function mark(pointer: Pointer, area: Viewport) {
    const next = dropTarget(pointer, area);
    setTarget((prev) =>
      next?.id === prev?.id && next?.edge === prev?.edge ? prev : next,
    );
  }
  function over(event: React.DragEvent) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    stop();
    const area = viewport();
    mark(event, area);
    if (!area) return;
    const { clientX, clientY, target } = event;
    const zone = Math.min(56, (area.bottom - area.top) / 3);
    if (zone <= 0) return;
    const depth = Math.min(clientY - area.top, area.bottom - clientY);
    if (depth >= zone) return;
    const up = clientY < area.top + zone;
    const speed = 0.2 + 1.1 * (1 - Math.max(0, depth) / zone);
    let previous = performance.now();
    function tick(now: number) {
      frame.current = null;
      const current = viewport();
      if (!current) return;
      const { owner, list, top, bottom } = current;
      const rect = list.getBoundingClientRect();
      const room = up ? top - rect.top : rect.bottom - bottom;
      if (room <= 0) return;
      const distance = Math.min(
        room,
        speed * Math.max(1, Math.min(now - previous, 40)),
      );
      previous = now;
      owner.scrollTop += up ? -distance : distance;
      mark({ clientX, clientY, target }, current);
      frame.current = requestAnimationFrame(tick);
    }
    frame.current = requestAnimationFrame(tick);
  }
  function leave(event: React.DragEvent) {
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    )
      return;
    stop();
    setTarget(null);
  }
  return { over, leave, stop };
}

function useChapterMoveKeys(
  work: LibraryWorkSummary,
  selected: string[],
  reorder: Reorder,
  viewport: () => Viewport,
  listRef: React.RefObject<HTMLDivElement | null>,
) {
  const focus = React.useRef<Edge | null>(null);
  React.useLayoutEffect(() => {
    const edge = focus.current;
    if (!edge) return;
    focus.current = null;
    const rows =
      listRef.current?.querySelectorAll<HTMLElement>('[draggable="true"]');
    if (!rows?.length) return;
    const row = rows[edge === "before" ? 0 : rows.length - 1];
    row.querySelector("input")?.focus({ preventScroll: true });
    const area = viewport();
    if (!area) return;
    const rect = row.getBoundingClientRect();
    if (rect.top < area.top) area.owner.scrollTop += rect.top - area.top;
    else if (rect.bottom > area.bottom)
      area.owner.scrollTop += rect.bottom - area.bottom;
  });
  return (event: React.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    const combo = comboFromEvent(event);
    if (!CHAPTER_MOVE_SHORTCUTS.some((key) => key.toLowerCase() === combo))
      return;
    event.preventDefault();
    event.stopPropagation();
    const up = event.key === "ArrowUp";
    const anchor = selected[up ? 0 : selected.length - 1];
    const index = work.chapterOrder.indexOf(anchor);
    const neighbor = work.chapterOrder[index + (up ? -1 : 1)];
    if (index < 0 || !neighbor) return;
    const edge = up ? "before" : "after";
    focus.current = edge;
    reorder(work.id, { chapterIds: selected, edge }, neighbor);
  };
}
