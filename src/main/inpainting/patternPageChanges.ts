import { detectedInk } from "./workflowPrintPaper";
import { resolveBlockSourceBboxInPixels } from "./maskGeometry";
import { currentDialogueSource } from "./sharedBalloonTips";
import { isIdeogramModel } from "../../shared/ideogramModels";
import type { MangaPage } from "../../shared/libraryTypes";
import { logInpaintingRuntimeInfo } from "./inpaintingRuntimeLogger";
import {
  measureWindowMaskedRegionChange,
  type MaskedRegionChangeStats,
} from "./fluxChangeStats";
import type { PatternMaskContext } from "./patternPageMask";
import type { PatternPageInpaintingOptions } from "./inpaintingTypes";
import { finishWorkflowSides } from "./workflowDialogueSidePaper";

type ChangeInput = {
  page: MangaPage;
  options: PatternPageInpaintingOptions;
  source: Buffer;
  bitmap: Buffer;
  maskContext: PatternMaskContext;
  assetPath?: string;
  width: number;
  height: number;
};

type PatternPixelChanges = {
  erasedBlockIds: string[];
  incompleteBlockIds: string[];
};

function needsReadingCheck(
  options: PatternPageInpaintingOptions,
  blockId: string,
  stats: MaskedRegionChangeStats,
) {
  if (!stats.changedPixels || !options.workflowPrintBlockIds?.includes(blockId))
    return false;
  return (
    stats.changedRatio <= 0.15 ||
    !!options.sharedInpaintGroupIdsByBlock?.[blockId]?.length
  );
}

// Two words may share a composite. A neighbour's successful patch can
// change hundreds of its pixels without touching the selected lettering.
// Check only the registered text in the original OCR box, leaving all
// model masks, edit permissions and diagnostics bindings intact.
function unchangedReading(
  edit: ChangeInput,
  blockId: string,
  stats: MaskedRegionChangeStats,
) {
  const { page, options, source, bitmap: after } = edit;
  if (!needsReadingCheck(options, blockId, stats)) return;
  const block = page.blocks.find((b) => b.id === blockId);
  if (!block || block.textRole !== "ordinary") return;
  const bounds = resolveBlockSourceBboxInPixels(block, page);
  if (bounds.w * bounds.h > 640000) return;
  const data = detectedInk(
    {
      width: page.width,
      height: page.height,
      typographySegmentation: options.typographySegmentation,
    },
    bounds,
    bounds,
  );
  if (!data) return;
  const reading = measureWindowMaskedRegionChange(source, after, page.width, {
    bounds,
    data,
  });
  if (reading.maskedPixels >= 24 && reading.changedPixels === 0) return reading;
}

function resolvePatternPixelChanges(edit: ChangeInput): PatternPixelChanges {
  const {
    source: before,
    bitmap: after,
    maskContext: mask,
    width,
    page,
    options,
    assetPath,
  } = edit;
  const engine = options.inpaintingEngine;
  const check =
    isIdeogramModel(engine?.model) &&
    currentDialogueSource({ page, options, working: { assetPath } });
  const stats = mask.validationWindowMasks.map((windowMask, index) => {
    const blockId = mask.validationBlockIds[index];
    if (!blockId)
      throw new Error("Pattern validation block binding is incomplete.");
    const change = measureWindowMaskedRegionChange(
      before,
      after,
      width,
      windowMask,
      engine?.model === "flux-klein",
    );
    const reading = check ? unchangedReading(edit, blockId, change) : undefined;
    return { blockId, ...(reading ?? change) };
  });
  const unchangedTargets = stats.filter((item) => item.changedPixels <= 0);
  const incompleteBlockIds = unchangedTargets.map((item) => item.blockId);
  if (unchangedTargets.length > 0) {
    logInpaintingRuntimeInfo(
      "Selected inpainting model left one or more target masks unchanged",
      {
        model: engine?.model,
        blocks: mask.blocksErased,
        targetMasks: stats.length,
        unchangedTargetMasks: unchangedTargets.length,
        unchangedStats: unchangedTargets,
      },
    );
  }
  if (stats.length > incompleteBlockIds.length)
    logInpaintingRuntimeInfo("Selected inpainting model processing completed", {
      model: engine?.model,
      blocks: mask.blocksErased,
      blocksErased: stats.length - incompleteBlockIds.length,
      blocksIncomplete: incompleteBlockIds.length,
      otsuBlocks: mask.otsuBlocks,
    });
  return {
    erasedBlockIds: stats
      .filter((item) => item.changedPixels > 0)
      .map((item) => item.blockId),
    incompleteBlockIds,
  };
}

// Bind any additional mask only after the original targets have independently
// passed their normal checks. A side crop cannot promote a failed block.
export function finishPatternChanges(o: ChangeInput) {
  const { maskContext, options } = o;
  const changes = resolvePatternPixelChanges(o);
  if (
    (!options.workflowDialogueSides?.length &&
      !options.workflowDialogueColumn) ||
    !changes.erasedBlockIds.length
  )
    return changes;
  const resolvedDialogueSides = finishWorkflowSides({
    ...o,
    pageMask: maskContext.pageMask,
    erasedBlockIds: changes.erasedBlockIds,
  });
  return resolvedDialogueSides
    ? { ...changes, resolvedDialogueSides }
    : changes;
}
