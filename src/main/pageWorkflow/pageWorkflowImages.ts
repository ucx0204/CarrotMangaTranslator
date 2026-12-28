import {
  DEFAULT_INPAINTING_MODEL,
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { PageWorkflowStage } from "../../shared/pageWorkflowStages";
import { PageWorkflowPartialFailure } from "../application/pageWorkflowPartialFailure";
import { workflowReceipt } from "../application/pageWorkflowReceipts";
import { initialDialogueRun } from "../inpainting/qwenAutomaticDialogue";
import {
  workflowRegionKey,
  workflowTargetBlocks,
} from "../../shared/pageWorkflowPolicy";
import {
  acquireInpaintingEngine,
  erasureRuntimeProgress,
} from "../inpainting/inpaintingEnginePool";
import { acquireCodexInpaintingEngine } from "../inpainting/codexInpaintingEngine";
import { inpaintPatternPage } from "../inpainting/patternPage";
import { createProductionBubbleLayoutRunner } from "../bubbleLayout/bubbleLayoutFacade";
import {
  bubbleLayoutJobOptions,
  runBubbleLayoutMaskPrepass,
} from "../jobs/bubbleLayoutJob";
import { emitInpaintingMaskPreparation } from "../jobs/inpaintingJobProgress";
import { runBubbleLayoutPostprocess } from "../inpainting/bubbleLayoutRunner";
import { applyInpaintingLayoutStates } from "../inpainting/inpaintingLayoutState";
import { applyNaturalTextLayout } from "../../shared/naturalTextLayout";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";

const productionRuntime = {
  acquireInpaintingEngine,
  acquireCodexInpaintingEngine,
  createProductionBubbleLayoutRunner,
};

function workflowAssetProgress(context: PageWorkflowRuntimeContext) {
  return erasureRuntimeProgress(
    context.settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL,
    context.signal,
    (detail, transfer) =>
      context.emit({
        id: context.runId,
        kind: "gemma-analysis",
        status: "running",
        phase: "model_requesting",
        // The workflow supplies the current stage, page and aggregate counts.
        progressText: "",
        detail,
        ...transfer,
      }),
  );
}

function workflowBubbleRunner(
  context: PageWorkflowRuntimeContext,
  runtime: typeof productionRuntime,
) {
  const { plan, settings } = context;
  const options = bubbleLayoutJobOptions(
    settings,
    context.paths.dataRoot,
    context.decodeImage,
  );
  options.onAssetProgress = workflowAssetProgress(context);
  // Prepare weak text crops with the same detector as standalone erasure,
  // before releasing its session and loading the inpainting model.
  if (
    plan.erasureEngine === "local" &&
    plan.stages.includes("erase") &&
    usesTypographyInpainting(
      settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL,
    )
  )
    options.prepareQwenContext = true;
  return runtime.createProductionBubbleLayoutRunner(options);
}

export function createWorkflowImages(
  context: PageWorkflowRuntimeContext,
  runtime = productionRuntime,
) {
  const runner = workflowBubbleRunner(context, runtime);
  let preparedPaths: Set<string> | undefined;
  const prepare = async (pages: readonly MangaPage[]) => {
    if (
      preparedPaths &&
      pages.every((page) => preparedPaths?.has(page.imagePath))
    )
      return;
    if (
      context.plan.erasureEngine !== "codex" &&
      usesRegionInpainting(
        context.settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL,
      )
    ) {
      await runner.preparePages?.(pages, context.signal, (page, index) =>
        emitInpaintingMaskPreparation(
          context.runId,
          context.emit,
          page,
          index,
          pages.length,
          "gemma-analysis",
        ),
      );
      preparedPaths = new Set(pages.map((page) => page.imagePath));
    }
  };
  return {
    prepare,
    prepareStage: async (
      stage: PageWorkflowStage,
      chapter: ChapterSnapshot,
      pageIds: string[],
    ) => {
      if (
        stage === "erase" ||
        (stage === "layout" && context.plan.bubbleLayout)
      )
        await prepare(
          chapter.pages.filter((page) => pageIds.includes(page.id)),
        );
    },
    dispose: async () => {
      await runner.dispose?.();
    },
    erase: async (page: MangaPage) => {
      if (!preparedPaths) await prepare([page]);
      return eraseWorkflowPage(context, page, runner, runtime);
    },
    layout: (page: MangaPage) => layoutWorkflowPage(context, page, runner),
  };
}

function firstDialogueRun(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  blockIds: string[],
) {
  if (
    context.initialErasurePages?.has(page.id) &&
    context.initialErasurePages.get(page.id) === page.imagePath &&
    context.plan.erasureEngine === "local" &&
    !context.plan.overwrite.length
  )
    return initialDialogueRun(page, workflowReceipt(context, page), blockIds);
}

async function eraseWorkflowPage(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  runner: ReturnType<typeof workflowBubbleRunner>,
  runtime: typeof productionRuntime,
): Promise<MangaPage> {
  const targets = workflowTargetBlocks(page, "erase", context.plan);
  if (!targets.length) return page;
  const lease = await acquireWorkflowErasure(context, runtime);
  try {
    const blockIds = targets.map((block) => block.id);
    const workflowDialogueRunId = usesTypographyInpainting(lease.engine.model)
      ? firstDialogueRun(context, page, blockIds)
      : undefined;
    const prepass = usesRegionInpainting(lease.engine.model)
      ? await runBubbleLayoutMaskPrepass({
          model: lease.engine.model,
          page,
          blockIds,
          config: { policy: "balanced", overwriteManual: false },
          runner,
          signal: context.signal,
        })
      : undefined;
    const {
      page: maskPage = page,
      restoreLayout,
      ...maskOptions
    } = prepass ?? {};
    const result = await inpaintPatternPage(maskPage, {
      ...maskOptions,
      ...(workflowDialogueRunId && { workflowDialogueRunId }),
      blockIds,
      signal: context.signal,
      inpaintingEngine: lease.engine,
      decodeFallback: context.decodeImage,
      preserveExistingInpainting: true,
    });
    const erased = new Set(result.erasedBlockIds);
    const output = restoreLayout
      ? applyInpaintingLayoutStates(result.page, restoreLayout)
      : result.page;
    const committed = {
      ...output,
      erasedWorkflowRegions: {
        ...page.erasedWorkflowRegions,
        ...Object.fromEntries(
          targets
            .filter((block) => erased.has(block.id))
            .map((block) => [block.id, workflowRegionKey(page, block)]),
        ),
      },
    };
    if (result.incompleteBlockIds?.length)
      throw new PageWorkflowPartialFailure(
        `${result.incompleteBlockIds.length}개 영역에서 원문을 지우지 못했습니다.`,
        committed,
      );
    return committed;
  } finally {
    await lease.release();
  }
}

async function layoutWorkflowPage(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  runner: ReturnType<typeof workflowBubbleRunner>,
): Promise<MangaPage> {
  let output = page;
  if (context.plan.bubbleLayout) {
    const blockIds = workflowTargetBlocks(page, "layout", context.plan).map(
      (block) => block.id,
    );
    if (blockIds.length)
      output = (
        await runBubbleLayoutPostprocess({
          page,
          blockIds,
          runner,
          signal: context.signal,
          config: {
            policy: "balanced",
            overwriteManual: context.plan.overwrite.includes("layout"),
            naturalTextLayout: context.plan.naturalLayout
              ? { locale: context.settings.translation?.targetLanguage }
              : undefined,
          },
        })
      ).page;
  } else if (context.plan.naturalLayout) {
    const targets = new Set(
      workflowTargetBlocks(page, "layout", context.plan).map(
        (block) => block.id,
      ),
    );
    output = {
      ...page,
      blocks: page.blocks.map((block) =>
        targets.has(block.id) && block.translatedText.trim()
          ? {
              ...block,
              translatedText: applyNaturalTextLayout(block, {
                enabled: true,
                pageSize: { width: page.width, height: page.height },
                locale: context.settings.translation?.targetLanguage,
              }).translatedText,
            }
          : block,
      ),
    };
  }
  return output;
}

async function acquireWorkflowErasure(
  context: PageWorkflowRuntimeContext,
  runtime: typeof productionRuntime,
) {
  const settings = context.settings;
  const model = settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL;
  return context.plan.erasureEngine === "codex"
    ? await runtime.acquireCodexInpaintingEngine(
        context.paths,
        settings,
        context.signal,
      )
    : await runtime.acquireInpaintingEngine({
        appPaths: context.paths,
        signal: context.signal,
        model,
        onProgress: workflowAssetProgress(context),
        fluxBackend: settings.inpainting?.fluxBackend,
        fluxMode: settings.inpainting?.fluxMode,
        ideogramQ4LowMemory: settings.inpainting?.ideogramQ4LowMemory,
        koharuBackend: settings.inpainting?.koharuBackend,
        computeGpuIndex: settings.hardware?.computeGpuIndex,
        allowUnsafeLowMemoryFlux:
          settings.inpainting?.allowUnsafeLowMemoryFlux ?? false,
      });
}
