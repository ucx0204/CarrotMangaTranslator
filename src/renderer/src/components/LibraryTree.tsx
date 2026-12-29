import type {
  LibraryContextActions,
  LibraryReorderActions,
} from "../hooks/libraryActionTypes";
import React from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type {
  LibraryChapterSummary,
  LibraryIndex,
} from "../../../shared/libraryTypes";
import { useStandardDndSensors } from "../lib/dnd";
import { filterLibraryIndex } from "../lib/libraryFilter";
import { findWorkIdForChapter } from "../lib/libraryWorkDisclosure";
import { useEventCallback } from "../hooks/useEventCallback";
import { sortLibraryIndex, type LibrarySort } from "../lib/librarySort";
import { useStoredLibrarySort } from "../hooks/useStoredLibrarySort";
import {
  ChapterDragPreview,
  LibraryBulkDisclosureButtons,
  LibraryWorkGroup,
} from "./libraryTreeItems";
import { LibraryPanelHeader } from "./LibraryPanelHeader";
import styles from "./LibraryTree.module.css";
import {
  useLibraryWorkDisclosure,
  type LibraryWorkDisclosure,
} from "./useLibraryWorkDisclosure";

type LibraryTreeProps = {
  collapsed: boolean;
  otherPanelCollapsed: boolean;
  library: LibraryIndex;
  /**
   * Set only when `library` is a successful full read. Until then stored
   * collapse state is never pruned, so a loading or failed read keeps it.
   */
  libraryComplete?: boolean;
  currentChapterId: string | null;
  jobActive: boolean;
  onOpenChapter: (chapterId: string) => void;
  contextActions?: LibraryContextActions;
  onRenameWork: (workId: string) => void;
  onRenameChapter: (chapterId: string) => void;
  onReorderChapter: LibraryReorderActions["reorderChapterInLibrary"];
  onToggleOtherPanel: () => void;
};

type ActiveChapterDrag = {
  workId: string;
  chapter: LibraryChapterSummary;
};

type ChapterDragController = {
  activeDrag: ActiveChapterDrag | null;
  dragEnabled: boolean;
  handleDragCancel: () => void;
  handleDragEnd: (event: DragEndEvent) => void;
  handleDragStart: (event: DragStartEvent) => void;
  sensors: ReturnType<typeof useStandardDndSensors>;
};

