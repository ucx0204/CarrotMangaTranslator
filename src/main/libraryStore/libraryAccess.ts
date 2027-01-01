import { join } from "node:path";
import { autoErasePageHint } from "../../shared/inpaintingTypes";
import type {
  ChapterSnapshot,
  ChapterPageMetadata,
  LibraryChapterSummary,
  LibraryIndex,
  LibraryWorkSummary,
  MangaPage,
} from "../../shared/libraryTypes";
import { hydrateChapter } from "./chapterSnapshots";
import { reorderRecords } from "./chapterRecords";
import {
  createChapterReader,
  readChapterSummaryFile,
} from "./libraryChapterSummaries";
import {
  findChapterLocation,
  readChapterFile,
  readIndexFile,
  readWorkFile,
  type ChapterFile,
} from "./libraryFiles";
import { getWorksRoot } from "./libraryPaths";
import { logLibraryWarning } from "./libraryLogger";
import { loadTranslationCheckpointArtifact } from "./translationCheckpointStore";

type LibraryReadMode = "strict" | "display";

// A damaged sibling must not blank the entire sidebar. The index itself,
// ownership checks, edits, exports and sync always keep their strict readers.
async function readListItem<T>(
  mode: LibraryReadMode,
  read: () => Promise<T>,
  workId: string,
  chapterId?: string,
) {
  if (mode !== "display") return read();
  try {
    return await read();
  } catch (error) {
    logLibraryWarning(
      "Skipped an unreadable library entry while displaying the list",
      {
        workId,
        chapterId,
        reason: error instanceof Error ? error.message : String(error),
      },
    );
    return null;
  }
}

export async function listLibrary(
  mode: LibraryReadMode = "strict",
): Promise<LibraryIndex> {
  const index = await readIndexFile();
  const workCandidates = await mapLibraryReads(index.workOrder, (workId) =>
    loadLibraryWorkSummary(workId, mode),
  );
  const works = workCandidates.filter(
    (work): work is LibraryWorkSummary => work !== null,
  );

  return {
    workOrder: works.map((work) => work.id),
    works,
  };
}

async function loadLibraryWorkSummary(
  workId: string,
  mode: LibraryReadMode,
): Promise<LibraryWorkSummary | null> {
  const work = await readListItem(mode, () => readWorkFile(workId), workId);
  if (!work) {
    return null;
  }
  const chapterCandidates = await mapLibraryReads(
    work.chapterOrder,
    (chapterId) =>
      readListItem(
        mode,
        () => readChapterSummaryFile(workId, chapterId),
        workId,
        chapterId,
      ),
  );
  const chapters = chapterCandidates.filter(
    (chapter): chapter is LibraryChapterSummary => chapter !== null,
  );
  return { ...work, chapters };
}

const readNavigationPayload = createChapterReader("navigation");

async function readNavigationChapter(
  chapterId: string,
  expectedWorkId?: string,
) {
  const owner = expectedWorkId ? await readWorkFile(expectedWorkId) : null;
  const index = expectedWorkId ? await readIndexFile() : null;
  const locator = expectedWorkId
    ? index?.workOrder.includes(expectedWorkId) &&
      owner?.chapterOrder.includes(chapterId)
      ? { workId: expectedWorkId, chapterId }
      : null
    : await findChapterLocation(chapterId);
  if (!locator) {
    throw new Error("열려는 화를 찾지 못했습니다.");
  }
  const chapter = await readNavigationPayload(() =>
    readChapterFile(locator.workId, locator.chapterId),
  );
  if (!chapter) {
    throw new Error("열려는 화를 찾지 못했습니다.");
  }
  return chapter;
}

export async function openChapter(
  chapterId: string,
  expectedWorkId?: string,
): Promise<ChapterSnapshot> {
  const chapter = await readNavigationChapter(chapterId, expectedWorkId);
  return openValidatedChapter(chapter);
}

