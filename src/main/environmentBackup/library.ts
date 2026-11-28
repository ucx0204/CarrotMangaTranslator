import { assertUniqueIds } from "../libraryStore/libraryJsonValidation";
import { createHash } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ChapterSnapshotSchema,
  LibraryChapterFileSchema,
  LibraryWorkFileSchema,
  StoredLibraryIndexFileSchema,
} from "../../shared/ipcSchemas";
import { createPageRevision } from "../../shared/pageRevision";
import type { LibraryPageRecord } from "../../shared/libraryTypes";
import { PreparedTranslationCheckpointSchema } from "../pipeline/preparedTranslationCheckpointContract";
import { backupRelativePath, MAX_BACKUP_JSON_BYTES } from "./policy";
import { exists, readBackupJson } from "./files";
import { relocateBackupWorkflow } from "./workflow";

export function portableLibraryPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const marker = normalized.lastIndexOf("/library/works/");
  const relative = marker >= 0 ? normalized.slice(marker + 1) : normalized;
  if (!relative.startsWith("library/works/"))
    throw new Error("A library artifact points outside the library.");
  return backupRelativePath(relative);
}

export async function relocateBackupCheckpoint(
  directory: string,
  before: LibraryPageRecord,
  after: LibraryPageRecord,
  newWorkId?: string,
): Promise<void> {
  const meta = before.translationCheckpoint;
  if (!meta) return;
  const relative = backupRelativePath(meta.artifactPath.replace(/\\/g, "/"));
  if (!/^\.translation-checkpoint-[^/]+\/checkpoint\.json$/.test(relative))
    throw new Error("Invalid checkpoint path.");
  const path = join(directory, relative);
  if ((await lstat(path)).size > MAX_BACKUP_JSON_BYTES)
    throw new Error("Checkpoint document is too large.");
  const original = await readFile(path);
  if (
    original.length !== meta.byteSize ||
    createHash("sha256").update(original).digest("hex") !== meta.sha256
  )
    throw new Error("Checkpoint integrity check failed.");
  const artifact = PreparedTranslationCheckpointSchema.parse(
    JSON.parse(original.toString("utf8")),
  );
  if (
    meta.inputRevision !== artifact.inputRevision ||
    artifact.pageId !== before.id
  )
    throw new Error("Checkpoint binding check failed.");
  // Preserve stale checkpoints as stale; only a valid current binding may be rebound.
  const inputRevision =
    meta.inputRevision === createPageRevision(before)
      ? createPageRevision(after)
      : meta.inputRevision;
  if (newWorkId && artifact.instructions)
    artifact.instructions.workId = newWorkId;
  const bytes = Buffer.from(
    JSON.stringify({ ...artifact, pageId: after.id, inputRevision }),
  );
  await writeFile(path, bytes);
  after.translationCheckpoint = {
    ...meta,
    artifactPath: relative,
    inputRevision,
    byteSize: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function relocatePage(
  root: string,
  chapterPath: string,
  page: LibraryPageRecord,
  destination?: string,
): Promise<LibraryPageRecord> {
  const result = structuredClone(page);
  if (destination) ChapterSnapshotSchema.shape.pageOrder.element.parse(page.id);
  for (const key of [
    "imagePath",
    "inpaintedImagePath",
    "inpaintMaskPath",
  ] as const) {
    const original = page[key];
    if (!original) continue;
    const path = portableLibraryPath(original);
    if (
      !path.startsWith(`${dirname(chapterPath).replace(/\\/g, "/")}/`) ||
      !(await exists(join(root, path)))
    )
      throw new Error(
        "A required library image is missing or belongs to another chapter.",
      );
    result[key] = destination ? join(destination, path) : path;
  }
  relocateBackupWorkflow(page, result);
  await relocateBackupCheckpoint(
    join(root, dirname(chapterPath)),
    page,
    result,
  );
  return result;
}

function backupWorkDirectories(files: string[]): Map<string, Set<string>> {
  const works = new Map<string, Set<string>>();
  for (const path of files) {
    if (!path.startsWith("library/works/")) continue;
    const [, , workId, child, chapterId, file] = path.split("/", 6);
    if (!child) continue;
    const chapters = works.get(workId) ?? new Set<string>();
    works.set(workId, chapters);
    // Legacy share trash has its own recovery rules at startup.
    if (child === "chapters" && file && chapterId !== ".trash")
      chapters.add(chapterId);
  }
  return works;
}

function completeOrder(
  listed: string[],
  directories: Iterable<string>,
): string[] {
  const ids = new Set(listed);
  const missing = Array.from(directories)
    .filter((id) => !ids.has(id))
    .sort();
  return [...listed, ...missing];
}

async function relocateBackupChapter(
  root: string,
  workId: string,
  chapterId: string,
  destination?: string,
): Promise<number> {
  backupRelativePath(chapterId);
  if (destination) ChapterSnapshotSchema.shape.id.parse(chapterId);
  if (chapterId.includes("/")) throw new Error("Invalid chapter ID.");
  const path = `library/works/${workId}/chapters/${chapterId}/chapter.json`;
  const chapter = LibraryChapterFileSchema.parse(
    await readBackupJson(join(root, path)),
  );
  if (chapter.id !== chapterId || chapter.workId !== workId)
    throw new Error("Chapter identity mismatch.");
  assertUniqueIds(chapter.pageOrder, "Duplicate page order.");
  const ids = chapter.pages.map((page) => page.id);
  assertUniqueIds(ids, "Duplicate page ID.");
  if (chapter.pageOrder.some((id) => !ids.includes(id)))
    throw new Error("Invalid page order.");
  const pages: LibraryPageRecord[] = [];
  for (const page of chapter.pages)
    pages.push(await relocatePage(root, path, page, destination));
  await writeFile(join(root, path), JSON.stringify({ ...chapter, pages }));
  return pages.length;
}

async function relocateBackupWork(
  root: string,
  id: string,
  directories: Iterable<string>,
  destination?: string,
) {
  backupRelativePath(id);
  if (destination) ChapterSnapshotSchema.shape.workId.parse(id);
  if (id.includes("/")) throw new Error("Invalid work ID.");
  const path = join(root, "library/works", id, "work.json");
  const work = LibraryWorkFileSchema.parse(await readBackupJson(path));
  if (work.id !== id) throw new Error("Work identity mismatch.");
  assertUniqueIds(work.chapterOrder, "Duplicate chapter ID.");
  const chapterOrder = completeOrder(work.chapterOrder, directories);
  if (chapterOrder.length !== work.chapterOrder.length) {
    const repaired = LibraryWorkFileSchema.parse({ ...work, chapterOrder });
    await writeFile(path, JSON.stringify(repaired));
  }
  let pages = 0,
    indexedPages = 0;
  for (const [position, chapterId] of chapterOrder.entries()) {
    const count = await relocateBackupChapter(root, id, chapterId, destination);
    pages += count;
    if (position < work.chapterOrder.length) indexedPages += count;
  }
  return { pages, indexedPages };
}

export async function relocateBackupLibrary(
  root: string,
  files: string[],
  destination?: string,
) {
  const directories = backupWorkDirectories(files);
  const indexPath = join(root, "library/index.json");
  const hasIndex = await exists(indexPath);
  if (!hasIndex && destination && directories.size)
    throw new Error("Library index is missing.");
  const index = hasIndex
    ? StoredLibraryIndexFileSchema.parse(await readBackupJson(indexPath))
    : { workOrder: [] };
  assertUniqueIds(index.workOrder, "Duplicate work ID.");
  const workOrder = completeOrder(index.workOrder, directories.keys());
  if (workOrder.length !== index.workOrder.length) {
    const repaired = StoredLibraryIndexFileSchema.parse({ workOrder });
    await writeFile(indexPath, JSON.stringify(repaired));
  }
  const summary = { works: workOrder.length, pages: 0 };
  // Old manifests counted only chapters reachable through both stored orders.
  const indexed = { works: index.workOrder.length, pages: 0 };
  for (const [position, id] of workOrder.entries()) {
    const work = await relocateBackupWork(
      root,
      id,
      directories.get(id) ?? [],
      destination,
    );
    summary.pages += work.pages;
    if (position < indexed.works) indexed.pages += work.indexedPages;
  }
  return { summary, indexed };
}
