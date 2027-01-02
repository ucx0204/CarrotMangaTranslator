import {
  DEFAULT_INPAINTING_MODEL,
  type InpaintingModel,
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import { isIdeogramModel } from "../../shared/ideogramModels";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { WorkflowDialogueColumn } from "../inpainting/inpaintingTypes";
import type { BBox } from "../../shared/textTypes";
import type { PageWorkflowStage } from "../../shared/pageWorkflowStages";
import { PageWorkflowPartialFailure } from "../application/pageWorkflowPartialFailure";
import {
  workflowDialogueProof,
  resolveDialogueSides,
} from "./workflowSideReadings";
import {
  workflowErasureSource,
  workflowRegionKey,
  workflowTargetBlocks,
} from "../../shared/pageWorkflowPolicy";
import {
  acquireInpaintingEngine,
  erasureRuntimeProgress,
} from "../inpainting/inpaintingEnginePool";
import { acquireCodexInpaintingEngine } from "../inpainting/codexInpaintingEngine";
import {
  confirmedPatternTargets,
  inpaintPatternPage,
} from "../inpainting/patternPage";
import { createProductionBubbleLayoutRunner } from "../bubbleLayout/bubbleLayoutFacade";
import { layoutWorkflowCaptionColumns } from "./pageWorkflowCaptionColumns";
import { createWorkflowLayout } from "./pageWorkflowLayout";
import {
  bubbleLayoutJobOptions,
  runBubbleLayoutMaskPrepass,
} from "../jobs/bubbleLayoutJob";
import { runBubbleLayoutPostprocess } from "../inpainting/bubbleLayoutRunner";
import { applyInpaintingLayoutStates } from "../inpainting/inpaintingLayoutState";
import { applyNaturalTextLayout } from "../runtimeSupport/nativeNaturalText";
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
  layout: ReturnType<typeof createWorkflowLayout>,
) {
  const { plan, settings } = context;
  const options = bubbleLayoutJobOptions(
    settings,
    context.paths.dataRoot,
    context.decodeImage,
  );
  options.onAssetProgress = workflowAssetProgress(context);
  if (layout.replay) options.layoutPass = layout.replay;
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
  const { plan } = context;
  const needsRegionMasks =
    plan.erasureEngine !== "codex" &&
    usesRegionInpainting(
      context.settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL,
    );
  const layout = createWorkflowLayout(context, needsRegionMasks);
  const runner = workflowBubbleRunner(context, runtime, layout);
  let preparedPaths: Set<string> | undefined;
  const prepare = async (pages: readonly MangaPage[]) => {
    if (
      preparedPaths &&
      pages.every((page) => preparedPaths?.has(page.imagePath))
    )
      return;
    if (needsRegionMasks) {
      await layout.prepare(runner, pages);
      preparedPaths = new Set(pages.map((page) => page.imagePath));
    }
  };
  return {
    prepareRegions: layout.prepareRegions,
    prepare,
    prepareStage: async (
      stage: PageWorkflowStage,
      chapter: ChapterSnapshot,
      pageIds: string[],
    ) => {
      if (stage === "detect" || stage === "review" || stage === "sfx")
        await layout.dispose();
      if (
        stage === "erase" ||
        (stage === "layout" && context.plan.bubbleLayout)
      )
        await prepare(
          chapter.pages.filter((page) => pageIds.includes(page.id)),
        );
    },
    dispose: async () => {
      try {
        await runner.dispose?.();
      } finally {
        await layout.dispose();
      }
    },
    erase: async (page: MangaPage, column?: WorkflowDialogueColumn) => {
      if (!preparedPaths) await prepare([page]);
      return eraseWorkflowPage(context, page, runner, runtime, column);
    },
    layout: (page: MangaPage, outlines?: ReadonlyMap<string, BBox>) =>
      layoutWorkflowPage(context, page, runner, outlines),
  };
}

