import { completeCaptionReading } from "./supplementaryCaptionReading";
import { completeTitlePigment } from "./ideogramTitlePigment";
import { recoverScreenedSound } from "./ideogramScreenedPeer";
import type { MangaPage } from "../../shared/libraryTypes";
import { createAbortError } from "../abortSignal";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import {
  bboxToPixelRect,
  rectsTouchOrOverlap,
  expandRect,
  pointInRect,
  mergeMaskIntoPage,
  resolvePatternBlockMarginPx,
  resolvePatternDilationRadius,
  resolvePatternRegionPaddingPx,
  resolvePatternWindowMarginPx,
  unionRects,
  type PixelRect,
} from "./maskGeometry";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  resolveEligiblePatternBlocks,
  resolveFluxBubbleConstraint,
  sharedTypographyOwnership,
  protectGlyphWindow,
  protectUnselectedFluxPlan,
  verifiedSoundPeer,
} from "./patternBlockEligibility";
import { buildPatternTextMask } from "./patternTextMask";
import { extendSharedBubbleMaskWithDetectedText } from "./sharedBubbleTextBridge";
import { prepareGroupedRegionWindows } from "./patternSharedWindows";
import {
  buildSourceGlyphEvidence,
  type SourceGlyphEvidence,
} from "./sourceGlyphResidual";
import { FLUX_INPAINT_FEATHER_PX } from "./fluxEngineConstants";
import { completeIdeogramBrush } from "./ideogramBrushMarks";
import { DialoguePrintMargins } from "./dialoguePrintMargins";
import { resolvePrintSelection } from "./ideogramOutline";
import {
  pairQwenTitleWindows,
  type QwenRuledTitleBand,
} from "./qwenRuledTitle";
import { selectedPrintGroups } from "./qwenIllustratedPlate";
import { QwenRepeatedGlyphs } from "./qwenRepeatedGlyphs";
import {
  appendPatternValidationBinding,
  collectPaperGradient,
  collectScreenedDialogue,
  collectWhiteDialogue,
  finalizeMeasuredPaper,
  createEmptyPatternMaskContext,
  type PatternMaskContext,
} from "./patternMaskContext";

export type { PatternMaskContext } from "./patternMaskContext";

type Options = {
  blockId?: string;
  blockIds?: readonly string[];
  workflowDialogueRunId?: string;
  page: MangaPage;
  bitmap: Buffer;
  /** Immutable decoded original used only for diagnostic source evidence. */
  sourceEvidenceBitmap?: Buffer;
  /** Disabled by production; QA/offline callers opt in explicitly. */
  collectSourceGlyphEvidence?: boolean;
  width: number;
  height: number;
  mode?: "glyph" | "flux-region" | "codex-region";
  conditionOnTypography?: boolean;
  hasProtectedMask?: boolean;
  measureIdeogramOutline?: boolean;
  measureQwenBrush?: boolean;
  /**
   * Only a job-local, zero-padding bubble prepass may enable this. Persisted
   * layout geometry can include user-configured text padding and is not an
   * inpainting boundary.
   */
  bubbleLayoutConstraintBlockIds?: readonly string[];
  excludedBlockIds?: readonly string[];
  sharedInpaintGroupIdsByBlock?: Readonly<Record<string, readonly string[]>>;
  typographySegmentation?: KoharuTypographySegmentation;
  sourceEraseConstraintsByBlock?: Readonly<
    Record<string, InpaintingWindowMask>
  >;
  signal?: AbortSignal;
};
export function buildPatternPageMask(o: Options) {
  const initial = buildMask(o);
  return recoverScreenedSound(o, initial, buildMask) ?? initial;
}
function buildMask(options: Options) {
  const context = createEmptyPatternMaskContext(options.width, options.height);
  const eligible = resolveEligiblePatternBlocks(
    options.page,
    options.blockId,
    options.excludedBlockIds,
    options.blockIds,
  );
  const { conditionOnTypography } = options;
  const margins = new DialoguePrintMargins(eligible, conditionOnTypography);
  const working = {
    ...options,
    selectedDialogue: margins.selected,
    repeatedGlyphs: QwenRepeatedGlyphs.forPage(options),
    unpairedTitleBands: new Map<number, QwenRuledTitleBand>(),
    margins,
  };
  for (const block of eligible) {
    if (options.signal?.aborted) throw createAbortError();
    mergePatternBlock(working, context, block);
  }
  if (options.mode === "flux-region" || options.mode === "codex-region") {
    prepareGroupedRegionWindows(context, options);
    margins.apply(working, context);
    completeTitlePigment(options, context);
  }
  finalizeMeasuredPaper(context, options.width);
  return context;
}

