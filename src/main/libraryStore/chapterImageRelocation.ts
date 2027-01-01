import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { MAX_PAGES_PER_REQUEST } from "../../shared/ipcSchemaPrimitives";
import {
  assertPathWithinRootWithoutSymlinks,
  pathState,
} from "./libraryTransactionStorage";
import { isPathInside, isSupportedImagePath } from "./storage";

type StoredPage = Record<string, unknown>;

function omitBlankOutputFields(page: StoredPage) {
  for (const key of [
    "sourceFileName",
    "sourceRelativePath",
    "outputBaseName",
  ]) {
    const value = page[key];
    if (typeof value === "string" && !value.trim()) delete page[key];
  }
}

// Mutate only the freshly decoded record, before the normal schema and path
// checks. Do not infer a page from its current order or a display filename.
export async function restoreStoredPagePaths(
  payload: unknown,
  worksRoot: string,
  workId: string,
  chapterId: string,
): Promise<void> {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("pages" in payload) ||
    !Array.isArray(payload.pages) ||
    payload.pages.length > MAX_PAGES_PER_REQUEST
  )
    return;
  const dir = resolve(worksRoot, workId, "chapters", chapterId, "pages");
  const marker = `/works/${workId}/chapters/${chapterId}/pages/`;
  const candidates: StoredPage[] = [];
  for (const item of payload.pages as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const page = item as StoredPage;
    omitBlankOutputFields(page);
    if (needsOriginalLookup(page, dir, marker)) candidates.push(page);
  }
  if (candidates.length)
    await recoverStoredOriginals(candidates, worksRoot, dir);
}

function needsOriginalLookup(page: StoredPage, dir: string, marker: string) {
  if (typeof page.id !== "string" || !page.id) return false;
  const path = page.imagePath;
  if (path == null) return true;
  if (typeof path !== "string") return false;
  if (!path.trim()) return true;
  const normalized = normalizePathSeparators(path);
  const file = basename(normalized);
  if (!normalized.endsWith(marker + file)) return false;
  // Normal imports and managed numeric originals never require a directory
  // scan. A copied root or a stale, non-canonical filename can be repaired.
  if (normalized !== normalizePathSeparators(join(dir, file))) return true;
  const stem = basename(file, extname(file));
  return !stem.endsWith("-" + page.id) && !/^\d+$/.test(stem);
}

async function recoverStoredOriginals(
  pages: StoredPage[],
  root: string,
  dir: string,
) {
  await assertPathWithinRootWithoutSymlinks(root, dir, {
    allowMissingTarget: true,
  });
  if ((await pathState(dir)) !== "directory") return;
  const files = new Set<string>();
  const byId = new Map<string, string | null>();
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (!item.isFile() || !isSupportedImagePath(item.name)) continue;
    files.add(item.name);
    const stem = basename(item.name, extname(item.name));
    const match = /^\d{3,}-(.+)$/.exec(stem);
    if (match) byId.set(match[1], byId.has(match[1]) ? null : item.name);
  }
  for (const page of pages) {
    if (typeof page.id !== "string") continue;
    const original = basename(
      normalizePathSeparators(String(page.imagePath ?? "")),
    );
    const recovered = files.has(original) ? original : byId.get(page.id);
    if (recovered) page.imagePath = join(dir, recovered);
  }
}

export function relocateCopiedChapterImagePath({
  worksRoot,
  workId,
  chapterId,
  imagePath,
}: {
  worksRoot: string;
  workId: string;
  chapterId: string;
  imagePath: string;
}): string | null {
  if (typeof imagePath !== "string" || imagePath.length === 0) {
    return null;
  }

  const chapterDir = resolve(join(worksRoot, workId, "chapters", chapterId));
  const normalized = normalizePathSeparators(resolve(imagePath));
  const marker = `/works/${workId}/chapters/${chapterId}/`;
  const markerIndex = normalized.lastIndexOf(marker);

  if (markerIndex >= 0) {
    const relativeToChapter = normalized.slice(markerIndex + marker.length);
    const candidate = resolve(
      chapterDir,
      ...relativeToChapter.split("/").filter(Boolean),
    );
    if (
      isPathInside(chapterDir, candidate) &&
      isSupportedImagePath(candidate)
    ) {
      return candidate;
    }
  }

  const pageCandidate = resolve(join(chapterDir, "pages", basename(imagePath)));
  if (
    existsSync(pageCandidate) &&
    isPathInside(chapterDir, pageCandidate) &&
    isSupportedImagePath(pageCandidate)
  ) {
    return pageCandidate;
  }

  const inpaintedCandidate = resolve(
    join(chapterDir, "inpainted", basename(imagePath)),
  );
  if (
    existsSync(inpaintedCandidate) &&
    isPathInside(chapterDir, inpaintedCandidate) &&
    isSupportedImagePath(inpaintedCandidate)
  ) {
    return inpaintedCandidate;
  }

  return null;
}

function normalizePathSeparators(value: string): string {
  return value.replace(/\\/g, "/");
}
