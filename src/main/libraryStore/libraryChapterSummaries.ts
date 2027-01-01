import { stat } from "node:fs/promises";
import { z } from "zod";
import { LibraryChapterFileSchema } from "../../shared/ipcSchemas";
import { MAX_PAGES_PER_REQUEST } from "../../shared/ipcSchemaPrimitives";
import type { LibraryChapterSummary } from "../../shared/libraryTypes";
import { assertUniqueIds, readLibraryJsonFile } from "./libraryJsonValidation";
import { getChapterFilePath } from "./libraryPaths";
import { readJsonFile } from "./storage";
import { tryChapterBlockRanges } from "../runtimeSupport/nativeRaster";
import { logLibraryWarning } from "./libraryLogger";
import { PageWorkflowReceiptSchema } from "../../shared/pageWorkflowReceipt";
import { resolveChapterStatus } from "./chapterRecords";

const ChapterSummaryPageStateSchema = z.object({
  blocks: z.array(z.unknown()).optional(),
  pageWorkflow: PageWorkflowReceiptSchema.optional(),
  analysisStatus: z.enum(["idle", "running", "completed", "failed"]),
  translationCompletion: z
    .object({
      status: z.enum(["pending", "completed", "failed"]),
      workflow: z.enum(["erase-original", "bubble-layout"]).optional(),
    })
    .optional(),
});

const LibraryChapterSummarySourceSchema = LibraryChapterFileSchema.pick({
  id: true,
  workId: true,
  title: true,
  sourceKind: true,
  importSource: true,
  status: true,
  pageOrder: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  pages: z.array(z.unknown()).max(MAX_PAGES_PER_REQUEST),
});

// The status reader only distinguishes absent, empty and non-empty blocks.
// Keep this projection private to summary reads. Editing and recovery must
// always load the complete payload, including all glyph and layout data.
const nonempty = Buffer.from("[null]");
function summaryBytes(source: Buffer) {
  try {
    return compactChapterBlocks(source);
  } catch (error) {
    logLibraryWarning(
      "Using the complete chapter after a summary projection failed",
      {
        reason: error instanceof Error ? error.message : String(error),
      },
    );
    return undefined;
  }
}

function compactChapterBlocks(source: Buffer) {
  const ranges = tryChapterBlockRanges(source);
  if (!ranges) return;
  const parts: Buffer[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const start = ranges[i],
      end = ranges[i + 1];
    if (
      start <= cursor ||
      end > source.length ||
      end - start < 128 ||
      source[start] !== 91 ||
      source[end - 1] !== 93
    )
      return;
    // Accept the compact and indented storage formats. Extra whitespace in
    // imported records can always use the full JSON reader.
    const key = source.toString("latin1", Math.max(0, start - 10), start);
    if (!key.endsWith('"blocks":') && key !== '"blocks": ') return;
    parts.push(source.subarray(cursor, start), nonempty);
    cursor = end;
  }
  parts.push(source.subarray(cursor));
  return Buffer.concat(parts);
}

async function readChapterSummarySource(
  workId: string,
  chapterId: string,
): Promise<LibraryChapterSummary | null> {
  const payload = await readJsonFile<unknown | null>(
    getChapterFilePath(workId, chapterId),
    null,
    summaryBytes,
  );
  if (!payload) {
    return null;
  }
  const chapter = readLibraryJsonFile(
    LibraryChapterSummarySourceSchema,
    payload,
  );
  assertChapterSummaryIdentity(chapter.id, chapter.workId, chapterId, workId);
  assertUniqueIds(chapter.pageOrder, "화 파일에 중복된 페이지 ID가 있습니다.");
  return {
    id: chapter.id,
    workId: chapter.workId,
    title: chapter.title,
    status: resolveStoredChapterSummaryStatus(chapter.pages, chapter.status),
    createdAt: chapter.createdAt,
    updatedAt: chapter.updatedAt,
    pageCount: chapter.pages.length,
  };
}

function resolveStoredChapterSummaryStatus(
  pages: unknown[],
  storedStatus: LibraryChapterSummary["status"],
): LibraryChapterSummary["status"] {
  const parsed = z.array(ChapterSummaryPageStateSchema).safeParse(pages);
  return parsed.success ? resolveChapterStatus(parsed.data) : storedStatus;
}

function assertChapterSummaryIdentity(
  storedChapterId: string,
  storedWorkId: string,
  expectedChapterId: string,
  expectedWorkId: string,
): void {
  if (storedChapterId !== expectedChapterId) {
    throw new Error("화 파일 ID와 저장 경로가 일치하지 않습니다.");
  }
  if (storedWorkId !== expectedWorkId) {
    throw new Error("화 파일의 작품 ID와 저장 경로가 일치하지 않습니다.");
  }
}

/** File identity includes nanosecond change time, so atomic publication,
 * rollback, deletion/recreation and external edits invalidate the projection.
 * Full chapter payloads are never retained by this cache. */
async function chapterFileFingerprint(path: string): Promise<string | null> {
  try {
    const value = await stat(path, { bigint: true });
    return [
      value.dev,
      value.ino,
      value.size,
      value.mtimeNs,
      value.ctimeNs,
    ].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

type SummaryLoader = () => Promise<LibraryChapterSummary | null>;

// A summary drops the bulk of the payload. Navigation also constructs full
// editable copies, so it has fewer concurrent reads and a separate queue.
export function createChapterReader(kind: "summary" | "navigation") {
  const limit = kind === "summary" ? 4 : 2;
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(load: () => Promise<T>) => {
    if (active < limit) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await load();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export function createChapterSummaryCache(
  fingerprint: (
    path: string,
  ) => Promise<string | null> = chapterFileFingerprint,
  limit = 4096,
) {
  const entries = new Map<
    string,
    { stamp: string; summary: LibraryChapterSummary }
  >();
  const pending = new Map<
    string,
    { stamp: string; result: ReturnType<SummaryLoader> }
  >();
  const read = createChapterReader("summary");
  function remember(
    path: string,
    stamp: string,
    summary: LibraryChapterSummary,
  ) {
    entries.set(path, { stamp, summary });
    while (entries.size > limit) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }
  return async (path: string, load: SummaryLoader) => {
    const before = await fingerprint(path);
    const cached = entries.get(path);
    if (cached?.stamp === before) {
      entries.delete(path);
      entries.set(path, cached);
      return { ...cached.summary };
    }
    entries.delete(path);
    if (before === null) {
      pending.delete(path);
      return read(load);
    }
    let request = pending.get(path);
    if (request?.stamp !== before) {
      // An intervening deletion or replacement revokes publication rights,
      // even if an older read happens to finish after the path reappears.
      const result = read(load)
        .then(async (summary) => {
          const after = await fingerprint(path);
          if (
            summary &&
            before === after &&
            limit > 0 &&
            pending.get(path)?.result === result
          )
            remember(path, before, { ...summary });
          return summary;
        })
        .finally(() => {
          if (pending.get(path)?.result === result) pending.delete(path);
        });
      request = { stamp: before, result };
      pending.set(path, request);
    }
    const summary = await request.result;
    return summary && { ...summary };
  };
}

const readCachedChapterSummary = createChapterSummaryCache();

export function readChapterSummaryFile(workId: string, chapterId: string) {
  return readCachedChapterSummary(getChapterFilePath(workId, chapterId), () =>
    readChapterSummarySource(workId, chapterId),
  );
}