type PatternMaskOptions = Options & {
  margins: DialoguePrintMargins;
  selectedDialogue?: ReadonlySet<string>;
  unpairedTitleBands: Map<number, QwenRuledTitleBand>;
  repeatedGlyphs?: QwenRepeatedGlyphs;
};

function mergePatternBlock(
  options: PatternMaskOptions,
  context: PatternMaskContext,
  block: MangaPage["blocks"][number],
): void {
  const sourceRect = bboxToPixelRect(block.bbox, options.page);
  const evidence =
    options.collectSourceGlyphEvidence === true
      ? buildSourceGlyphEvidence({
          ...options,
          bitmap: options.sourceEvidenceBitmap ?? options.bitmap,
          block,
        })
      : undefined;
  const supportRect = expandRect(
    sourceRect,
    options.width,
    options.height,
    options.mode === "codex-region"
      ? Math.max(
          2,
          Math.min(8, Math.ceil(Math.min(sourceRect.w, sourceRect.h) * 0.02)),
        )
      : resolvePatternRegionPaddingPx(block, options.page),
  );
  if (collectPaperGradient(options, block, sourceRect, context, evidence))
    return;
  if (options.mode === "flux-region" || options.mode === "codex-region")
    return mergeFluxRegionMask(options, context, block, supportRect, evidence);
  const input = { ...options, block, sourceRect };
  const detection = mergePatternDetectionMask(input);
  const glyph = protectGlyphWindow(detection.windowMask, options, block);
  if (
    collectWhiteDialogue(options, block, sourceRect, glyph, context, evidence)
  )
    return;
  mergeMaskIntoPage(context.pageMask, options.width, glyph.bounds, glyph.data);
  context.inpaintWindows.push(
    expandRect(
      supportRect,
      options.width,
      options.height,
      resolvePatternWindowMarginPx(block, options.page),
    ),
  );
  context.inpaintWindowMasks.push(glyph);
  context.inpaintCompositeMasks.push(glyph);
  context.inpaintCompositeFeatherPx.push(FLUX_INPAINT_FEATHER_PX);
  appendPatternValidationBinding(context, block.id, glyph, evidence);
  context.inpaintWindowConstraints.push(null);
  context.inpaintWindowGroupIds.push([]);
  context.inpaintSpeechBubbleWindows.push(false);
  if (detection.usedOtsu) context.otsuBlocks += 1;
  context.blocksErased += 1;
}

type Selection = Parameters<typeof resolvePrintSelection>[0];
const penGeometry = { expandRect, pointInRect };
function separateBrush(
  o: PatternMaskOptions,
  { block, sourceRect: r }: Selection,
) {
  return (
    o.measureQwenBrush &&
    block.textRole === "sound" &&
    !o.page.blocks.some(
      (b) =>
        b.id !== block.id &&
        rectsTouchOrOverlap(r, bboxToPixelRect(b.bbox, o.page)),
    )
  );
}
function resolvePageSelection(o: PatternMaskOptions, input: Selection) {
  const { page, measureIdeogramOutline: ig } = o;
  const { block } = input;
  const owner = o.sourceEraseConstraintsByBlock?.[block.id];
  const measure = ig && !owner;
  input.vocalReview = { source: o, block };
  input.outlinedReading = owner?.outlinedReading;
  const bounds = ig ? bboxToPixelRect(block.bbox, page, "center") : undefined;
  if (measure && !o.sharedInpaintGroupIdsByBlock?.[block.id]?.length)
    input.displayBounds = bounds;
  const brush = separateBrush(o, input) ? o : undefined;
  const plan = resolvePrintSelection(input, measure, brush, o);
  completeCaptionReading(o, block, plan);
  const pen =
    bounds && completeIdeogramBrush(o, block, bounds, plan, penGeometry);
  return { plan, pen };
}

