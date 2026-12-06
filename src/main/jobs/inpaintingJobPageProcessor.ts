import { usesRegionInpainting } from "../../shared/inpaintingSettingsTypes";
import type { InpaintingWindowMask } from "../inpainting/inpaintingEngine";
import type { JobEvent } from "../../shared/jobTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import {
  InvalidBubbleLayoutGeometryError,
  runBubbleLayoutPostprocess,
} from "../inpainting/bubbleLayoutRunner";
import {
  applyInpaintingLayoutStates,
  type InpaintingBlockLayoutState,
} from "../inpainting/inpaintingLayoutState";
import {
  resolveEligiblePatternBlocks,
  shouldUseOriginalPatternImage,
} from "../inpainting/patternBlockEligibility";
import {
  runBubbleLayoutMaskPrepass,
  runBubbleLayoutOnlyPage,
} from "./bubbleLayoutJob";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import type { InpaintingJobRuntime } from "./inpaintingJobRuntime";
import type {
  InpaintingJobState,
  InpaintingTarget,
  ProcessedInpaintingPageResult,
} from "./inpaintingJobPageTypes";
import { tMain } from "./localization";
import {
  assertInpaintingPageCanRun,
  assertRequiredBubblePostprocess,
  canCompleteTranslationWorkflowWithoutTargets,
  completeTargetlessInpaintingPage,
  completeTranslationWorkflow,
  countInpaintingPageTargets,
  resolvePreviouslyErasedBlockIds,
  countIncompleteInpaintingTargets,
} from "./inpaintingJobPageCompletion";
import {
  emitInpaintingPageDone,
  emitInpaintingPageRunning,
} from "./inpaintingJobProgress";
import {
  measurePageProcessingStage,
  type PageProcessingTimingCollector,
} from "../pipeline/pageProcessingTiming";

type ProcessInpaintingPageOptions = {
  continueOnNoChanges?: boolean;
  abortController: AbortController;
  context: InpaintingJobContext;
  emit: (event: JobEvent) => void;
  id: string;
  page: MangaPage;
  pageIndex: number;
  pageCount: number;
  state: InpaintingJobState;
  target: InpaintingTarget;
  runtime: InpaintingJobRuntime;
  timing: PageProcessingTimingCollector;
};

type RunInpaintingPagePipelineOptions = Pick<
  ProcessInpaintingPageOptions,
  "context" | "page" | "runtime" | "state" | "target"
> & { signal: AbortSignal; timing: PageProcessingTimingCollector };

type InpaintingExecutionOptions = Omit<
  RunInpaintingPagePipelineOptions,
  "timing"
>;

export async function processInpaintingPage({
  continueOnNoChanges,
  abortController,
  context,
  emit,
  id,
  page,
  pageIndex,
  pageCount,
  state,
  target,
  runtime,
  timing,
}: ProcessInpaintingPageOptions): Promise<ProcessedInpaintingPageResult> {
  const pageTargetCount = countInpaintingPageTargets(page, state, target);
  assertInpaintingPageCanRun(
    abortController.signal,
    page,
    target,
    pageTargetCount === 0 &&
      canCompleteTranslationWorkflowWithoutTargets(page, state, target),
  );
  emitInpaintingPageRunning(id, emit, page, pageIndex, pageCount, {
    pageTargetCount,
    target,
  });
  if (pageTargetCount === 0) {
    const result = completeTargetlessInpaintingPage(page, state, target);
    emitInpaintingPageDone(id, emit, pageIndex, pageCount, target, 0);
    return {
      ...result,
      page: timing.applyInpaintingTiming(result.page),
    };
  }
  const result = target.layoutOnly
    ? await measurePageProcessingStage(timing, page.id, "typography", () =>
        processLayoutOnlyInpaintingPage({
          page,
          state,
          target,
          signal: abortController.signal,
        }),
      )
    : await runInpaintingPagePipeline({
        context,
        page,
        runtime,
        signal: abortController.signal,
        state,
        target,
        timing,
      }).catch((error: unknown) => {
        if (
          !continueOnNoChanges ||
          !(error instanceof InvalidBubbleLayoutGeometryError)
        )
          throw error;
        abortController.signal.throwIfAborted();
        runtime.logError("Invalid bubble geometry on batch inpainting page", {
          jobId: id,
          pageId: page.id,
          error: error.message,
        });
        return { page, blocksErased: 0 };
      });
  abortController.signal.throwIfAborted();
  return finishProcessedInpaintingPage({
    continueOnNoChanges,
    emit,
    id,
    page,
    pageCount,
    pageIndex,
    result,
    state,
    target,
    timing,
  });
}