function LibraryTreeView(props: LibraryTreeProps): React.JSX.Element {
  const {
    contextActions,
    collapsed,
    otherPanelCollapsed,
    library,
    libraryComplete = false,
    currentChapterId,
    jobActive,
    onReorderChapter,
    onToggleOtherPanel,
  } = props;
  const [searchQuery, setSearchQuery] = React.useState("");
  const contentId = React.useId();
  const [sort, handleSortChange] = useStoredLibrarySort();
  const selecting = Boolean(contextActions?.selection.work);
  // Defer typing only. Selection and its focus target need the same list
  // immediately, both when entering and when restoring the search on exit.
  const deferredSearchQuery = React.useDeferredValue(searchQuery);
  const visibleLibrary = useVisibleLibrary(
    library,
    selecting ? "" : deferredSearchQuery,
    sort,
  );
  const searchActive = searchQuery.trim().length > 0;
  const drag = useChapterDragController({
    jobActive: jobActive || selecting,
    onReorderChapter,
    searchActive,
    visibleLibrary,
  });
  const disclosure = useLibraryWorkDisclosure({
    currentChapterId,
    library,
    libraryComplete,
    searchActive,
  });

  return (
    <section
      className={[
        "library-panel",
        collapsed ? "collapsed" : "",
        selecting ? styles.selecting : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-collapsed={collapsed}
      id="sidebar-library-panel"
    >
      <LibraryPanelHeader
        collapsed={collapsed}
        hasWorks={library.works.length > 0}
        disclosureActions={
          <LibraryBulkDisclosureButtons
            disclosure={disclosure}
            hasWorks={library.works.length > 0}
          />
        }
        otherPanelCollapsed={otherPanelCollapsed}
        searchDisabled={selecting}
        onSearchChange={setSearchQuery}
        onSortChange={handleSortChange}
        onToggleOtherPanel={onToggleOtherPanel}
        searchQuery={selecting ? "" : searchQuery}
        sort={sort}
      />
      <LibraryTreeContent
        props={props}
        contentId={contentId}
        drag={drag}
        disclosure={disclosure}
        searchActive={searchActive}
        visibleLibrary={visibleLibrary}
      />
    </section>
  );
}

function LibraryTreeContent({
  props,
  contentId,
  drag,
  disclosure,
  searchActive,
  visibleLibrary,
}: {
  props: LibraryTreeProps;
  contentId: string;
  drag: ChapterDragController;
  disclosure: LibraryWorkDisclosure;
  searchActive: boolean;
  visibleLibrary: LibraryIndex;
}) {
  return (
    <div
      className="library-panel-content"
      id={contentId}
      hidden={props.collapsed}
    >
      <DndContext
        sensors={drag.sensors}
        collisionDetection={closestCenter}
        onDragStart={drag.handleDragStart}
        onDragCancel={drag.handleDragCancel}
        onDragEnd={drag.handleDragEnd}
      >
        <LibraryWorksList
          {...props}
          activeDrag={drag.activeDrag}
          disclosure={disclosure}
          dragEnabled={drag.dragEnabled}
          searchActive={searchActive}
          visibleLibrary={visibleLibrary}
        />
        <ChapterDragPortal
          activeDrag={drag.activeDrag}
          currentChapterId={props.currentChapterId}
        />
      </DndContext>
    </div>
  );
}

export const LibraryTree = React.memo(LibraryTreeView);

function useVisibleLibrary(
  library: LibraryIndex,
  searchQuery: string,
  sort: LibrarySort,
): LibraryIndex {
  const { i18n } = useTranslation("components");
  const filteredLibrary = React.useMemo(
    () => filterLibraryIndex(library, searchQuery),
    [searchQuery, library],
  );
  return React.useMemo(
    () =>
      sortLibraryIndex(
        filteredLibrary,
        sort,
        i18n.resolvedLanguage ?? i18n.language,
      ),
    [filteredLibrary, i18n.language, i18n.resolvedLanguage, sort],
  );
}

function useChapterDragController({
  jobActive,
  onReorderChapter,
  searchActive,
  visibleLibrary,
}: {
  jobActive: boolean;
  onReorderChapter: LibraryTreeProps["onReorderChapter"];
  searchActive: boolean;
  visibleLibrary: LibraryIndex;
}): ChapterDragController {
  const sensors = useStandardDndSensors();
  const [activeDrag, setActiveDrag] = React.useState<ActiveChapterDrag | null>(
    null,
  );
  const dragEnabled = !jobActive && !searchActive;
  const handleDragCancel = React.useCallback(() => setActiveDrag(null), []);
  const handleDragStart = React.useCallback(
    (event: DragStartEvent) => {
      const workId = event.active.data.current?.workId;
      const chapterId = String(event.active.id);
      const work = visibleLibrary.works.find(
        (candidate) => candidate.id === workId,
      );
      const chapter = work?.chapters.find(
        (candidate) => candidate.id === chapterId,
      );
      if (typeof workId === "string" && chapter) {
        setActiveDrag({ workId, chapter });
      }
    },
    [visibleLibrary.works],
  );
  const handleDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      setActiveDrag(null);
      if (!event.over || event.active.id === event.over.id || !dragEnabled) {
        return;
      }
      const activeWorkId = event.active.data.current?.workId;
      const overWorkId = event.over.data.current?.workId;
      if (typeof activeWorkId !== "string" || activeWorkId !== overWorkId) {
        return;
      }
      onReorderChapter(
        activeWorkId,
        String(event.active.id),
        String(event.over.id),
      );
    },
    [dragEnabled, onReorderChapter],
  );

  return {
    activeDrag,
    dragEnabled,
    handleDragCancel,
    handleDragEnd,
    handleDragStart,
    sensors,
  };
}

