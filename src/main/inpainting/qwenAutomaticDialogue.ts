import type { MangaPage } from "../../shared/libraryTypes";
import { isUsableBubbleLayout } from "../../shared/bubbleLayout";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { TranslationBlock } from "../../shared/textTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type {
  InpaintingWindowMask,
  WorkflowPrintProof,
} from "./inpaintingEngine";
import type { bboxToPixelRect, PixelRect } from "./maskGeometry";
import type { protectUnselectedFluxPlan } from "./patternBlockEligibility";

export type DialogueSource = {
  page: MangaPage;
  signal?: AbortSignal;
  bitmap: Buffer;
  width: number;
  height: number;
  typographySegmentation?: KoharuTypographySegmentation;
  sourceEraseConstraintsByBlock?: Readonly<
    Record<string, InpaintingWindowMask>
  >;
};

export type DialogueSelection = Parameters<
  typeof protectUnselectedFluxPlan
>[1] &
  WorkflowPrintProof & {
    mode?: string;
    measureIdeogramOutline?: boolean;
    measureQwenBrush?: boolean;
    hasProtectedMask?: boolean;
    selectedDialogue?: ReadonlySet<string>;
    bubbleLayoutConstraintBlockIds?: readonly string[];
    sharedInpaintGroupIdsByBlock?: Readonly<Record<string, readonly string[]>>;
  };

export type PaperSelection = DialogueSelection &
  DialogueSource & {
    /** Per-page evidence from measuring the ink before selecting a model window. */
    printedOnArt?: Set<string>;
  };
export type InkSample = InpaintingWindowMask & {
  ink: Uint8Array;
  pixels: Uint8Array;
  residual: Uint8Array;
};
export type Reading = {
  bitmap: Buffer;
  width: number;
  word: PixelRect;
  sample: InkSample;
};

export function canMeasurePaper(
  options: PaperSelection,
  block: PaperSelection["page"]["blocks"][number],
) {
  return (
    (options.mode === "glyph" ||
      (options.mode === "flux-region" && options.typographySegmentation)) &&
    (!options.bubbleLayoutConstraintBlockIds?.includes(block.id) ||
      options.sourceEraseConstraintsByBlock?.[block.id]) &&
    block.textRole === "ordinary" &&
    block.bubbleLayout?.origin !== "manual" &&
    Boolean(block.sourceText?.trim())
  );
}

export function automaticQwenDialogue(
  o: DialogueSelection,
  b: TranslationBlock,
) {
  return (
    o.measureQwenBrush === true &&
    o.measureIdeogramOutline === false &&
    automaticDialogue(o, b)
  );
}

export function automaticIdeogramDialogue(
  o: DialogueSelection,
  b: TranslationBlock,
) {
  return (
    o.measureQwenBrush === false &&
    o.measureIdeogramOutline === true &&
    automaticDialogue(o, b)
  );
}

/** The workflow also passes ids. Never infer an automatic pass from their count. */
export function automaticDialogueSelection(
  page: MangaPage,
  edit: Pick<DialogueSelection, "blockIds" | "workflowDialogueRunId">,
) {
  return (
    edit.blockIds === undefined ||
    isInitialDialogueRun(page, edit.workflowDialogueRunId)
  );
}

/** The planner builds selectedDialogue from eligible ordinary readings. */
function automaticDialogue(o: DialogueSelection, b: TranslationBlock) {
  return automaticDialogueSelection(o.page, o) && completeDialogue(o, b);
}

function completeDialogue(o: DialogueSelection, b: TranslationBlock) {
  return (
    o.conditionOnTypography &&
    o.mode === "flux-region" &&
    o.blockId === undefined &&
    !o.excludedBlockIds?.length &&
    o.selectedDialogue?.size === o.page.blocks.length &&
    o.selectedDialogue.has(b.id)
  );
}

// Never promote an overwrite to an initial translation. Only the OCR print
// checks can be repeated, and only on a complete, registered source page.
export function verifiedIdeogramPrint(o: PaperSelection, b: TranslationBlock) {
  if (o.hasProtectedMask) return false;
  if (o.workflowDialogueRunId) return automaticIdeogramDialogue(o, b);
  return (
    o.workflowPrintRebuild &&
    !o.page.erasedWorkflowRegions &&
    o.measureIdeogramOutline === true &&
    o.measureQwenBrush === false &&
    o.blockIds !== undefined &&
    o.workflowPrintBlockIds?.includes(b.id) &&
    completeDialogue(o, b) &&
    wholeUneditedPage(o)
  );
}

