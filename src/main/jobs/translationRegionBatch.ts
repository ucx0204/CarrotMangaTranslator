import type {
  RegionBatchRequest,
  RegionBatchResult,
} from "../../shared/analysisTypes";
import { MAX_BLOCKS_PER_PAGE } from "../../shared/pageLimits";
import type { JobEvent } from "../../shared/jobTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { PipelineRegionContext } from "../pipeline/types";
import { throwIfAborted } from "../pipeline/failure";
import { mapRegionBlocksToPageBlocks } from "../regionCrop";
import type { JobResourceCleanup } from "./jobLifetimeCleanup";
import { tMain } from "./localization";
import type {
  RegionJobRunnerDependencies,
  TranslationJobContext,
} from "./translationJobTypes";
import { recordRegionTranslationHistory } from "./translationRegionHistory";

type BatchOptions = {
  context: TranslationJobContext;
  request: RegionBatchRequest;
  id: string;
  signal: AbortSignal;
  emit: (event: JobEvent) => void;
  registerResourceCleanup: (cleanup: JobResourceCleanup) => void;
  page: MangaPage;
  pageIndex: number;
  runPaths: Awaited<ReturnType<RegionJobRunnerDependencies["getRunPaths"]>>;
  dependencies: RegionJobRunnerDependencies;
};

export async function runRegionBatch(
  options: BatchOptions,
): Promise<RegionBatchResult> {
  const { request, page, id, signal, emit, runPaths, context, dependencies } =
    options;
  const total = request.regions.length;
  emit({
    id,
    kind: "gemma-analysis",
    status: "starting",
    phase: "booting",
    progressText: tMain("region.preparing"),
    progressCurrent: 0,
    progressTotal: total,
    pageTotal: total,
  });
  const pages: MangaPage[] = [];
  const regionContexts = new Map<string, PipelineRegionContext>();
  for (const region of request.regions) {
    throwIfAborted(signal);
    const { cropPage, cropRect } = await dependencies.createRegionCropPage(
      page,
      region.bbox,
      id + "-" + pages.length,
      runPaths.runDir,
      context.decodeImage,
      signal,
    );
    pages.push(cropPage);
    regionContexts.set(cropPage.id, {
      sourcePage: page,
      sourcePageIndex: options.pageIndex,
      cropRect,
    });
  }
  throwIfAborted(signal);
  const workContext = await dependencies.resolveWorkContextForChapter(
    request.chapterId,
  );
  throwIfAborted(signal);
  const result = await dependencies.runWholePagePipeline({
    jobId: id,
    emit,
    pages,
    runPaths,
    signal,
    onCleanupReady: options.registerResourceCleanup,
    // One source page for review and OCR. Each model input uses its own crop.
    regionContext: regionContexts.get(pages[0].id),
    regionContexts,
    workContext: {
      ...workContext,
      chapterId: request.chapterId,
      recentPageCount: 6,
    },
    writeStoryMemory: false,
  });
  throwIfAborted(signal);
  return completeBatch(options, result, pages, regionContexts);
}

type AnalysisResult = Awaited<
  ReturnType<RegionJobRunnerDependencies["runWholePagePipeline"]>
>;

function collectRegions(
  { request, page }: BatchOptions,
  result: AnalysisResult,
  pages: MangaPage[],
  regionContexts: ReadonlyMap<string, PipelineRegionContext>,
) {
  const analyzed = new Map(result.pages.map((crop) => [crop.id, crop]));
  const blocks: MangaPage["blocks"] = [];
  const outcomes: NonNullable<RegionBatchResult["outcomes"]> = pages.map(
    (crop, index) => {
      const regionId = request.regions[index].id;
      const translated = analyzed.get(crop.id);
      const rect = regionContexts.get(crop.id)?.cropRect;
      if (!rect || translated?.analysisStatus !== "completed")
        return { id: regionId, status: "failed" };
      if (!translated.blocks.length) return { id: regionId, status: "empty" };
      blocks.push(
        ...mapRegionBlocksToPageBlocks(translated.blocks, page, rect),
      );
      return { id: regionId, status: "translated" };
    },
  );
  return { blocks, outcomes };
}

async function completeBatch(
  options: BatchOptions,
  result: AnalysisResult,
  pages: MangaPage[],
  regionContexts: ReadonlyMap<string, PipelineRegionContext>,
): Promise<RegionBatchResult> {
  const { request, page, id, signal, emit, context, dependencies } = options;
  const total = request.regions.length;
  const { blocks, outcomes } = collectRegions(
    options,
    result,
    pages,
    regionContexts,
  );
  if (page.blocks.length + blocks.length > MAX_BLOCKS_PER_PAGE)
    throw new Error(tMain("region.limit"));
  throwIfAborted(signal);
  const saved = blocks.length
    ? await dependencies.appendAnalyzedPageBlocks(
        request.chapterId,
        page.id,
        blocks,
        { expectedRevision: request.pageRevision },
      )
    : undefined;
  const after = saved?.pages.find((item) => item.id === page.id);
  const history =
    after &&
    recordRegionTranslationHistory(
      context.inpaintingRevisionStore,
      request.chapterId,
      page,
      after,
    );
  const failed = outcomes.filter((item) => item.status === "failed").length;
  const empty = outcomes.filter((item) => item.status === "empty").length;
  const status = failed === total ? "failed" : failed ? "partial" : "completed";
  const progressText = tMain("region.summary", {
    done: total - failed - empty,
    failed,
    empty,
  });
  const detail =
    result.pages.find((crop) => crop.analysisStatus === "failed")?.lastError ??
    undefined;
  emit({
    id,
    kind: "gemma-analysis",
    status,
    phase: status === "failed" ? "failed" : "done",
    progressText,
    detail,
    progressCurrent: total,
    progressTotal: total,
    pageTotal: total,
    failureGuidance: result.failureGuidance,
  });
  return {
    status,
    chapter: saved,
    pageId: page.id,
    history,
    outcomes,
    blockIds: blocks.map((block) => block.id),
    warnings: result.warnings,
    failureGuidance: result.failureGuidance,
    error: status === "failed" ? detail || progressText : undefined,
  };
}
