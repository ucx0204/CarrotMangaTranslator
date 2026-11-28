import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BackupProgress } from "../../shared/environmentBackup";
import {
  LibraryWorkFileSchema,
  StoredLibraryIndexFileSchema,
} from "../../shared/ipcLibrarySchemas";
import { WorkStyleGuideSchema } from "../../shared/ipcWorkContextSchemas";
import { readIndexFile, readWorkFile } from "../libraryStore/libraryFiles";
import { runLibraryTransaction } from "../libraryStore/libraryTransaction";
import { stageIndexFile } from "../libraryStore/libraryTransactionFiles";
import { writeJsonFile } from "../libraryStore/storage";
import { makeUniqueTitleInList } from "../libraryStore/titles";
import {
  exists,
  readBackupJson,
  copyBackupFile,
  assertFreeSpace,
} from "./files";
import { copyBackupChapterMetadata } from "./copyChapter";
import { backupRelativePath, type BackupInventoryEntry } from "./policy";

export async function listBackupWorks(library: string) {
  const file = join(library, "index.json");
  if (!(await exists(file))) return [];
  const index = StoredLibraryIndexFileSchema.parse(await readBackupJson(file));
  const works = [];
  for (const id of index.workOrder) {
    backupRelativePath(id);
    const work = LibraryWorkFileSchema.parse(
      await readBackupJson(join(library, "works", id, "work.json")),
    );
    if (work.id !== id) throw new Error("Work identity mismatch.");
    works.push(work);
  }
  return works;
}

type Work = Awaited<ReturnType<typeof listBackupWorks>>[number];
type CopyContext = {
  stage: string;
  library: string;
  signal: AbortSignal;
  progress: (bytes: number) => void;
};

export async function addBackupWorks(
  stage: string,
  library: string,
  workIds: string[],
  inventory: BackupInventoryEntry[],
  signal: AbortSignal,
  progress: BackupProgress,
  seal: () => void,
) {
  const selected = new Set(workIds);
  const works = (await listBackupWorks(join(stage, "library"))).filter((work) =>
    selected.has(work.id),
  );
  if (!works.length || works.length !== workIds.length)
    throw new Error("Invalid work selection.");
  const files = new Map<string, BackupInventoryEntry[]>();
  let total = 0,
    copied = 0;
  for (const file of inventory) {
    const [root, group, id] = file.path.split("/", 3);
    if (root !== "library" || group !== "works" || !selected.has(id)) continue;
    const entries = files.get(id) ?? [];
    entries.push(file);
    files.set(id, entries);
    total += file.size;
  }
  await assertFreeSpace(stage, total);
  const context = {
    stage,
    library,
    signal,
    progress: (bytes: number) =>
      progress((copied += bytes), total, "backup-copying"),
  };
  await runLibraryTransaction("environment-backup-add", async (tx) => {
    const index = await readIndexFile();
    const titles = new Set<string>();
    for (const id of index.workOrder) {
      const current = await readWorkFile(id);
      if (current) titles.add(current.title);
    }
    for (const work of works) {
      signal.throwIfAborted();
      const id = randomUUID();
      const target = await tx.createPublishedDirectory(
        join(library, "works", id),
      );
      const title = makeUniqueTitleInList(
        work.title,
        titles,
        LibraryWorkFileSchema.shape.title.maxLength ?? undefined,
      );
      await copyWork(
        context,
        work,
        { id, title, directory: target.stagingDirectory },
        files.get(work.id) ?? [],
      );
      index.workOrder.push(id);
    }
    await stageIndexFile(tx, index);
    tx.beforePublish(async () => {
      signal.throwIfAborted();
      seal();
    });
  });
}

async function copyWork(
  context: CopyContext,
  work: Work,
  target: { id: string; title: string; directory: string },
  files: BackupInventoryEntry[],
) {
  const prefix = `library/works/${work.id}/`;
  const chapters = new Map(
    work.chapterOrder.map((id) => [backupRelativePath(id), randomUUID()]),
  );
  for (const file of files) {
    context.signal.throwIfAborted();
    const relative = file.path.slice(prefix.length);
    const [group, sourceId, ...rest] = relative.split("/");
    let destination = relative;
    if (group === "chapters") {
      const id = chapters.get(sourceId);
      if (!id) continue; // Only publish chapters belonging to this work, never its trash.
      destination = join(group, id, ...rest);
    }
    await copyBackupFile(
      join(context.stage, file.path),
      join(target.directory, destination),
      context.signal,
      context.progress,
    );
  }
  for (const [sourceId, id] of chapters) {
    context.signal.throwIfAborted();
    await copyBackupChapterMetadata({
      directory: join(target.directory, "chapters", id),
      published: join(context.library, "works", target.id, "chapters", id),
      prefix: prefix + "chapters/" + sourceId + "/",
      oldWorkId: work.id,
      oldChapterId: sourceId,
      workId: target.id,
      chapterId: id,
      signal: context.signal,
    });
  }
  const guidePath = join(target.directory, "style-guide.json");
  if (await exists(guidePath)) {
    const guide = WorkStyleGuideSchema.parse(await readBackupJson(guidePath));
    if (guide.workId !== work.id)
      throw new Error("Work glossary identity mismatch.");
    await writeJsonFile(guidePath, { ...guide, workId: target.id });
  }
  await writeJsonFile(join(target.directory, "work.json"), {
    ...work,
    id: target.id,
    title: target.title,
    chapterOrder: [...chapters.values()],
  });
}
