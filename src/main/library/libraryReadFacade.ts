import { join } from "node:path";
import type { ChapterSnapshot, LibraryIndex } from "../../shared/libraryTypes";
import {
  getChapterPageMetadata as getChapterPageMetadataUnlocked,
  readChapterPageIndex as readChapterPageIndexUnlocked,
  listLibrary as listLibraryUnlocked,
  openChapter as openChapterUnlocked,
  resolvePagesForRun as resolvePagesForRunUnlocked,
} from "../libraryStore/libraryAccess";
import {
  findChapterLocation,
  readChapterFile,
  readWorkFile,
  type ChapterRunPaths,
} from "../libraryStore/libraryFiles";
import { hydrateChapter } from "../libraryStore/chapterSnapshots";
import { getWorksRoot } from "../libraryStore/libraryPaths";
import { withLibraryNavigationRead } from "./lock";
import {
  loadTranslationCheckpointArtifact,
  type LoadedTranslationCheckpoint,
} from "../libraryStore/translationCheckpointStore";
import type { MangaPage } from "../../shared/libraryTypes";

const readStrictList = createListLibrary(() =>
  withLibraryNavigationRead(listLibraryUnlocked),
);

// Never hand a partial display result to an overlapping export or mutation.
const readDisplayList = createListLibrary(() =>
  withLibraryNavigationRead(() => listLibraryUnlocked("display")),
);

export function listLibrary(mode: "strict" | "display" = "strict") {
  return mode === "display" ? readDisplayList() : readStrictList();
}

export function createListLibrary(
  loadLibrary: () => Promise<LibraryIndex>,
): () => Promise<LibraryIndex> {
  let inFlight: Promise<LibraryIndex> | null = null;
  return () => {
    if (inFlight) {
      return inFlight;
    }
    const request = loadLibrary();
    inFlight = request;
    const clearIfCurrent = () => {
      if (inFlight === request) {
        inFlight = null;
      }
    };
    void request.then(clearIfCurrent, clearIfCurrent);
    return request;
  };
}

export async function openChapter(
  chapterId: string,
  expectedWorkId?: string,
): Promise<ChapterSnapshot> {
  return withLibraryNavigationRead(() =>
    openChapterUnlocked(chapterId, expectedWorkId),
  );
}

/** Detection only needs the work preference, even in a run without translation. */
export function getWorkReadingDirection(workId: string) {
  return withLibraryNavigationRead(async () => {
    const work = await readWorkFile(workId);
    if (!work) throw new Error("작품을 찾지 못했습니다.");
    return work.readingDirection ?? "auto";
  });
}

/** Read the preceding episodes in the user's work order without loading checkpoint images. */
export function readPrecedingChapters(workId: string, chapterId: string) {
  return withLibraryNavigationRead(async () => {
    const work = await readWorkFile(workId);
    const index = work?.chapterOrder.indexOf(chapterId) ?? -1;
    if (!work || index <= 0) return [];
    const ids = work.chapterOrder
      .slice(Math.max(0, index - 2), index)
      .reverse();
    const chapters = await Promise.all(
      ids.map((id) => readChapterFile(workId, id)),
    );
    return chapters.flatMap((chapter) =>
      chapter ? [hydrateChapter(chapter)] : [],
    );
  });
}

export async function resolvePagesForRun(
  chapterId: string,
  runMode: Parameters<typeof resolvePagesForRunUnlocked>[1],
  pageId?: string,
  pageIds?: string[],
): Promise<Awaited<ReturnType<typeof resolvePagesForRunUnlocked>>> {
  return withLibraryNavigationRead(() =>
    resolvePagesForRunUnlocked(chapterId, runMode, pageId, pageIds),
  );
}

export function getRunPaths(
  chapterId: string,
  runId: string,
): Promise<ChapterRunPaths> {
  return withLibraryNavigationRead(async () => {
    const locator = await findChapterLocation(chapterId);
    if (!locator) {
      throw new Error("화를 찾지 못했습니다.");
    }
    const chapterDir = join(
      getWorksRoot(),
      locator.workId,
      "chapters",
      locator.chapterId,
    );
    const runDir = join(chapterDir, "runs", runId);
    return { chapterDir, runDir };
  });
}

export async function loadTranslationCheckpoint(
  chapterDir: string,
  page: MangaPage,
): Promise<LoadedTranslationCheckpoint> {
  return withLibraryNavigationRead(() =>
    loadTranslationCheckpointArtifact(chapterDir, page),
  );
}

export function getChapterPageMetadata(workId: string, chapterId: string) {
  return withLibraryNavigationRead(() =>
    getChapterPageMetadataUnlocked(workId, chapterId),
  );
}

export function readChapterPageIndex(chapterId: string) {
  return withLibraryNavigationRead(() =>
    readChapterPageIndexUnlocked(chapterId),
  );
}
