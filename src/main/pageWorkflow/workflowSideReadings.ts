import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import { hashStableValue } from "../../shared/blockFingerprint";
import {
  DEFAULT_INPAINTING_MODEL,
  type InpaintingModel,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { MAX_BLOCKS_PER_PAGE } from "../../shared/pageLimits";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import { isJapaneseLanguageCode } from "../../shared/translationLanguages";
import type { TranslationOptions } from "../appSettings";
import { workflowReceipt } from "../application/pageWorkflowReceipts";
import type { WorkflowDialogueSide } from "../inpainting/inpaintingTypes";
import { initialDialogueRun } from "../inpainting/qwenAutomaticDialogue";
import type { HayaiRegionManifest } from "../textDetection/hayaiRegionManifest";
import {
  dialogueSides,
  japaneseDialoguePrefix,
  type DialogueSide,
} from "./japaneseDialogueSide";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";

type Block = MangaPage["blocks"][number];
type Probe = DialogueSide & { first: number };
type Hint = { id: number; ocrText: string; recognitionSegments?: unknown[] };
type Context = Pick<
  PageWorkflowRuntimeContext,
  "plan" | "settings" | "initialErasurePages" | "runId"
>;

function automatic(
  plan: PageWorkflowPlan,
  options: TranslationOptions,
  model: InpaintingModel = DEFAULT_INPAINTING_MODEL,
) {
  return (
    plan.erasureEngine === "local" &&
    usesTypographyInpainting(model) &&
    !plan.overwrite.length &&
    ["detect", "ocr", "translate", "typography", "erase"].every(
      (id, i) => plan.stages[i] === id,
    ) &&
    options.ocrPipeline === "hayai" &&
    !options.regionCropMode &&
    !options.soundEffectTranslationMode &&
    options.ocrInputKind !== "known-block-crop" &&
    (options.sourceLanguage === "auto" ||
      isJapaneseLanguageCode(options.sourceLanguage))
  );
}

function plainGeometry(block: Block) {
  return (
    !block.bubbleLayout &&
    !block.renderBbox &&
    !block.generatedLettering &&
    !block.rotationDeg &&
    !block.warpTransform &&
    !block.perspectiveTransform &&
    !block.curveLayout &&
    block.fontSizeIntent !== "manual"
  );
}

function original(page: MangaPage, block: Block) {
  return (
    block.textRole === "ordinary" &&
    !block.sourceText &&
    !block.translatedText &&
    !block.inpaintExcluded &&
    plainGeometry(block) &&
    block.workflowOrigin?.geometryKey === workflowRegionKey(page, block) &&
    !block.workflowOrigin.recognitionBboxes?.length &&
    !block.workflowOrigin.recognitionSegments?.length
  );
}

function unedited(page: MangaPage) {
  return (
    page.analysisStatus === "idle" &&
    !!page.soundEffectReview &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.erasedWorkflowRegions &&
    !page.maskProvenance &&
    !page.translationCheckpoint &&
    !page.translationCompletion &&
    page.blocks.every((b) => original(page, b))
  );
}

function identity(page: MangaPage, pair: DialogueSide, run: string) {
  return [
    run,
    page.id,
    pair.block.id,
    workflowRegionKey(page, pair.block),
    pair.region,
  ];
}

function pendingKey(page: MangaPage, pair: DialogueSide, run: string) {
  const { workflowOrigin, ...block } = pair.block;
  return hashStableValue([
    identity(page, pair, run),
    block,
    { ...workflowOrigin, sideReading: undefined },
  ]);
}

function recognizedKey(
  page: MangaPage,
  pair: DialogueSide,
  run: string,
  prefix: string,
  source: string,
) {
  return hashStableValue([identity(page, pair, run), prefix, source]);
}

function initialPage(context: Context, page: MangaPage) {
  const initial = context.initialErasurePages;
  return initial?.has(page.id) && initial.get(page.id) === page.imagePath;
}

// Only a newly started workflow can nominate a side. This durable association
// lets an interrupted detection resume without reclassifying an older page.
export function markDialogueSides(
  context: Context,
  page: MangaPage,
  options: TranslationOptions,
  rims: RimReading[] = [],
): MangaPage {
  const { runId, plan, settings } = context;
  if (
    !initialPage(context, page) ||
    !automatic(plan, options, settings.inpainting?.model) ||
    !unedited(page)
  )
    return page;
  const columns = dialogueSides(page, rims);
  if (
    !columns.length ||
    columns.length > 2 ||
    page.blocks.length + 2 * columns.length > MAX_BLOCKS_PER_PAGE
  )
    return page;
  return {
    ...page,
    blocks: page.blocks.map((block) => {
      const pair = columns.find((c) => c.block === block);
      if (!pair || !block.workflowOrigin) return block;
      const sideReading = {
        regionId: pair.region.id,
        ...(pair.region.rim && { rim: pair.region.rim }),
        key: pendingKey(page, pair, runId),
      };
      return {
        ...block,
        workflowOrigin: { ...block.workflowOrigin, sideReading },
      };
    }),
  };
}

function samePlan(page: MangaPage, plan: PageWorkflowPlan, runId: string) {
  const receipt = page.pageWorkflow;
  return (
    receipt?.runId === runId &&
    receipt.planKey === hashStableValue(plan) &&
    receipt.stages?.join() === plan.stages.join() &&
    Object.keys(receipt.steps).every((k) => k === "detect" || k === "ocr") &&
    (!receipt.steps.ocr || receipt.steps.ocr.status === "failed")
  );
}

function sameDetection(page: MangaPage, plan: PageWorkflowPlan, runId: string) {
  const step = page.pageWorkflow?.steps.detect;
  return (
    samePlan(page, plan, runId) &&
    step?.status === "completed" &&
    step.inputKey === workflowStageKey({ ...page, blocks: [] }, "detect") &&
    step.outputKey === workflowStageKey(page, "detect") &&
    step.resumeKey === step.outputKey &&
    unedited(page)
  );
}

function sameCandidate(page: MangaPage, pair: DialogueSide, run: string) {
  const saved = pair.block.workflowOrigin?.sideReading;
  return (
    saved?.regionId === pair.region.id &&
    !saved.prefix &&
    saved.key === pendingKey(page, pair, run)
  );
}

function hasPendingSide(page: MangaPage) {
  return page.blocks.some((b) => {
    const side = b.workflowOrigin?.sideReading;
    return side && !side.prefix;
  });
}

export function currentDialogueRead(
  page: MangaPage,
  plan: PageWorkflowPlan,
  options: TranslationOptions,
  run: string | undefined,
  model?: InpaintingModel,
) {
  return (
    !!run && automatic(plan, options, model) && sameDetection(page, plan, run)
  );
}

export function appendSideCrops(
  page: MangaPage,
  plan: PageWorkflowPlan,
  options: TranslationOptions,
  run: string | undefined,
  manifest: HayaiRegionManifest,
  model?: InpaintingModel,
) {
  const requests: Probe[] = [];
  if (
    !run ||
    !hasPendingSide(page) ||
    !currentDialogueRead(page, plan, options, run, model)
  )
    return requests;
  const regions = manifest.dialogueRegions;
  for (const pair of dialogueSides(page)) {
    if (
      requests.length >= 2 ||
      regions.length + 2 > MAX_BLOCKS_PER_PAGE ||
      !sameCandidate(page, pair, run)
    )
      continue;
    requests.push({ ...pair, first: regions.length + 1 });
    for (const { x, y, w, h } of [pair.side, pair.padded]) {
      const id = regions.length + 1;
      regions.push({
        id,
        regionId: "reading-" + id,
        kind: "dialogue",
        bbox: [x, y, x + w, y + h],
        detectorConfidence: pair.region.detectorConfidence,
        sourceDetectionIds: pair.region.sourceDetectionIds ?? [],
      });
    }
  }
  return requests;
}

function twoCrops(
  first: Hint | undefined,
  second: Hint | undefined,
  block: Block,
  probe: Probe,
) {
  if (
    !first ||
    !second ||
    first.recognitionSegments?.length ||
    second.recognitionSegments?.length ||
    block.sourceDirection !== "vertical" ||
    block.workflowOrigin?.recognitionSegments?.length
  )
    return;
  return japaneseDialoguePrefix(
    first.ocrText,
    second.ocrText,
    block.sourceText,
    !!probe.region.rim,
    probe.acrossCorner,
  );
}

export function mergeSideReadings(
  page: MangaPage,
  probes: Probe[],
  hints: Hint[],
  run: string | undefined,
): MangaPage {
  if (!run || !probes.length) return page;
  const byId = new Map(hints.map((h) => [h.id, h]));
  const unique = byId.size === hints.length;
  return {
    ...page,
    blocks: page.blocks.map((block) => {
      const probe = probes.find((v) => v.block.id === block.id);
      if (!probe || !block.workflowOrigin) return block;
      const first = byId.get(probe.first),
        second = byId.get(probe.first + 1);
      const prefix = unique ? twoCrops(first, second, block, probe) : undefined;
      const sourceText = (prefix ?? "") + block.sourceText;
      const sideReading = prefix
        ? {
            regionId: probe.region.id,
            ...(probe.region.rim && { rim: probe.region.rim }),
            prefix,
            key: recognizedKey(page, probe, run, prefix, sourceText),
          }
        : undefined;
      return {
        ...block,
        sourceText,
        workflowOrigin: { ...block.workflowOrigin, sideReading },
      };
    }),
  };
}

function sameReading(page: MangaPage, pair: DialogueSide, run: string) {
  const { block, region } = pair;
  const saved = block.workflowOrigin?.sideReading;
  return (
    saved?.prefix &&
    saved.regionId === region.id &&
    block.sourceText.startsWith(saved.prefix) &&
    block.translatedText.trim() &&
    block.sourceDirection === "vertical" &&
    plainGeometry(block) &&
    saved.key === recognizedKey(page, pair, run, saved.prefix, block.sourceText)
  );
}

/** A resumed receipt can bind an already confirmed reading to its own pixel
 * check. Only a new, full workflow gets the original first-pass mask marker. */
export function workflowDialogueProof(
  context: Context,
  page: MangaPage,
  ids: string[],
) {
  const fresh = initialPage(context, page);
  const side = page.blocks.some((b) => b.workflowOrigin?.sideReading?.prefix);
  if (
    (!fresh && !side) ||
    context.plan.overwrite.length ||
    context.plan.erasureEngine !== "local"
  )
    return {};
  const run = initialDialogueRun(page, workflowReceipt(context, page), ids);
  if (!run) return {};
  const confirmed: WorkflowDialogueSide[] = [];
  if (side) {
    for (const pair of dialogueSides(page)) {
      if (sameReading(page, pair, context.runId))
        confirmed.push({ regionId: pair.region.id, blockId: pair.block.id });
    }
  }
  return {
    ...(fresh && { workflowDialogueRunId: run }),
    ...(confirmed.length && { workflowDialogueSides: confirmed }),
  };
}

export function resolveDialogueSides(
  page: MangaPage,
  accepted: WorkflowDialogueSide[] | undefined,
  completed: WorkflowDialogueSide[] | undefined,
  erased: Set<string>,
) {
  const review = page.soundEffectReview;
  if (!review || !accepted?.length || !completed?.length) return page;
  const resolvedAt = new Date().toISOString();
  const resolvedRegions = accepted
    .filter(
      ({ blockId, regionId }) =>
        erased.has(blockId) &&
        review.regions.some((region) => region.id === regionId) &&
        completed.some((c) => c.regionId === regionId && c.blockId === blockId),
    )
    .map((pair) => ({ ...pair, resolvedAt }));
  if (!resolvedRegions.length) return page;
  return {
    ...page,
    soundEffectReview: {
      ...review,
      resolvedRegions: [...review.resolvedRegions, ...resolvedRegions],
    },
  };
}