function finishProcessedInpaintingPage({
  continueOnNoChanges,
  emit,
  id,
  page,
  pageCount,
  pageIndex,
  result,
  state,
  target,
  timing,
}: Omit<
  ProcessInpaintingPageOptions,
  "abortController" | "context" | "runtime"
> & {
  result: ProcessedInpaintingPageResult;
}): ProcessedInpaintingPageResult {
  if (result.blocksErased <= 0) {
    if (!continueOnNoChanges) throw new Error(tMain("inpainting.noChanges"));
    const incompleteBlockIds = resolveEligiblePatternBlocks(
      page,
      target.blockId,
      resolvePreviouslyErasedBlockIds(page, state, target),
    ).map((block) => block.id);
    result = { page, blocksErased: 0, incompleteBlockIds };
  } else {
    assertRequiredBubblePostprocess(page, result, state, target);
  }
  emitInpaintingPageDone(
    id,
    emit,
    pageIndex,
    pageCount,
    target,
    result.blocksErased,
    { pageName: page.name, blocks: countIncompleteInpaintingTargets(result) },
  );
  const completed = completeTranslationWorkflow(result, state, target);
  return {
    ...completed,
    page: timing.applyInpaintingTiming(completed.page),
  };
}

async function runInpaintingPagePipeline({
  context,
  page,
  runtime,
  signal,
  state,
  target,
  timing,
}: RunInpaintingPagePipelineOptions): Promise<ProcessedInpaintingPageResult> {
  const { maskPreparation, rawResult } = await measurePageProcessingStage(
    timing,
    page.id,
    "inpainting",
    () =>
      prepareAndInpaintPage({ context, page, runtime, signal, state, target }),
  );
  const result: ProcessedInpaintingPageResult = {
    ...rawResult,
    page: maskPreparation.restoreLayout
      ? applyInpaintingLayoutStates(
          rawResult.page,
          maskPreparation.restoreLayout,
        )
      : rawResult.page,
  };
  if (
    result.blocksErased <= 0 ||
    !state.bubbleLayoutPostprocess ||
    !state.bubbleLayoutRunner
  ) {
    return result;
  }
  const config = state.bubbleLayoutPostprocess;
  const runner = state.bubbleLayoutRunner;
  const processed = await measurePageProcessingStage(
    timing,
    page.id,
    "typography",
    () =>
      runBubbleLayoutPostprocess({
        config,
        blockId: target.blockId,
        ...resolveBubblePostprocessBlockSelection(target, result),
        page: result.page,
        runner,
        signal,
      }),
  );
  return {
    ...result,
    ...processed,
    bubbleLayoutPostprocessed: true,
  };
}

async function prepareAndInpaintPage({
  context,
  page,
  runtime,
  signal,
  state,
  target,
}: InpaintingExecutionOptions) {
  const maskPreparation = target.drawnPatternMode
    ? { page }
    : await preparePatternMaskPage({ page, signal, state, target });
  const rawResult = target.drawnPatternMode
    ? await runtime.inpaintDrawnPage(page, {
        signal,
        decodeFallback: context.decodeImage,
        inpaintingEngine: state.inpaintingEngineLease?.engine,
        strokes: target.drawnStrokes,
        featherPx: target.drawnFeatherPx,
      })
    : await runtime.inpaintPatternPage(
        maskPreparation.page,
        buildPatternInpaintingOptions({
          context,
          page,
          signal,
          state,
          target,
          maskPreparation,
        }),
      );
  return { maskPreparation, rawResult };
}

