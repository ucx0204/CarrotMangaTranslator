import { wasCleared, redetectedPage } from "./whiteDialoguePaper";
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
import type {
  PatternWorkingBitmap,
  PatternPageInpaintingOptions,
  PatternPageInpaintingResult,
} from "./inpaintingTypes";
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

type Edit = (
  ids: string[],
  options: PatternPageInpaintingOptions,
) => Promise<PatternPageInpaintingResult>;

function preservedBackground(
  page: MangaPage,
  o: PatternPageInpaintingOptions,
  w: PatternWorkingBitmap,
) {
  return (
    o.preserveExistingInpainting &&
    !o.requireCompleteOutput &&
    !o.protectedMask &&
    o.sourceEvidenceMode !== "required" &&
    page.maskProvenance === "actual-mask" &&
    page.inpaintMaskPath &&
    page.inpaintedImagePath === w.assetPath &&
    w.assetPath !== page.imagePath &&
    page.width === w.width &&
    page.height === w.height &&
    w.bitmap.length === 4 * w.width * w.height
  );
}

function retained(
  page: MangaPage,
  ids: Set<string>,
  working: PatternWorkingBitmap,
) {
  const live = new Set(page.blocks.map((b) => b.id));
  const prior = new Set(
    Object.entries(page.erasedWorkflowRegions ?? {})
      .filter(([id]) => !live.has(id))
      .map(([, key]) => key),
  );
  const cleared = new Set<string>();
  if (!prior.size) return cleared;
  for (const b of page.blocks) {
    if (!ids.has(b.id)) continue;
    if (
      wasCleared(
        page,
        b,
        prior,
        working,
        resolveBlockSourceBboxInPixels(b, page),
      )
    )
      cleared.add(b.id);
  }
  return cleared;
}

// Re-detecting a translated page assigns new IDs. Reuse only exact,
// already white regions on the loaded working copy. Changing a crop,
// replacing the background or retrying an existing ID still runs the model.
export async function editPendingReadings(
  page: MangaPage,
  ids: string[],
  o: PatternPageInpaintingOptions,
  working: PatternWorkingBitmap,
  edit: Edit,
) {
  if (
    !o.workflowPrintBlockIds?.length ||
    !o.blockIds ||
    o.blockId ||
    !page.erasedWorkflowRegions ||
    !preservedBackground(page, o, working) ||
    !redetectedPage(page)
  )
    return edit(ids, o);
  const verified = new Set(o.workflowPrintBlockIds);
  const done = retained(
    page,
    new Set(ids.filter((id) => verified.has(id))),
    working,
  );
  if (!done.size) return edit(ids, o);
  o.signal?.throwIfAborted();
  const pending = ids.filter((id) => !done.has(id));
  if (!pending.length)
    return { page, blocksErased: done.size, erasedBlockIds: [...done] };
  const result = await edit(pending, {
    ...o,
    blockIds: pending,
    workflowPrintBlockIds: pending.filter((id) => verified.has(id)),
  });
  return {
    ...result,
    blocksErased: result.blocksErased + done.size,
    erasedBlockIds: [...done, ...(result.erasedBlockIds ?? [])],
  };
}
