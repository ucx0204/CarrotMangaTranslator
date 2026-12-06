import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { pixelsToBbox } from "../../shared/bboxNormalization";
import type { MangaPage } from "../../shared/libraryTypes";
import { sha256File } from "../runtimeSupport/fileProbe";
import { throwIfAborted } from "./failure";
import type { FontChapterC18Page } from "./fontChapterC18Types";
import { prepareOcrHintsForPages } from "./ocrHints";
import { getOcrHintsCachePath, readCachedOcrHints } from "./ocrHintsCache";
import { buildPageOptions } from "./options";
import { logPipelineWarning } from "./pipelineLogger";
import type { AnalysisRun } from "./prepareAnalysisRun";
import type { OcrBboxResult, OverlayItem } from "./types";

const sourceHint = z.object({
  x1: z.number().finite(),
  y1: z.number().finite(),
  x2: z.number().finite(),
  y2: z.number().finite(),
  ocrText: z.string().trim().min(1),
  rolePrior: z.string().nullish(),
  direction: z.string().nullish(),
});

function originalItems(page: MangaPage, hints: unknown[]): OverlayItem[] {
  return hints.flatMap((value, index) => {
    const hint = sourceHint.safeParse(value);
    if (!hint.success || hint.data.rolePrior === "sound") return [];
    const { x1, y1, x2, y2, ocrText, direction } = hint.data;
    const x = Math.max(0, x1),
      y = Math.max(0, y1);
    const w = Math.min(page.width, x2) - x,
      h = Math.min(page.height, y2) - y;
    if (w <= 0 || h <= 0) return [];
    return [
      {
        id: index + 1,
        type: "nonsolid",
        textRole: "ordinary",
        jp: ocrText,
        ko: "",
        direction:
          direction === "vertical" || direction === "horizontal"
            ? direction
            : undefined,
        bbox: pixelsToBbox({ x, y, w, h }, page.width, page.height),
      },
    ];
  });
}

function isUnprocessed(page: MangaPage) {
  return (
    page.analysisStatus === "idle" &&
    !page.blocks.length &&
    !page.pageWorkflow &&
    !page.translationCompletion &&
    !page.translationCheckpoint &&
    !page.inpaintedImagePath &&
    !Object.keys(page.erasedWorkflowRegions ?? {}).length
  );
}

/** Source-only evidence lives in the app cache. Each result stays bound to the original image bytes. */
export async function readUnprocessedChapterFontPages(
  chapter: readonly MangaPage[],
  selected: ReadonlySet<string>,
  run: AnalysisRun,
  signal: AbortSignal,
) {
  const readings = new Map<string, FontChapterC18Page>();
  const inputs = [];
  for (const [index, page] of chapter.entries()) {
    if (selected.has(page.id) || !isUnprocessed(page)) continue;
    throwIfAborted(signal);
    try {
      const digest = await sha256File(page.imagePath);
      const id = createHash("sha256")
        .update(page.imagePath)
        .update(digest)
        .digest("hex");
      inputs.push({ page, index, id });
    } catch (error) {
      throwIfAborted(signal);
      logPipelineWarning("Unread chapter font source is unavailable", {
        pageId: page.id,
        error,
      });
    }
  }
  if (!inputs.length) return readings;
  const pages = new Map(inputs.map(({ page, id }) => [id, { ...page, id }]));
  const baseOptions = {
    ...run.baseOptions,
    ocrPipeline: "hayai" as const,
    ocrDevice: "cpu" as const,
    ocrBboxProvider: "hayai-regions",
    ocrBboxCommand: undefined,
    ocrBboxHintsPath: undefined,
  };
  const runPaths = {
    chapterDir: join(run.paths.dataRoot, "cache", "editorial-font-context"),
    runDir: baseOptions.outputDir,
  };
  const hints = await prepareOcrHintsForPages({
    ...run.progressContext,
    runtime: run.runtime,
    signal,
    baseOptions,
    pages: [...pages.values()],
    runPaths,
  }).catch(async (error: unknown) => {
    throwIfAborted(signal);
    logPipelineWarning(
      "Chapter font context OCR failed; reusing available source readings",
      { error },
    );
    const cached = new Map<string, OcrBboxResult>();
    for (const page of pages.values()) {
      throwIfAborted(signal);
      const result = await readCachedOcrHints(
        getOcrHintsCachePath(runPaths, page),
        page,
        baseOptions,
      );
      if (result) cached.set(page.id, result.result);
    }
    return cached;
  });
  throwIfAborted(signal);
  for (const { page, index, id } of inputs) {
    const items = originalItems(page, hints.get(id)?.hints ?? []);
    if (items.length)
      readings.set(page.id, {
        page,
        items,
        pageOptions: buildPageOptions(run.baseOptions, page, index, 1),
      });
  }
  return readings;
}