/** The caller holds a library lock and has just validated this chapter file. */
export async function openValidatedChapter(
  chapter: ChapterFile,
): Promise<ChapterSnapshot> {
  const chapterId = chapter.id;
  const snapshot = hydrateChapter(chapter);
  const chapterDir = join(
    getWorksRoot(),
    chapter.workId,
    "chapters",
    chapter.id,
  );
  const limit = checkpointReadLimit(snapshot.pages);
  if (!limit) return snapshot;
  const read = async (page: MangaPage) => {
    if (!page.translationCheckpoint) return page;
    try {
      await loadTranslationCheckpointArtifact(chapterDir, page);
      return page;
    } catch (error) {
      logLibraryWarning(
        "Translation checkpoint rejected while opening chapter",
        {
          chapterId,
          pageId: page.id,
          reason: error instanceof Error ? error.message : String(error),
        },
      );
      const { translationCheckpoint: _checkpoint, ...withoutCheckpoint } = page;
      return withoutCheckpoint;
    }
  };
  const pages =
    limit === Infinity
      ? await Promise.all(snapshot.pages.map(read))
      : await mapLibraryReads(snapshot.pages, read, limit);
  return { ...snapshot, pages };
}

// Metadata is validated with the chapter. Keep normal opens parallel while
// bounding queued files and the declared payload of an interrupted long run.
function checkpointReadLimit(pages: readonly MangaPage[]): number {
  const budget = 16 * 1024 * 1024;
  let count = 0;
  let total = 0;
  let largest = 0;
  for (const page of pages) {
    if (!page.translationCheckpoint) continue;
    const size = page.translationCheckpoint.byteSize;
    count++;
    total += size;
    largest = Math.max(largest, size);
  }
  if (!count) return 0;
  if (total <= budget) return count > 128 ? 128 : Infinity;
  return Math.max(1, Math.min(4, Math.floor(budget / largest)));
}

export async function resolvePagesForRun(
  chapterId: string,
  runMode: "pending" | "all" | "single-page" | "page-set",
  pageId?: string,
  pageIds?: string[],
): Promise<{
  chapter: ChapterSnapshot;
  pages: MangaPage[];
}> {
  const chapter = await openChapter(chapterId);
  return {
    chapter,
    pages: selectRunPages(chapter, runMode, pageId, pageIds),
  };
}

function selectRunPages(
  chapter: ChapterSnapshot,
  runMode: "pending" | "all" | "single-page" | "page-set",
  pageId: string | undefined,
  pageIds: string[] | undefined,
): MangaPage[] {
  switch (runMode) {
    case "all":
      return chapter.pages;
    case "single-page":
      return chapter.pages.filter((page) => page.id === pageId);
    case "page-set": {
      const ids = new Set(pageIds ?? []);
      return chapter.pages.filter((page) => ids.has(page.id));
    }
    default:
      return chapter.pages.filter(
        (page) => page.analysisStatus !== "completed",
      );
  }
}

/** A display-only projection; the validated chapter remains the editing authority. */
export async function getChapterPageMetadata(
  workId: string,
  chapterId: string,
): Promise<ChapterPageMetadata[]> {
  return (await readChapterPageIndex(chapterId, workId)).pages;
}

/** Only validated source metadata. Editor state and translation checkpoints
 * are loaded separately when opening a chapter for editing. */
export async function readChapterPageIndex(chapterId: string, workId?: string) {
  const chapter = await readNavigationChapter(chapterId, workId);
  const ordered = reorderRecords(chapter.pages, chapter.pageOrder);
  const pages: ChapterPageMetadata[] = ordered.map(
    ({
      id,
      name,
      imagePath,
      width,
      height,
      analysisStatus,
      createdAt,
      updatedAt,
      blocks,
      translationCompletion,
    }) => ({
      id,
      name,
      imagePath,
      width,
      height,
      analysisStatus,
      createdAt,
      updatedAt,
      autoErase: autoErasePageHint({ blocks, translationCompletion }),
    }),
  );
  return { workId: chapter.workId, title: chapter.title, pages };
}

/** Bound cold-start payload reads while preserving index order and failures. */
async function mapLibraryReads<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  limit = 4,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    for (let index = cursor++; index < items.length; index = cursor++) {
      results[index] = await read(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}
