import type { MangaPage } from "../../shared/libraryTypes";
import type { InpaintingEngine } from "./inpaintingEngine";
import { logInpaintingRuntimeInfo } from "./inpaintingRuntimeLogger";
import { measureWindowMaskedRegionChange } from "./fluxChangeStats";
import type { PatternMaskContext } from "./patternPageMask";
import type { PatternPageInpaintingOptions } from "./inpaintingTypes";
import { finishWorkflowSides } from "./workflowDialogueSidePaper";

type PatternPixelChanges = {
  erasedBlockIds: string[];
  incompleteBlockIds: string[];
};

function resolvePatternPixelChanges(
  before: Buffer,
  after: Buffer,
  mask: PatternMaskContext,
  engine: InpaintingEngine | undefined,
  width: number,
): PatternPixelChanges {
  const stats = mask.validationWindowMasks.map((windowMask, index) => {
    const blockId = mask.validationBlockIds[index];
    if (!blockId)
      throw new Error("Pattern validation block binding is incomplete.");
    return {
      blockId,
      ...measureWindowMaskedRegionChange(
        before,
        after,
        width,
        windowMask,
        engine?.model === "flux-klein",
      ),
    };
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
export function finishPatternChanges(o: {
  page: MangaPage;
  options: PatternPageInpaintingOptions;
  source: Buffer;
  bitmap: Buffer;
  maskContext: PatternMaskContext;
  width: number;
  height: number;
}) {
  const { source, bitmap, maskContext, options, width } = o;
  const changes = resolvePatternPixelChanges(
    source,
    bitmap,
    maskContext,
    options.inpaintingEngine,
    width,
  );
  if (!options.workflowDialogueSides?.length || !changes.erasedBlockIds.length)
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
