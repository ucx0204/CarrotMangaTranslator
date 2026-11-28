import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { LibraryChapterFileSchema } from "../../shared/ipcLibrarySchemas";
import { ChapterStoryMemorySchema } from "../../shared/ipcWorkContextSchemas";
import { writeJsonFile } from "../libraryStore/storage";
import { exists, readBackupJson } from "./files";
import { portableLibraryPath, relocateBackupCheckpoint } from "./library";
import { relocateBackupWorkflow } from "./workflow";

type ChapterCopy = {
  directory: string;
  published: string;
  prefix: string;
  oldWorkId: string;
  oldChapterId: string;
  workId: string;
  chapterId: string;
  signal: AbortSignal;
};

export async function copyBackupChapterMetadata(copy: ChapterCopy) {
  const path = join(copy.directory, "chapter.json");
  const chapter = LibraryChapterFileSchema.parse(await readBackupJson(path));
  if (chapter.workId !== copy.oldWorkId || chapter.id !== copy.oldChapterId)
    throw new Error("Chapter identity mismatch.");
  const pageIds = new Map<string, string>();
  for (const page of chapter.pages) pageIds.set(page.id, randomUUID());
  const remap = (id: string) => {
    const next = pageIds.get(id);
    if (!next) throw new Error("Unknown page in chapter order.");
    return next;
  };
  const pages = [];
  for (const before of chapter.pages) {
    copy.signal.throwIfAborted();
    const after = structuredClone(before);
    after.id = remap(before.id);
    await copyPagePaths(copy, after);
    for (const observation of after.fontContinuity?.observations ?? [])
      observation.pageId =
        pageIds.get(observation.pageId) ?? observation.pageId;
    relocateBackupWorkflow(before, after);
    await relocateBackupCheckpoint(copy.directory, before, after, copy.workId);
    pages.push(after);
  }
  await writeJsonFile(path, {
    ...chapter,
    workId: copy.workId,
    id: copy.chapterId,
    pageOrder: chapter.pageOrder.map(remap),
    pages,
  });
  const memoryPath = join(copy.directory, "story-memory.json");
  if (await exists(memoryPath)) {
    const memory = ChapterStoryMemorySchema.parse(
      await readBackupJson(memoryPath),
    );
    if (
      memory.workId !== copy.oldWorkId ||
      memory.chapterId !== copy.oldChapterId
    )
      throw new Error("Story memory identity mismatch.");
    await writeJsonFile(memoryPath, {
      ...memory,
      workId: copy.workId,
      chapterId: copy.chapterId,
      pages: memory.pages.map((page) => ({
        ...page,
        pageId: pageIds.get(page.pageId) ?? page.pageId,
      })),
    });
  }
}

async function copyPagePaths(
  copy: ChapterCopy,
  page: import("../../shared/libraryTypes").LibraryPageRecord,
) {
  for (const key of [
    "imagePath",
    "inpaintedImagePath",
    "inpaintMaskPath",
  ] as const) {
    if (!page[key]) continue;
    const relative = portableLibraryPath(page[key]);
    const suffix = relative.slice(copy.prefix.length);
    if (
      !relative.startsWith(copy.prefix) ||
      !(await exists(join(copy.directory, suffix)))
    )
      throw new Error("Invalid chapter image.");
    page[key] = join(copy.published, suffix);
  }
}
