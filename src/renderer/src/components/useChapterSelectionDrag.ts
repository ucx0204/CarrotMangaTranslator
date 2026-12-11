import React from "react";
import { flushSync } from "react-dom";
import type { LibraryWorkSummary } from "../../../shared/libraryTypes";
import type { LibraryReorderActions } from "../hooks/libraryActionTypes";
import type { ChapterGroupMove } from "../lib/chapterBulkSelection";

type Edge = ChapterGroupMove["edge"];
type Target = { id: string; edge: Edge };

function pointerEdge(event: React.DragEvent): Edge {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

/** Native row dragging leaves checkbox clicks, Shift-clicks and list scrolling intact. */
export function useChapterSelectionDrag(
  work: LibraryWorkSummary,
  selectedIds: string[],
  disabled: boolean,
  reorder: LibraryReorderActions["reorderChapterInLibrary"],
) {
  const [dragged, setDragged] = React.useState<string[] | null>(null);
  const [target, setTarget] = React.useState<Target | null>(null);
  const countRef = React.useRef<HTMLSpanElement>(null);
  const selected = new Set(selectedIds);
  const enabled =
    !disabled && selected.size > 0 && selected.size < work.chapters.length;
  const moving =
    enabled &&
    dragged?.length === selected.size &&
    dragged.every((id) => selected.has(id));
  function end() {
    setDragged(null);
    setTarget(null);
  }
  function rowProps(id: string) {
    const draggable = enabled && selected.has(id);
    const acceptsDrop = moving && !selected.has(id);
    return {
      draggable,
      "data-drop-edge":
        acceptsDrop && target?.id === id ? target.edge : undefined,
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
      onDragOver(event: React.DragEvent) {
        if (!acceptsDrop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const edge = pointerEdge(event);
        if (target?.id !== id || target.edge !== edge) setTarget({ id, edge });
      },
      onDragLeave(event: React.DragEvent) {
        if (
          target?.id === id &&
          !(
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
        ) {
          setTarget(null);
        }
      },
      onDrop(event: React.DragEvent) {
        if (!acceptsDrop || !dragged) return;
        event.preventDefault();
        reorder(work.id, { chapterIds: dragged, edge: pointerEdge(event) }, id);
        end();
      },
      onDragEnd: end,
      onKeyDown(event: React.KeyboardEvent) {
        if (enabled) moveWithKeyboard(event, work, selected, id, reorder);
      },
    };
  }
  return { countRef, moving, rowProps };
}

function moveWithKeyboard(
  event: React.KeyboardEvent,
  work: LibraryWorkSummary,
  selected: ReadonlySet<string>,
  id: string,
  reorder: LibraryReorderActions["reorderChapterInLibrary"],
) {
  if (
    !selected.has(id) ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  event.stopPropagation();
  const up = event.key === "ArrowUp";
  const index = work.chapterOrder.indexOf(id);
  const neighbor = up
    ? work.chapterOrder
        .slice(0, index)
        .reverse()
        .find((other) => !selected.has(other))
    : work.chapterOrder.slice(index + 1).find((other) => !selected.has(other));
  if (neighbor)
    reorder(
      work.id,
      { chapterIds: [...selected], edge: up ? "before" : "after" },
      neighbor,
    );
}
