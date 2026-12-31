import type {
  LibraryIndex,
  LibraryWorkSummary,
} from "../../../shared/libraryTypes";
import { sameSnapshot } from "../api/sameSnapshot";

// A page receipt refreshes the whole index over IPC. Keep the authoritative
// order and fields, but avoid invalidating every work and sortable row when
// just one chapter's page count, date or status has changed.
export function mergeLibrarySnapshot(
  previous: LibraryIndex,
  incoming: LibraryIndex,
): LibraryIndex {
  if (sameSnapshot(previous, incoming)) return previous;
  if (!previous.works.length) return incoming;
  const old = new Map(previous.works.map((work) => [work.id, work]));
  return {
    ...incoming,
    works: incoming.works.map((work) => {
      const current = old.get(work.id);
      return current ? mergeWork(current, work) : work;
    }),
  };
}

function mergeWork(previous: LibraryWorkSummary, incoming: LibraryWorkSummary) {
  if (sameSnapshot(previous, incoming)) return previous;
  const old = new Map(
    previous.chapters.map((chapter) => [chapter.id, chapter]),
  );
  return {
    ...incoming,
    chapterOrder: sameSnapshot(previous.chapterOrder, incoming.chapterOrder)
      ? previous.chapterOrder
      : incoming.chapterOrder,
    chapters: incoming.chapters.map((chapter) => {
      const current = old.get(chapter.id);
      return current && sameSnapshot(current, chapter) ? current : chapter;
    }),
  };
}

// SortableContext notifies every row when this array changes. Reuse the
// stored order only if it describes the current (possibly filtered) view.
export function visibleChapterIds({
  chapterOrder,
  chapters,
}: LibraryWorkSummary) {
  return chapters.length === chapterOrder.length &&
    chapters.every((chapter, i) => chapter.id === chapterOrder[i])
    ? chapterOrder
    : chapters.map((chapter) => chapter.id);
}