function erasureProof(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  blockIds: string[],
  model: InpaintingModel | "codex",
  column?: WorkflowDialogueColumn,
) {
  if (!usesRegionInpainting(model)) return {};
  const proof = workflowDialogueProof(context, page, blockIds);
  // Flux can use the original-page proof for measured ink. Separate side
  // readings require the contextual masks of the typography editors.
  if (model === "flux-klein") delete proof.workflowDialogueSides;
  if (proof.workflowDialogueRunId && column && usesTypographyInpainting(model))
    return { ...proof, workflowDialogueColumn: column };
  return proof;
}

async function eraseWorkflowPage(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  runner: ReturnType<typeof workflowBubbleRunner>,
  runtime: typeof productionRuntime,
  column?: WorkflowDialogueColumn,
): Promise<MangaPage> {
  const targets = workflowTargetBlocks(page, "erase", context.plan);
  if (!targets.length) return page;
  const source = workflowErasureSource(page, context.plan);
  const lease = await acquireWorkflowErasure(context, runtime);
  try {
    const blockIds = targets.map((block) => block.id);
    const { model } = lease.engine;
    const proof = erasureProof(context, page, blockIds, model, column);
    const prepass = usesRegionInpainting(model)
      ? await runBubbleLayoutMaskPrepass({
          model,
          page: source,
          blockIds,
          config: { policy: "balanced", overwriteManual: false },
          runner,
          signal: context.signal,
        })
      : undefined;
    const {
      page: maskPage = source,
      restoreLayout,
      ...maskOptions
    } = prepass ?? {};
    const result = await inpaintPatternPage(maskPage, {
      ...maskOptions,
      ...proof,
      workflowPrintBlockIds: targets
        .filter(
          (b) => b.workflowOrigin?.geometryKey === workflowRegionKey(page, b),
        )
        .map((b) => b.id),
      blockIds,
      signal: context.signal,
      inpaintingEngine: lease.engine,
      decodeFallback: context.decodeImage,
      preserveExistingInpainting: true,
      ...(source !== page &&
        isIdeogramModel(model) && { workflowPrintRebuild: true }),
      requireCompleteOutput: source !== page,
    });
    const { erased, missing } = confirmedPatternTargets(blockIds, result);
    if (source !== page && missing.length)
      throw replacementFailure(page, result.blocksIncomplete || missing.length);
    const output = restoreLayout
      ? applyInpaintingLayoutStates(result.page, restoreLayout)
      : result.page;
    const committed = {
      ...resolveDialogueSides(
        output,
        proof.workflowDialogueSides,
        result.resolvedDialogueSides,
        erased,
      ),
      erasedWorkflowRegions: {
        ...page.erasedWorkflowRegions,
        ...Object.fromEntries(
          targets
            .filter((block) => erased.has(block.id))
            .map((block) => [block.id, workflowRegionKey(page, block)]),
        ),
      },
    };
    if (missing.length)
      throw new PageWorkflowPartialFailure(
        `${missing.length}개 영역에서 원문을 지우지 못했습니다.`,
        committed,
        missing.length,
      );
    return committed;
  } finally {
    await lease.release();
  }
}

function replacementFailure(page: MangaPage, count: number) {
  return new PageWorkflowPartialFailure(
    `${count}개 영역을 지우지 못해 기존 배경을 유지했습니다.`,
    page,
    count,
  );
}

async function layoutWorkflowPage(
  context: PageWorkflowRuntimeContext,
  page: MangaPage,
  runner: ReturnType<typeof workflowBubbleRunner>,
  outlines?: ReadonlyMap<string, BBox>,
): Promise<MangaPage> {
  let output = page;
  if (context.plan.bubbleLayout) {
    const blockIds = workflowTargetBlocks(page, "layout", context.plan).map(
      (block) => block.id,
    );
    if (blockIds.length) {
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
      output = await layoutWorkflowCaptionColumns(
        context,
        page,
        output,
        blockIds,
        outlines,
      );
    }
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
