import { reorderRecordsByIdOrder } from "../lib/appHelpers";
import type {
  ChapterSnapshot,
  LibraryIndex,
  LibraryWorkSummary,
} from "../../../shared/libraryTypes";

export function isSameStringOrder(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

export function reorderChapterSummaries(
  library: LibraryIndex,
  workId: string,
  nextOrder: string[],
): LibraryIndex {
  return {
    ...library,
    works: library.works.map((candidate) =>
      candidate.id === workId
        ? {
            ...candidate,
            chapterOrder: nextOrder,
            chapters: reorderRecordsByIdOrder(candidate.chapters, nextOrder),
          }
        : candidate,
    ),
  };
}

export function reconcileChapterOrder(
  library: LibraryIndex,
  optimisticOrder: string[],
  confirmed: LibraryWorkSummary,
): LibraryIndex {
  const work = library.works.find((candidate) => candidate.id === confirmed.id);
  if (!work || !isSameStringOrder(work.chapterOrder, optimisticOrder))
    return library;
  // Chapter progress and other works can change while the order is being saved.
  const latest = new Map(work.chapters.map((chapter) => [chapter.id, chapter]));
  const updated = {
    ...work,
    chapterOrder: confirmed.chapterOrder,
    chapters: confirmed.chapters.map(
      (chapter) => latest.get(chapter.id) ?? chapter,
    ),
    updatedAt:
      work.updatedAt > confirmed.updatedAt
        ? work.updatedAt
        : confirmed.updatedAt,
  };
  return {
    ...library,
    works: library.works.map((candidate) =>
      candidate === work ? updated : candidate,
    ),
  };
}

export function reorderChapterPages(
  chapter: ChapterSnapshot,
  nextOrder: string[],
): ChapterSnapshot {
  return {
    ...chapter,
    pageOrder: nextOrder,
    pages: reorderRecordsByIdOrder(chapter.pages, nextOrder),
  };
}