function untouchedReview(review: MangaPage["soundEffectReview"]) {
  return (
    !review?.manualRegions?.length &&
    !review?.regionOverrides?.length &&
    !review?.resolvedRegions?.length &&
    !review?.dismissedRegionIds?.length
  );
}

function originalReading(page: MangaPage, b: TranslationBlock) {
  return (
    b.textRole === "ordinary" &&
    !b.generatedLettering &&
    !b.rotationDeg &&
    b.fontSizeIntent !== "manual" &&
    b.workflowOrigin?.geometryKey === workflowRegionKey(page, b) &&
    !b.workflowOrigin.recognitionBboxes?.length &&
    !b.workflowOrigin.recognitionSegments?.length
  );
}

function matchesWorkflow(page: MangaPage) {
  const steps = page.pageWorkflow?.steps;
  return (
    steps?.detect?.status === "completed" &&
    steps.ocr?.status === "completed" &&
    !steps.erase &&
    steps.detect.outputKey === workflowStageKey(page, "detect") &&
    steps.ocr.outputKey === workflowStageKey(page, "ocr")
  );
}

/** Only check workflow hashes once a local paper candidate exists. */
export function originalQwenPage(page: MangaPage) {
  return (
    page.analysisStatus === "completed" &&
    !page.erasedWorkflowRegions &&
    untouchedReview(page.soundEffectReview) &&
    matchesWorkflow(page) &&
    page.blocks.every((b) => originalReading(page, b))
  );
}

type Project = typeof bboxToPixelRect;

// The mask prepass replaces generated render geometry. Only strip a layout
// from the receipt comparison if it matches a real prepass constraint.
function prepassLayout(
  o: PaperSelection,
  b: TranslationBlock,
  ids: ReadonlySet<string>,
  project: Project,
) {
  const { renderBbox, renderBboxSpace, bubbleLayout } = b;
  if (!bubbleLayout) return !renderBbox && !renderBboxSpace && !ids.has(b.id);
  if (
    !renderBbox ||
    renderBboxSpace !== "normalized_1000" ||
    bubbleLayout.origin !== "detected" ||
    !isUsableBubbleLayout(bubbleLayout)
  )
    return false;
  const r = o.sourceEraseConstraintsByBlock?.[b.id]?.bounds;
  if (!r || !ids.has(b.id)) return false;
  return samePrepassBounds(project(renderBbox, o.page, "center"), r);
}

function samePrepassBounds(a: PixelRect, b: PixelRect) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

type Receipt = NonNullable<MangaPage["pageWorkflow"]>;
type Steps = Receipt["steps"];
function retainedSource(
  page: MangaPage,
  scan: NonNullable<Steps["detect"]>,
  ocr: NonNullable<Steps["ocr"]>,
) {
  const geometry = workflowStageKey(page, "detect");
  const source = workflowStageKey(page, "ocr");
  if (scan.outputKey === geometry && ocr.outputKey === source)
    return (
      (scan.resumeKey ?? geometry) === geometry &&
      (ocr.resumeKey ?? source) === source
    );
  // Dropping empty translations changes both earlier stage results together.
  return (
    scan.outputKey !== geometry &&
    ocr.outputKey !== source &&
    scan.resumeKey === geometry &&
    ocr.resumeKey === source
  );
}

function firstScan(page: MangaPage, { detect, ocr }: Steps) {
  return (
    detect &&
    ocr &&
    detect.outputKey &&
    ocr.outputKey &&
    detect.inputKey !== detect.outputKey &&
    ocr.inputKey !== ocr.outputKey &&
    detect.inputKey === workflowStageKey({ ...page, blocks: [] }, "detect") &&
    retainedSource(page, detect, ocr)
  );
}

function finishedStages(page: MangaPage) {
  const flow = page.pageWorkflow;
  const stages = flow?.stages;
  if (
    !stages ||
    !["detect", "ocr", "translate", "typography", "layout"].every(
      (s, i) => stages[i] === s,
    ) ||
    !stages.every(
      (s) => flow.steps[s]?.status === "completed" && s !== "erase",
    ) ||
    Object.keys(flow.steps).length !== stages.length
  )
    return;
  return flow.steps;
}