function LibraryWorksList({
  contextActions,
  activeDrag,
  currentChapterId,
  disclosure,
  dragEnabled,
  jobActive,
  onOpenChapter,
  onReorderChapter,
  onRenameChapter,
  onRenameWork,
  searchActive,
  visibleLibrary,
}: {
  contextActions?: LibraryContextActions;
  activeDrag: ActiveChapterDrag | null;
  currentChapterId: string | null;
  disclosure: LibraryWorkDisclosure;
  dragEnabled: boolean;
  jobActive: boolean;
  onOpenChapter: LibraryTreeProps["onOpenChapter"];
  onReorderChapter: LibraryTreeProps["onReorderChapter"];
  onRenameChapter: LibraryTreeProps["onRenameChapter"];
  onRenameWork: LibraryTreeProps["onRenameWork"];
  searchActive: boolean;
  visibleLibrary: LibraryIndex;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const listRef = useLibrarySelectionFocus(contextActions?.selection.work?.id);
  const toggleWork = useEventCallback(disclosure.toggleWork);
  const activeWorkId = currentChapterId
    ? findWorkIdForChapter(visibleLibrary, currentChapterId)
    : null;
  return (
    <div
      ref={listRef}
      className={`library-scroll sortable-scroll ${activeDrag ? "drag-active" : ""}`}
    >
      {visibleLibrary.works.length ? (
        visibleLibrary.works.map((work) => (
          <LibraryWorkGroup
            contextActions={contextActions}
            key={work.id}
            currentChapterId={
              activeWorkId === work.id ? currentChapterId : null
            }
            dragEnabled={dragEnabled}
            expanded={disclosure.isExpanded(work.id)}
            jobActive={jobActive}
            onOpenChapter={onOpenChapter}
            onReorderChapter={onReorderChapter}
            onRenameChapter={onRenameChapter}
            onRenameWork={onRenameWork}
            onToggleExpanded={toggleWork}
            work={work}
          />
        ))
      ) : (
        <p className="panel-empty">
          {t(searchActive ? "library.noSearchResults" : "library.empty")}
        </p>
      )}
    </div>
  );
}

/** Enter the full work after search, then return to its remounted menu. */
function useLibrarySelectionFocus(workId: string | undefined) {
  const listRef = React.useRef<HTMLDivElement>(null);
  const selectedGroup = React.useRef<HTMLElement | null>(null);
  React.useLayoutEffect(() => {
    if (workId) {
      const first = listRef.current?.querySelector<HTMLInputElement>(
        '[role="group"] input[type="checkbox"]',
      );
      if (!first) return;
      const group = first.closest<HTMLElement>(".work-group");
      selectedGroup.current = group;
      group?.scrollIntoView?.({ block: "start", inline: "nearest" });
      first.closest("label")?.scrollIntoView?.({ block: "nearest" });
      first.focus();
    } else {
      selectedGroup.current
        ?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
        ?.focus();
      selectedGroup.current = null;
    }
  }, [workId]);
  return listRef;
}

function ChapterDragPortal({
  activeDrag,
  currentChapterId,
}: {
  contextActions?: LibraryContextActions;
  activeDrag: ActiveChapterDrag | null;
  currentChapterId: string | null;
}): React.ReactPortal {
  return createPortal(
    <DragOverlay>
      {activeDrag ? (
        <ChapterDragPreview
          chapter={activeDrag.chapter}
          active={activeDrag.chapter.id === currentChapterId}
        />
      ) : null}
    </DragOverlay>,
    document.body,
  );
}