function mergeFluxRegionMask(
  options: PatternMaskOptions,
  context: PatternMaskContext,
  block: MangaPage["blocks"][number],
  supportRect: PixelRect,
  evidence: SourceGlyphEvidence | undefined,
): void {
  const groups = options.sharedInpaintGroupIdsByBlock?.[block.id];
  const sharedGroupIds = groups ? [...groups] : [];
  const bubbleMask = resolveFluxBubbleConstraint(options, block);
  // A usable green region is authoritative. Do not union the OCR rectangle:
  // on connected balloons an oversized OCR box can cross into its neighbor.
  const { regionMask, usedOtsu } = resolveFluxRegionMask({
    options,
    block,
    supportRect,
    bubbleMask,
    shared: sharedGroupIds.length > 0,
  });
  const { width, height, page, bitmap } = options;
  const { plan, pen } = resolvePageSelection(options, {
    selectedDialogue: options.selectedDialogue,
    regionOnly: options.mode === "codex-region",
    conditionOnTypography: options.conditionOnTypography,
    bitmap,
    repeatedGlyphs: options.repeatedGlyphs,
    block,
    fallbackConstraint: bubbleMask ? regionMask : null,
    selectedBalloonConstraint: bubbleMask
      ? sharedTypographyOwnership(options, block, sharedGroupIds, regionMask)
      : undefined,
    height,
    page,
    regionMask,
    segmentation: options.typographySegmentation,
    sourceRect: bboxToPixelRect(block.bbox, options.page),
    width,
  });
  if (pen) context.penGaps = pen.gaps;
  const check = protectSelectedRegion(options, block, { plan, pen }, context);
  if (!pen && collectScreenedDialogue(options, block, plan, context, evidence))
    return;
  const { compositeMask, featherPx, modelMask } = plan;
  options.margins.remember(options, block, plan);
  context.usesKoharuTypographyComposite ||= plan.usesTypographySegmentation;
  const bounds = modelMask.bounds;
  mergeMaskIntoPage(context.pageMask, options.width, bounds, modelMask.data);
  const margin = () => resolvePatternWindowMarginPx(block, page);
  context.inpaintWindows.push(
    options.mode === "codex-region"
      ? bounds
      : expandRect(bounds, width, height, margin()),
  );
  context.inpaintWindowMasks.push(modelMask);
  context.inpaintCompositeMasks.push(compositeMask);
  context.inpaintCompositeFeatherPx.push(featherPx);
  appendPatternValidationBinding(context, block.id, check, evidence);
  // Only a detected green region is a hard final-composite boundary. The
  // no-green fallback intentionally preserves the legacy OCR-region feather.
  context.inpaintWindowConstraints.push(plan.constraint);
  const ids = plan.sharedDialogueIds ?? sharedGroupIds;
  context.inpaintWindowGroupIds.push(selectedPrintGroups(block.id, plan, ids));
  pairQwenTitleWindows(
    options.unpairedTitleBands,
    context.inpaintWindowGroupIds,
    plan.titleBand,
  );
  // Only the job-local bubble prepass supplies this semantic hint. A typography
  // feather constraint by itself can also describe lettering over artwork.
  context.inpaintSpeechBubbleWindows.push(plan.speechBubble);
  if (usedOtsu) context.otsuBlocks += 1;
  context.blocksErased += 1;
}