function translatedSource(page: MangaPage, steps: Steps) {
  const { translate } = steps;
  return (
    translate &&
    translate.inputKey !== translate.outputKey &&
    translate.outputKey === workflowStageKey(page, "translate") &&
    translate.resumeKey === translate.outputKey &&
    firstScan(page, steps)
  );
}

function untouchedTranslation(page: MangaPage) {
  return (
    page.analysisStatus === "completed" &&
    !page.erasedWorkflowRegions &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !page.translationCheckpoint &&
    !page.translationCompletion &&
    untouchedReview(page.soundEffectReview)
  );
}

function translatedReading(page: MangaPage, b: TranslationBlock) {
  return (
    originalReading(page, b) &&
    b.sourceText?.trim() &&
    b.translatedText?.trim() &&
    !b.inpaintExcluded &&
    !b.curveLayout
  );
}

function beforeErasure({ stages, steps }: Receipt) {
  return (
    stages &&
    ["detect", "ocr", "translate", "typography", "erase"].every(
      (s, i) => stages[i] === s,
    ) &&
    Object.keys(steps).length === 4 &&
    stages.slice(0, 4).every((s) => steps[s]?.status === "completed")
  );
}

function currentTranslation(page: MangaPage, steps: Steps) {
  return (
    steps.detect?.resumeKey &&
    steps.ocr?.resumeKey &&
    translatedSource(page, steps) &&
    steps.typography?.outputKey === workflowStageKey(page, "typography") &&
    steps.typography.resumeKey === steps.typography.outputKey
  );
}

/** Only the workflow calls this, with its current run and plan receipt,
 * before the bubble prepass adds transient layout fields. */
export function initialDialogueRun(
  page: MangaPage,
  receipt: Receipt,
  ids: readonly string[],
) {
  if (
    !isInitialDialogueRun(page, receipt.runId) ||
    receipt.stages?.join() !== page.pageWorkflow?.stages?.join() ||
    !untouchedTranslation(page) ||
    ids.length !== page.blocks.length ||
    new Set(ids).size !== ids.length ||
    !page.blocks.every(
      (b, i) =>
        ids[i] === b.id &&
        translatedReading(page, b) &&
        !b.renderBbox &&
        !b.renderBboxSpace &&
        !b.bubbleLayout,
    )
  )
    return;
  if (currentTranslation(page, receipt.steps)) return receipt.runId;
}

/** The main process binds this job-local marker before dispatching the mask. */
function isInitialDialogueRun(page: MangaPage, run?: string) {
  return (
    typeof run === "string" &&
    run.length > 0 &&
    page.pageWorkflow?.runId === run &&
    beforeErasure(page.pageWorkflow)
  );
}

function completeTranslation(page: MangaPage, run?: string) {
  if (isInitialDialogueRun(page, run))
    return page.pageWorkflow?.steps.typography?.outputKey;
  const steps = finishedStages(page);
  if (!steps) return;
  const { typography, layout } = steps;
  if (
    typography &&
    layout &&
    typography.outputKey === layout.inputKey &&
    translatedSource(page, steps)
  )
    return typography.outputKey;
}

/** The short rim reading checks the whole translation and every original
 * typesetting field before accepting any changed source-stage receipts. */
export function translatedQwenPage(o: PaperSelection, project: Project) {
  const { page } = o;
  if (!untouchedTranslation(page)) return false;
  const ids = new Set(o.bubbleLayoutConstraintBlockIds);
  const expected = completeTranslation(page, o.workflowDialogueRunId);
  if (
    !expected ||
    !page.blocks.every(
      (b) => translatedReading(page, b) && prepassLayout(o, b, ids, project),
    )
  )
    return false;
  const blocks = page.blocks.map(
    ({
      renderBbox: _box,
      renderBboxSpace: _space,
      bubbleLayout: _layout,
      ...rest
    }) => rest,
  );
  return expected === workflowStageKey({ ...page, blocks }, "typography");
}

export function wholeUneditedPage(o: PaperSelection) {
  const { page } = o;
  if (page.inpaintedImagePath || page.inpaintMaskPath || page.maskProvenance)
    return false;

  const ids = o.blockIds;
  if (
    ids &&
    (ids.length !== page.blocks.length ||
      page.blocks.some((k) => !ids.includes(k.id)))
  )
    return false;
  if (
    page.blocks.some(
      (k) => k.inpaintExcluded || k.bubbleLayout?.origin === "manual",
    )
  )
    return false;
  return true;
}
