import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { PageImageExportFormat } from "../../shared/pageImageExportTypes";
import { explicitPageOutputBase } from "../../shared/pageOutputNaming";
import { sanitizeOutputPathSegment } from "../../shared/outputPathSegment";
import { basename, dirname, extname, join } from "node:path";
import { resolveSourceImageFormat } from "../../shared/sourceImageFormat";

function formatPageImageExportOrder(index: number): string {
  return String(index + 1).padStart(3, "0");
}

function sanitizeOutputBaseName(value: string): string {
  const raw = basename(value, extname(value)) || "page";
  return sanitizeOutputPathSegment(raw, "page");
}

type SourcePage = Pick<
  MangaPage,
  "name" | "sourceFileName" | "sourceRelativePath"
>;
type SourceChapter = Pick<ChapterSnapshot, "title"> &
  Partial<Pick<ChapterSnapshot, "sourceKind" | "pages">>;

/** Keep capture format and extension in sync even on older folder imports. */
export function manualPageSourceFormat(page: SourcePage) {
  const name = page.sourceFileName || page.sourceRelativePath || page.name;
  return resolveSourceImageFormat(extname(name.replaceAll("\\", "/")));
}

function matchesImportedFolder(folder: string, title: string) {
  if (folder === title || folder.endsWith("/" + title)) return true;
  // Multi-root aliases start at (2), while unique chapter titles start at
  // (1). A collision suffix is part of the original path, not a rename.
  const alias = /^(.+) \(([1-9]\d*)\)$/.exec(folder);
  return !!alias && title === `${alias[1]} (${Number(alias[2]) - 1})`;
}

function folderImportLayout(chapter: SourceChapter, outputDir: string) {
  const name = sanitizeOutputPathSegment(
    chapter.title.replace(/[<>:"/\\|?*]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) + 0xfee0),
    ),
    "chapter",
  );
  // One folder import owns a single directory. A batch may also include
  // an outer root alias or ancestors, which must survive a chapter rename.
  let folder = "";
  for (const page of chapter.pages ?? []) {
    const relative = page.sourceRelativePath?.replaceAll("\\", "/") ?? "";
    const parent = relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
    if (!parent) continue;
    // Mixed legacy pages have no unambiguous shared folder to rename.
    if (folder && folder !== parent) return { outputDir, fallbackFolder: name };
    folder = parent;
  }
  const parts = folder.split("/").filter(Boolean);
  const title = chapter.title.replaceAll("\\", "/");
  if (!folder || !matchesImportedFolder(folder, title)) {
    parts.pop();
    parts.push(name);
  }
  return {
    outputDir: join(
      outputDir,
      ...parts.map((part) => sanitizeOutputPathSegment(part, "folder")),
    ),
    sourceFolderResolved: true,
  };
}

export function buildPageImageExportRelativePath({
  chapterIndex,
  chapterTitle,
  chapter,
  pageIndex,
  pageName,
  sourceFileName,
  outputBaseName,
  sourceRelativePath,
  preserveSourceNames = false,
  selectedPages,
  usedPaths,
  outputFormat = "source",
}: {
  chapterIndex: number;
  chapterTitle: string;
  chapter?: SourceChapter;
  pageIndex: number;
  pageName: string;
  sourceFileName?: string;
  outputBaseName?: string;
  sourceRelativePath?: string;
  preserveSourceNames?: boolean;
  usedPaths?: Set<string>;
  selectedPages?: ReadonlyArray<{
    page: Pick<MangaPage, "sourceRelativePath">;
  }>;
  outputFormat?: "source" | "png" | "jpeg" | "webp" | "psd";
}): string {
  const layout = resolveManualChapterLayout(
    "",
    {
      chapterIndex,
      chapter: chapter ?? { title: chapterTitle },
      pages: selectedPages,
    },
    preserveSourceNames,
  );
  return resolveManualPageOutputPath({
    ...layout,
    outputFormat,
    page: {
      name: pageName,
      sourceFileName,
      outputBaseName,
      sourceRelativePath,
    },
    pageIndex,
    preserveSourceNames,
    usedPaths,
  }).replaceAll("/", "\\");
}

export function resolveManualChapterLayout(
  outputDir: string,
  entry: {
    chapterIndex: number;
    chapter: SourceChapter;
    pages?: ReadonlyArray<{ page: Pick<MangaPage, "sourceRelativePath"> }>;
  },
  preserveSourceNames: boolean,
) {
  if (preserveSourceNames && entry.chapter.sourceKind === "folder")
    return folderImportLayout(entry.chapter, outputDir);
  const hasSourceRelativePaths = entry.pages?.every(({ page }) =>
    Boolean(page.sourceRelativePath),
  );
  if (preserveSourceNames && hasSourceRelativePaths) return { outputDir };
  return {
    outputDir: join(
      outputDir,
      `${formatPageImageExportOrder(entry.chapterIndex)}-${sanitizeOutputPathSegment(entry.chapter.title, "chapter")}`,
    ),
  };
}

function manualPageExtension(
  outputFormat: PageImageExportFormat | "psd",
  page: SourcePage,
) {
  if (outputFormat === "source")
    return "." + manualPageSourceFormat(page).extension;
  return outputFormat === "jpeg" ? ".jpg" : "." + outputFormat;
}

export function resolveManualPageOutputPath({
  outputDir,
  sourceFolderResolved,
  fallbackFolder,
  outputFormat,
  page,
  pageIndex,
  preserveSourceNames,
  usedPaths,
}: {
  outputDir: string;
  sourceFolderResolved?: boolean;
  fallbackFolder?: string;
  outputFormat: PageImageExportFormat | "psd";
  page: Pick<
    MangaPage,
    "name" | "outputBaseName" | "sourceFileName" | "sourceRelativePath"
  >;
  pageIndex: number;
  preserveSourceNames: boolean;
  usedPaths?: Set<string>;
}): string {
  const extension = manualPageExtension(outputFormat, page);
  const explicit = explicitPageOutputBase(page);
  if (!preserveSourceNames) {
    if (explicit !== undefined)
      return join(outputDir, `${explicit}${extension}`);
    return reserveAutomaticOutputPath(
      join(
        outputDir,
        `${formatPageImageExportOrder(pageIndex)}-${sanitizeOutputBaseName(page.name)}${extension}`,
      ),
      usedPaths,
    );
  }
  const relativeSource = (
    page.sourceRelativePath ||
    page.sourceFileName ||
    page.name
  ).replaceAll("\\", "/");
  const segments = relativeSource.split("/").filter(Boolean);
  const file = segments.pop() ?? "page";
  const folders = sourceFolderResolved ? [] : segments;
  if (!folders.length && fallbackFolder) folders.push(fallbackFolder);
  const target = join(
    outputDir,
    ...folders.map((segment) => sanitizeOutputPathSegment(segment, "folder")),
    `${explicit ?? sanitizeOutputBaseName(file)}${extension}`,
  );
  return explicit === undefined
    ? reserveAutomaticOutputPath(target, usedPaths)
    : target;
}

function reserveAutomaticOutputPath(
  preferred: string,
  used?: Set<string>,
): string {
  if (!used) return preferred;
  const extension = extname(preferred);
  const stem = basename(preferred, extension);
  let candidate = preferred;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = join(dirname(preferred), `${stem} (${suffix})${extension}`);
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}