function buildPatternInpaintingOptions({
  context,
  page,
  signal,
  state,
  target,
  maskPreparation,
}: Pick<
  InpaintingExecutionOptions,
  "context" | "page" | "signal" | "state" | "target"
> & {
  maskPreparation: Awaited<ReturnType<typeof preparePatternMaskPage>>;
}) {
  return {
    blockId: target.blockId,
    excludedBlockIds: resolvePreviouslyErasedBlockIds(page, state, target),
    signal,
    decodeFallback: context.decodeImage,
    inpaintingEngine: state.inpaintingEngineLease?.engine,
    ...("bubbleLayoutConstraintBlockIds" in maskPreparation
      ? {
          bubbleLayoutConstraintBlockIds:
            maskPreparation.bubbleLayoutConstraintBlockIds,
        }
      : {}),
    ...("sharedInpaintGroupIdsByBlock" in maskPreparation
      ? {
          sharedInpaintGroupIdsByBlock:
            maskPreparation.sharedInpaintGroupIdsByBlock,
        }
      : {}),
    ...("sourceEraseConstraintsByBlock" in maskPreparation
      ? {
          sourceEraseConstraintsByBlock:
            maskPreparation.sourceEraseConstraintsByBlock,
        }
      : {}),
    ...("typographySegmentation" in maskPreparation
      ? { typographySegmentation: maskPreparation.typographySegmentation }
      : {}),
  };
}

function resolveBubblePostprocessBlockSelection(
  target: InpaintingTarget,
  result: ProcessedInpaintingPageResult,
): { blockIds?: readonly string[] } {
  return target.blockId === undefined && result.erasedBlockIds
    ? { blockIds: result.erasedBlockIds }
    : {};
}

async function preparePatternMaskPage({
  page,
  signal,
  state,
  target,
}: {
  page: MangaPage;
  signal: AbortSignal;
  state: InpaintingJobState;
  target: InpaintingTarget;
}): Promise<{
  bubbleLayoutConstraintBlockIds?: string[];
  page: MangaPage;
  restoreLayout?: InpaintingBlockLayoutState[];
  sharedInpaintGroupIdsByBlock?: Record<string, string[]>;
  sourceEraseConstraintsByBlock?: Record<string, InpaintingWindowMask>;
  typographySegmentation?: KoharuTypographySegmentation;
}> {
  const engineModel = state.inpaintingEngineLease?.engine.model;
  if (!usesRegionInpainting(engineModel) || !state.bubbleLayoutRunner) {
    return { page };
  }
  const previouslyErasedBlockIds = resolvePreviouslyErasedBlockIds(
    page,
    state,
    target,
  );
  const retryBlockIds = previouslyErasedBlockIds?.length
    ? resolveEligiblePatternBlocks(
        page,
        target.blockId,
        previouslyErasedBlockIds,
      ).map((block) => block.id)
    : undefined;
  const prepassPage = shouldUseOriginalPatternImage(page)
    ? { ...page, inpaintedImagePath: undefined }
    : page;
  const prepared = await runBubbleLayoutMaskPrepass({
    model: engineModel,
    blockId: target.blockId,
    ...(retryBlockIds ? { blockIds: retryBlockIds } : {}),
    config: state.bubbleLayoutPostprocess ?? {
      policy: "balanced",
      overwriteManual: false,
    },
    page: prepassPage,
    runner: state.bubbleLayoutRunner,
    signal,
  });
  return { ...prepared };
}

async function processLayoutOnlyInpaintingPage({
  page,
  signal,
  state,
  target,
}: {
  page: MangaPage;
  signal: AbortSignal;
  state: InpaintingJobState;
  target: InpaintingTarget;
}): Promise<ProcessedInpaintingPageResult> {
  const result = await runBubbleLayoutOnlyPage({
    blockId: target.blockId,
    blockIds: target.blockIds,
    config: state.bubbleLayoutPostprocess,
    page,
    runner: state.bubbleLayoutRunner,
    signal,
  });
  return { ...result, bubbleLayoutPostprocessed: true };
}
