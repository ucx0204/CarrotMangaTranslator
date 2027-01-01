import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { throwIfAborted } from "../abortSignal";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
} from "node:path";

/** Optional publication hooks; existing callers retain their original writer. */
export type AtomicFilePublication = {
  signal?: AbortSignal;
  beforePrepare?: (temporaryPath: string, targetPath: string) => Promise<void>;
  prepared?: (temporaryPath: string, targetPath: string) => Promise<void>;
  beforeAttempt?: () => Promise<void>;
  committed?: () => Promise<void>;
};

const TRANSIENT_RENAME_ERROR_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_MAX_ATTEMPTS = 12;
const RENAME_INITIAL_DELAY_MS = 25;
const RENAME_MAX_DELAY_MS = 1000;

export function isSupportedImagePath(filePath: string): boolean {
  return [".png", ".jpg", ".jpeg", ".webp"].includes(
    extname(filePath).toLowerCase(),
  );
}

export function isPathInside(rootPath: string, targetPath: string): boolean {
  const child = relative(rootPath, targetPath);
  return (
    child === "" || (!!child && !child.startsWith("..") && !isAbsolute(child))
  );
}

export async function writeJsonFile(
  path: string,
  payload: unknown,
  beforeCommit?: () => void,
  publication?: AtomicFilePublication,
): Promise<void> {
  await writeTextFileAtomically(
    path,
    serializeJsonFile(payload),
    beforeCommit,
    publication,
  );
}

export function serializeJsonFile(payload: unknown): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export async function writeTextFileAtomically(
  path: string,
  contents: string,
  beforeCommit?: () => void,
  publication?: AtomicFilePublication,
): Promise<void> {
  const hooks = publication ?? {};
  const tmpPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );
  throwIfAborted(hooks.signal);
  await hooks.beforePrepare?.(tmpPath, path);
  await mkdir(dirname(path), { recursive: true });
  try {
    await hooks.beforePrepare?.(tmpPath, path);
    throwIfAborted(hooks.signal);
    await writeFile(tmpPath, contents, "utf8");
    await hooks.prepared?.(tmpPath, path);
    beforeCommit?.();
    await renameWithTransientRetry(
      tmpPath,
      path,
      hooks.signal,
      hooks.beforeAttempt,
    );
    await hooks.committed?.();
  } catch (error) {
    try {
      await unlinkIfExists(tmpPath);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `파일 저장과 임시 파일 정리에 모두 실패했습니다: ${path}`,
        { cause: cleanupError },
      );
    }
    throw error;
  }
}

export async function renameWithTransientRetry(
  sourcePath: string,
  destPath: string,
  signal?: AbortSignal,
  beforeAttempt?: () => Promise<void>,
): Promise<void> {
  let delayMs = RENAME_INITIAL_DELAY_MS;
  for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal);
    await beforeAttempt?.();
    throwIfAborted(signal);
    try {
      await rename(sourcePath, destPath);
      return;
    } catch (error) {
      if (attempt >= RENAME_MAX_ATTEMPTS || !isTransientRenameError(error)) {
        throw error;
      }
      throwIfAborted(signal);
      await sleep(delayMs);
      throwIfAborted(signal);
      delayMs = Math.min(RENAME_MAX_DELAY_MS, delayMs * 2);
    }
  }
}

function isTransientRenameError(
  error: unknown,
): error is NodeJS.ErrnoException {
  return (
    isErrnoException(error) &&
    typeof error.code === "string" &&
    TRANSIENT_RENAME_ERROR_CODES.has(error.code)
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function readJsonFile<T>(
  path: string,
  fallback?: T,
  project?: (source: Buffer) => Buffer | undefined,
): Promise<T> {
  let source: Buffer;
  try {
    source = await readFile(path);
  } catch (error) {
    if (
      fallback !== undefined &&
      isErrnoException(error) &&
      error.code === "ENOENT"
    ) {
      return fallback;
    }
    throw error;
  }
  // Decode once. Chunked text reads otherwise leave JSON.parse flattening
  // multi-megabyte strings alongside the chunks for each open chapter.
  // Chapter files re-saved with Windows editors may include a UTF-8 BOM.
  if (source[0] === 0xef && source[1] === 0xbb && source[2] === 0xbf)
    source = source.subarray(3);
  const selected = project?.(source);
  if (selected) {
    try {
      return JSON.parse(selected.toString("utf8")) as T;
    } catch (error) {
      // error-policy-allow: A rejected projection must reparse the complete
      // file. Only the original bytes can authorize a parse failure.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return JSON.parse(source.toString("utf8")) as T;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

export function sortNaturally(values: string[]): string[] {
  return [...values].sort((left, right) =>
    left.localeCompare(right, undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );
}

export async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}
