import {
  prepareRegionArtwork,
  regionArtworkRect,
} from "./regionTranslationArtwork";
import { prepareIdeogramRegion } from "./regionIdeogramLettering";
import { reviewRegionText } from "./regionTranslationReview";
import type { ErasureProgressReporter } from "../inpainting/inpaintingEnginePool";
import { createPageRevision } from "../../shared/pageRevision";
import { recordRegionTranslationHistory } from "./translationRegionHistory";
import type {
  RegionAnalysisRequest,
  RegionAnalysisResult,
} from "../../shared/analysisTypes";
import type { JobEvent, JobFailureGuidance } from "../../shared/jobTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { mapRegionBlocksToPageBlocks } from "../regionCrop";
import { appendAnalyzedPageBlocks } from "../library";
import { runWholePagePipeline } from "../wholePagePipeline";
import { throwIfAborted } from "../pipeline/failure";
import type { TranslationJobContext } from "./translationJobTypes";
import { tMain } from "./localization";
type EmitJobEvent = (event: JobEvent) => void;
type PipelineResult = Awaited<ReturnType<typeof runWholePagePipeline>>;
type RegionCompletionInput = {
  cropRect: Parameters<typeof mapRegionBlocksToPageBlocks>[2];
  emit: EmitJobEvent;
  id: string;
  page: MangaPage;
  request: RegionAnalysisRequest;
  result: PipelineResult;
  signal: AbortSignal;
  cropPage: MangaPage;
  context: TranslationJobContext;
  directory: string;
  appendBlocks: typeof appendAnalyzedPageBlocks;
  artworkDependencies?: Parameters<typeof prepareRegionArtwork>[1];
  letteringSession?: Parameters<
    typeof prepareIdeogramRegion
  >[2]["letteringSession"];
};

async function prepareRegionResult(job: RegionCompletionInput) {
  const { page, cropPage, result, request, context, id, emit } = job;
  const analyzed = result.pages[0];
  assertCompletedRegionPipelineResult(analyzed, result.failureGuidance);
  const input: Parameters<typeof prepareRegionArtwork>[0] = {
    source: page,
    crop: cropPage,
    analyzed,
    rect: job.cropRect,
    request,
    directory: job.directory,
    decode: context.decodeImage,
    signal: job.signal,
    onGpuWait: (detail, transfer) =>
      emitRegionInpainting(
        id,
        emit,
        context.jobs.get(id)?.lastEvent,
        detail,
        transfer,
      ),
  };
  if (request.ideogramLettering)
    return prepareIdeogramRegion(input, request.ideogramLettering, job);
  if (!request.codexTypesetting) {
    const reviewed = await reviewRegionText(analyzed, job, {
      sourcePage: page,
      cropRect: job.cropRect,
    });
    input.analyzed = reviewed.page;
    input.protectedMask = reviewed.protectedMask;
  }
  const { imageEditingError } = result;
  const background =
    imageEditingError && !analyzed.inpaintedImagePath
      ? undefined
      : await prepareRegionArtwork(input, job.artworkDependencies);
  return { analyzed: input.analyzed, background, imageEditingError };
}

export async function completeRegionTranslation(
  job: RegionCompletionInput,
): Promise<RegionAnalysisResult> {
  const {
    context,
    cropRect,
    emit,
    id,
    page,
    request,
    result,
    signal,
    appendBlocks,
  } = job;
  const { analyzed, background, imageEditingError } =
    await prepareRegionResult(job);
  const mappedBlocks = mapRegionBlocksToPageBlocks(
    analyzed.blocks,
    page,
    regionArtworkRect(analyzed, page, cropRect),
  );
  // Commit blocks and background together, rejecting a changed source revision.
  // Commit이 시작되기 전 취소만 이기며, 성공한 commit 뒤에는 cancelled로 뒤집지 않는다.
  throwIfAborted(signal);
  const saved = await appendBlocks(
    request.chapterId,
    request.pageId,
    mappedBlocks,
    ...(request.pageRevision || background || request.textReviewSessionId
      ? [
          {
            expectedRevision: request.pageRevision ?? createPageRevision(page),
            ...(background
              ? {
                  image: {
                    inpaintedImagePath: background,
                    inpaintMaskPath: undefined,
                  },
                }
              : {}),
          },
        ]
      : []),
  );
  emitRegionResult(id, emit, mappedBlocks.length, imageEditingError);
  return {
    status: imageEditingError ? "partial" : "completed",
    history: recordRegionTranslationHistory(
      context.inpaintingRevisionStore,
      request.chapterId,
      page,
      saved.pages.find((item) => item.id === page.id) ?? page,
    ),
    chapter: saved,
    warnings:
      imageEditingError && request.ideogramLettering
        ? [...result.warnings, imageEditingError]
        : result.warnings,
    pageId: request.pageId,
    blockIds: mappedBlocks.map((block) => block.id),
  };
}

// The preceding page_done is a durable checkpoint. Keep only its counters
// and request identity, never a notification, review payload or timing.
function emitRegionInpainting(
  id: string,
  emit: EmitJobEvent,
  last: JobEvent | undefined,
  detail: string | undefined,
  transfer?: Parameters<ErasureProgressReporter>[1],
) {
  const pageIndex = last?.pageIndex ?? 1;
  const pageTotal = last?.pageTotal ?? 1;
  emit({
    id,
    kind: "gemma-analysis",
    status: "running",
    phase: "inpainting_running",
    regionRequestId: last?.regionRequestId,
    progressText: tMain("inpainting.pageRunning", {
      current: pageIndex,
      total: pageTotal,
      target: tMain("inpainting.targets.source"),
    }),
    pageIndex,
    pageTotal,
    progressCurrent: last?.progressCurrent,
    progressTotal: last?.progressTotal,
    attempt: last?.attempt,
    attemptTotal: last?.attemptTotal,
    detail,
    ...transfer,
  });
}

function assertCompletedRegionPipelineResult(
  page: MangaPage | undefined,
  failureGuidance?: JobFailureGuidance,
): asserts page is MangaPage {
  if (page?.analysisStatus === "completed") {
    return;
  }
  const error = new Error(page?.lastError?.trim() || tMain("region.failed"));
  if (failureGuidance) {
    Object.assign(error, { failureGuidance });
  }
  throw error;
}

function emitRegionCompleted(
  id: string,
  emit: EmitJobEvent,
  blockCount: number,
): void {
  emit({
    id,
    kind: "gemma-analysis",
    status: "completed",
    progressText: tMain("region.completed"),
    phase: "done",
    progressCurrent: 1,
    progressTotal: 1,
    pageTotal: 1,
    detail: tMain("units.blocks", { count: blockCount }),
  });
}

function emitRegionResult(
  id: string,
  emit: EmitJobEvent,
  blockCount: number,
  imageEditingError?: string,
) {
  if (imageEditingError)
    emit({
      id,
      kind: "gemma-analysis",
      status: "partial",
      phase: "done",
      progressText: "번역문 저장 · 이미지 작업 실패",
      detail: imageEditingError,
      pageTotal: 1,
    });
  else emitRegionCompleted(id, emit, blockCount);
}
