import type { MangaPage } from "../../shared/libraryTypes";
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

export function buildPageImageExportRelativePath({
  chapterIndex,
  chapterTitle,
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
  const outputDir = resolveManualChapterOutputDir(
    "",
    { chapterIndex, chapter: { title: chapterTitle }, pages: selectedPages },
    preserveSourceNames,
  );
  return resolveManualPageOutputPath({
    outputDir,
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

export function resolveManualChapterOutputDir(
  outputDir: string,
  entry: {
    chapterIndex: number;
    chapter: { title: string };
    pages?: ReadonlyArray<{ page: Pick<MangaPage, "sourceRelativePath"> }>;
  },
  preserveSourceNames: boolean,
): string {
  const hasSourceRelativePaths = entry.pages?.every(({ page }) =>
    Boolean(page.sourceRelativePath),
  );
  if (preserveSourceNames && hasSourceRelativePaths) return outputDir;
  return join(
    outputDir,
    `${formatPageImageExportOrder(entry.chapterIndex)}-${sanitizeOutputPathSegment(entry.chapter.title, "chapter")}`,
  );
}

export function resolveManualPageOutputPath({
  outputDir,
  outputFormat,
  page,
  pageIndex,
  preserveSourceNames,
  usedPaths,
}: {
  outputDir: string;
  outputFormat: PageImageExportFormat | "psd";
  page: Pick<
    MangaPage,
    "name" | "outputBaseName" | "sourceFileName" | "sourceRelativePath"
  >;
  pageIndex: number;
  preserveSourceNames: boolean;
  usedPaths?: Set<string>;
}): string {
  const sourceName = page.sourceFileName ?? page.name;
  const extension =
    outputFormat === "source"
      ? `.${resolveSourceImageFormat(extname(sourceName)).extension}`
      : outputFormat === "jpeg"
        ? ".jpg"
        : `.${outputFormat}`;
  const explicit = explicitPageOutputBase(page);
  if (explicit !== undefined) return join(outputDir, `${explicit}${extension}`);
  if (!preserveSourceNames) {
    return reserveAutomaticOutputPath(
      join(
        outputDir,
        `${formatPageImageExportOrder(pageIndex)}-${sanitizeOutputBaseName(page.name)}${extension}`,
      ),
      usedPaths,
    );
  }
  const relativeSource = (page.sourceRelativePath ?? sourceName).replaceAll(
    "\\",
    "/",
  );
  const segments = relativeSource
    .split("/")
    .filter(Boolean)
    .map((segment, index, all) =>
      index === all.length - 1
        ? sanitizeOutputBaseName(segment)
        : sanitizeOutputPathSegment(segment, "folder"),
    );
  return reserveAutomaticOutputPath(
    join(
      outputDir,
      ...segments.slice(0, -1),
      `${segments.at(-1) ?? "page"}${extension}`,
    ),
    usedPaths,
  );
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