function protectSelectedRegion(
  options: PatternMaskOptions,
  block: MangaPage["blocks"][number],
  { plan, pen }: ReturnType<typeof resolvePageSelection>,
  context: PatternMaskContext,
) {
  const dialogueStrokes =
    options.bitmap &&
    options.conditionOnTypography &&
    plan.usesTypographySegmentation &&
    plan.speechBubble &&
    block.textRole !== "sound" &&
    block.bubbleLayout?.origin === "detected"
      ? { bitmap: options.bitmap, model: plan.modelMask }
      : undefined;
  if (plan.foil) context.foil = plan.foil;
  const soundPeer = options.measureIdeogramOutline
    ? verifiedSoundPeer(options, block, plan, context)
    : undefined;
  const protection = { ...options, dialogueStrokes, soundPeer };
  protectUnselectedFluxPlan(plan, protection);
  // A change confined to added pen margins cannot satisfy text removal.
  // Keep the same peer protection on the original validation area.
  if (!pen) return plan.compositeMask;
  protectUnselectedFluxPlan(pen.original, protection);
  return pen.original.compositeMask;
}
function resolveFluxRegionMask({
  options,
  block,
  supportRect,
  bubbleMask,
  shared,
}: {
  options: Options;
  block: MangaPage["blocks"][number];
  supportRect: PixelRect;
  bubbleMask: InpaintingWindowMask | null;
  shared: boolean;
}): { regionMask: InpaintingWindowMask; usedOtsu: boolean } {
  const detectionOptions = {
    ...options,
    block,
    sourceRect: bboxToPixelRect(block.bbox, options.page),
  };
  if (options.mode === "codex-region")
    return { regionMask: createFilledWindowMask(supportRect), usedOtsu: false };
  if (!bubbleMask) {
    const detection = mergePatternDetectionMask(detectionOptions);
    return {
      regionMask: mergeLegacyFluxRegionMask(supportRect, detection.windowMask),
      usedOtsu: detection.usedOtsu,
    };
  }
  const detectedMask = shared
    ? detectPatternTextWindowMask(detectionOptions)?.windowMask
    : undefined;
  return {
    regionMask: extendSharedBubbleMaskWithDetectedText(
      bubbleMask,
      detectedMask,
      supportRect,
      Math.max(
        resolvePatternDilationRadius(block) + 2,
        resolvePatternRegionPaddingPx(block, options.page),
      ),
    ),
    usedOtsu: false,
  };
}

type DetectionInput = Pick<Options, "page" | "bitmap" | "width" | "height"> & {
  block: MangaPage["blocks"][number];
  sourceRect: PixelRect;
};

function mergePatternDetectionMask(
  options: DetectionInput,
): PatternMaskDetectionResult {
  const detected = detectPatternTextWindowMask(options);
  if (detected) return detected;
  const { sourceRect, width, height } = options;
  const bounds = expandRect(sourceRect, width, height, 2);
  return { usedOtsu: false, windowMask: createFilledWindowMask(bounds) };
}

function detectPatternTextWindowMask(
  options: DetectionInput,
): PatternMaskDetectionResult | null {
  const { sourceRect, width, height, block, page } = options;
  const margin = resolvePatternBlockMarginPx(block, page);
  const detectRect = expandRect(sourceRect, width, height, margin);
  const detected = buildPatternTextMask(
    options.bitmap,
    width,
    height,
    detectRect,
    resolvePatternDilationRadius(block),
    { focusRect: sourceRect },
  );
  if (detected.count > 0) {
    return {
      usedOtsu: detected.strategy === "otsu",
      windowMask: { bounds: detectRect, data: detected.mask },
    };
  }
  return null;
}

type PatternMaskDetectionResult = {
  usedOtsu: boolean;
  windowMask: InpaintingWindowMask;
};

function createFilledWindowMask(bounds: PixelRect): InpaintingWindowMask {
  return { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
}

function mergeLegacyFluxRegionMask(
  supportRect: PixelRect,
  detectedMask: InpaintingWindowMask,
): InpaintingWindowMask {
  const bounds = unionRects(supportRect, detectedMask.bounds);
  const data = new Uint8Array(bounds.w * bounds.h);
  for (const mask of [createFilledWindowMask(supportRect), detectedMask]) {
    const relative = {
      ...mask.bounds,
      x: mask.bounds.x - bounds.x,
      y: mask.bounds.y - bounds.y,
    };
    mergeMaskIntoPage(data, bounds.w, relative, mask.data);
  }
  return { bounds, data };
}
