import { stageLibraryChapterHistory } from "./libraryChapterHistory";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import {
  SOUND_EFFECT_IMAGE_RECOVERY_FILE,
  SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID,
  type SoundEffectImageRecoveryPlan,
} from "../soundEffectImageRecoveryPlan";
import {
  ChapterStoryMemorySchema,
  LibraryChapterFileSchema,
  LibraryWorkFileSchema,
  StoredLibraryIndexFileSchema,
  WorkStyleGuideSchema,
} from "../../shared/ipcSchemas";
import type {
  ChapterStoryMemory,
  WorkStyleGuide,
} from "../../shared/workContextTypes";
import { dirname, join } from "node:path";
import {
  getChapterFilePath,
  getLibraryIndexPath,
  getLibraryRoot,
  getWorkFilePath,
  getWorksRoot,
} from "./libraryPaths";
import {
  validateChapterFilePaths,
  validateIndexFile,
  validateWorkFile,
  type ChapterFile,
  type StoredIndexFile,
  type WorkFile,
} from "./libraryFiles";
import { readLibraryJsonFile } from "./libraryJsonValidation";
import type { LibraryTransaction } from "./libraryTransaction";
import { assertSafeStoreId } from "./libraryStoreIds";
import {
  assertPathWithinRootWithoutSymlinks,
  pathState,
  writeDurableJsonFile,
} from "./libraryTransactionStorage";

export type SoundEffectRecoveryBuilder = (
  stored: ChapterSnapshot,
) => SoundEffectImageRecoveryPlan;

/** The library determines the destination. A new run and its first checkpoint
 * publish together even when the chapter has no runs directory yet. */
export async function stageSoundEffectRecovery(
  transaction: LibraryTransaction,
  stored: ChapterSnapshot,
  recovery: SoundEffectRecoveryBuilder,
): Promise<void> {
  const chapterId = stored.id;
  const chapterDir = dirname(getChapterFilePath(stored.workId, chapterId));
  const plan = recovery(stored);
  if (
    plan.chapterId !== chapterId ||
    typeof plan.runId !== "string" ||
    !SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID.test(plan.runId)
  )
    throw new Error("효과음 복구 작업 ID가 올바르지 않습니다.");
  const runs = join(chapterDir, "runs");
  const directory = join(runs, plan.runId);
  const path = join(directory, SOUND_EFFECT_IMAGE_RECOVERY_FILE);
  await assertPathWithinRootWithoutSymlinks(getLibraryRoot(), path, {
    allowMissingTarget: true,
  });
  if ((await pathState(directory)) === "directory")
    return transaction.stageJsonReplacement(path, plan);
  const missingRuns = (await pathState(runs)) === "missing";
  const { stagingDirectory } = await transaction.createPublishedDirectory(
    missingRuns ? runs : directory,
  );
  await writeDurableJsonFile(
    join(
      stagingDirectory,
      missingRuns ? plan.runId : "",
      SOUND_EFFECT_IMAGE_RECOVERY_FILE,
    ),
    plan,
  );
}

export async function stageIndexFile(
  transaction: LibraryTransaction,
  index: StoredIndexFile,
): Promise<void> {
  const checked = validateIndexFile(
    readLibraryJsonFile(StoredLibraryIndexFileSchema, index),
  );
  await transaction.stageJsonReplacement(getLibraryIndexPath(), checked);
}

export async function stageWorkFile(
  transaction: LibraryTransaction,
  work: WorkFile,
  observeStaged?: (sha256: string) => void,
): Promise<void> {
  const checked = validateWorkFile(
    work.id,
    readLibraryJsonFile(LibraryWorkFileSchema, work),
  );
  await transaction.stageJsonReplacement(
    getWorkFilePath(work.id),
    checked,
    observeStaged,
  );
}

export async function stageChapterFile(
  transaction: LibraryTransaction,
  chapter: ChapterFile,
): Promise<void> {
  const checked = validateChapterFilePaths(
    chapter.workId,
    chapter.id,
    readLibraryJsonFile(LibraryChapterFileSchema, chapter),
  );
  await transaction.stageJsonReplacement(
    getChapterFilePath(chapter.workId, chapter.id),
    checked,
  );
  await stageLibraryChapterHistory(transaction, checked);
}

export async function stageStyleGuideFile(
  transaction: LibraryTransaction,
  guide: WorkStyleGuide,
): Promise<void> {
  const checked = readLibraryJsonFile(WorkStyleGuideSchema, guide);
  assertSafeStoreId(checked.workId, "작품 ID가 올바르지 않습니다.");
  await transaction.stageJsonReplacement(
    join(getWorksRoot(), checked.workId, "style-guide.json"),
    checked,
  );
}

export async function stageStoryMemoryFile(
  transaction: LibraryTransaction,
  memory: ChapterStoryMemory,
): Promise<void> {
  const checked = readLibraryJsonFile(ChapterStoryMemorySchema, memory);
  assertSafeStoreId(checked.workId, "작품 ID가 올바르지 않습니다.");
  assertSafeStoreId(checked.chapterId, "화 ID가 올바르지 않습니다.");
  await transaction.stageJsonReplacement(
    join(
      getWorksRoot(),
      checked.workId,
      "chapters",
      checked.chapterId,
      "story-memory.json",
    ),
    checked,
  );
}
