import { finishBalloonScreen } from "./dialogueScreenRepair";
import { finishColumnResidues } from "./qwenColumnPaper";
import type { CoverChecks } from "./ideogramTitleTypes";
import { limitSoundEdit } from "./ideogramSoundScope";
import type { IdeogramPenGap } from "./ideogramPenGaps";
import { preserveIdeogramRules } from "./ideogramTitleRules";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { measureScreenedDialogue } from "./screenedDialoguePaper";
import { measureScreenedSound } from "./screenedSoundPaper";
import * as sound from "./ideogramSoundPaper";
import { crossedBalloonPaper } from "./crossedBalloonPaper";
import { measureWorkflowPrint } from "./workflowPrintPaper";
import * as stops from "./qwenPaperStops";
import { protectUnselectedFluxPlan } from "./patternBlockEligibility";
import { isIdeogramModel } from "../../shared/ideogramModels";
import * as captions from "./qwenCaptionPaper";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  resolveBlockSourceBboxInPixels as sourceBox,
  expandRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  pointInRect,
  type PixelRect,
} from "./maskGeometry";
import type { SourceGlyphEvidence } from "./sourceGlyphResidual";
import * as glyphs from "./qwenPaperLettering";
import {
  pasteQwenPaperGradient,
  selectedPaperGradient,
  type MeasuredPaperPatch,
} from "./qwenPaperGradient";
import {
  measureWhiteDialoguePaper as whitePaper,
  measureWhiteDialogueResidue as measureResidue,
  selectWhiteDialogueResidue as residue,
  type WhiteDialogueReading,
} from "./whiteDialoguePaper";

type Options = Parameters<typeof selectedPaperGradient>[0];
type ValidationBinding = {
  blockId: string;
  firstPassCore: InpaintingWindowMask;
  sourceGlyphEvidence: SourceGlyphEvidence;
};

export type PatternMaskContext = CoverChecks & {
  penGaps?: IdeogramPenGap[];
  pageMask: Uint8Array;
  inpaintWindows: PixelRect[];
  inpaintWindowMasks: InpaintingWindowMask[];
  inpaintCompositeMasks: InpaintingWindowMask[];
  inpaintCompositeFeatherPx: number[];
  inpaintWindowConstraints: Array<InpaintingWindowMask | null>;
  inpaintWindowGroupIds: string[][];
  inpaintSpeechBubbleWindows: boolean[];
  windowProcessingOrder?: readonly number[];
  usesKoharuTypographyComposite: boolean;
  validationWindowMasks: InpaintingWindowMask[];
  validationBlockIds: string[];
  sourceGlyphEvidence: SourceGlyphEvidence[];
  validationBindingsByBlockId: Map<string, ValidationBinding>;
  blocksErased: number;
  otsuBlocks: number;
  columnResidues?: MeasuredPaperPatch[];
  supplementalPaper?: Array<MeasuredPaperPatch & { stem?: number[] }>;
  measuredPaper?: Array<{
    blockId: string;
    patch: sound.LayeredSoundPaper;
    evidence?: SourceGlyphEvidence;
  }>;
};

export function createEmptyPatternMaskContext(
  width: number,
  height: number,
): PatternMaskContext {
  return {
    pageMask: new Uint8Array(width * height),
    inpaintWindows: [],
    inpaintWindowMasks: [],
    inpaintCompositeMasks: [],
    inpaintCompositeFeatherPx: [],
    inpaintWindowConstraints: [],
    inpaintWindowGroupIds: [],
    inpaintSpeechBubbleWindows: [],
    usesKoharuTypographyComposite: false,
    validationWindowMasks: [],
    validationBlockIds: [],
    sourceGlyphEvidence: [],
    validationBindingsByBlockId: new Map(),
    blocksErased: 0,
    otsuBlocks: 0,
  };
}

export function appendPatternValidationBinding(
  context: PatternMaskContext,
  blockId: string,
  firstPassCore: InpaintingWindowMask,
  sourceGlyphEvidence: SourceGlyphEvidence | undefined,
): void {
  if (context.validationBlockIds.includes(blockId)) {
    throw new Error(`Duplicate pattern validation block binding: ${blockId}`);
  }
  context.validationBlockIds.push(blockId);
  context.validationWindowMasks.push(firstPassCore);
  if (!sourceGlyphEvidence) return;
  context.sourceGlyphEvidence.push(sourceGlyphEvidence);
  const binding = { blockId, firstPassCore, sourceGlyphEvidence };
  context.validationBindingsByBlockId.set(blockId, binding);
}
export function finalizeMeasuredPaper(
  context: PatternMaskContext,
  width: number,
) {
  for (const patch of context.supplementalPaper ?? [])
    mergeMaskIntoPage(context.pageMask, width, patch.bounds, patch.data);
  for (const { blockId, patch, evidence } of context.measuredPaper ?? []) {
    mergeMaskIntoPage(context.pageMask, width, patch.bounds, patch.data);
    appendPatternValidationBinding(context, blockId, patch, evidence);
    context.blocksErased++;
  }
}

export function collectPaperGradient(
  o: Options,
  block: TranslationBlock,
  selection: PixelRect,
  context: PatternMaskContext,
  evidence?: SourceGlyphEvidence,
) {
  const { page, width, height } = o;
  if (width !== page.width || height !== page.height) return false;
  const edge = o.sourceEraseConstraintsByBlock?.[block.id]?.outlinedReading;
  let patch: MeasuredPaperPatch | undefined;
  patch = crossedBalloonPaper(o, block, edge);
  if (!edge && !patch) {
    const bounds = expandRect(selection, width, height, 14);
    const touches = (b: TranslationBlock) =>
      b.id !== block.id && rectsTouchOrOverlap(bounds, sourceBox(b, page));
    const regular = () =>
      sound.measureIdeogramSoundPaper(o, block) ??
      selectedPaperGradient(o, block, selection, bounds, bboxToPixelRect) ??
      (block.textRole === "sound" && !page.blocks.some(touches)
        ? measureScreenedSound(o, block, selection, bounds)
        : undefined);
    patch = regular();
    const print = measureWorkflowPrint(o, block, selection, patch);
    // Do not paint an earlier letter-colour guess over measured stock.
    // In white-on-red print it can mistake the counters for red letters.
    if (!print) collectPaperCorrection(o, block, selection, context);
    patch = print ?? patch;
  }
  if (!patch) return false;
  (context.measuredPaper ??= []).push({ blockId: block.id, patch, evidence });
  return true;
}

export function collectScreenedDialogue(
  o: Options,
  b: TranslationBlock,
  plan: Parameters<typeof measureScreenedDialogue>[2],
  context: PatternMaskContext,
  evidence?: SourceGlyphEvidence,
) {
  const patch = measureScreenedDialogue(o, b, plan, context.supplementalPaper);
  if (!patch) return false;
  if ("residue" in patch && patch.residue) {
    (context.columnResidues ??= []).push(patch);
    return false;
  }
  (context.measuredPaper ??= []).push({ blockId: b.id, patch, evidence });
  return true;
}

function isolatedDialogue(options: Options, block: TranslationBlock) {
  return (
    block.textRole === "ordinary" &&
    Boolean(block.sourceText?.trim()) &&
    block.bubbleLayout?.origin !== "manual" &&
    !options.sharedInpaintGroupIdsByBlock?.[block.id]?.length &&
    !options.bubbleLayoutConstraintBlockIds?.includes(block.id) &&
    !options.sourceEraseConstraintsByBlock?.[block.id]
  );
}

/** Only the glyph pass has a protected native mask for this second check. */
export function collectWhiteDialogue(
  options: Options,
  block: TranslationBlock,
  selection: PixelRect,
  glyph: InpaintingWindowMask,
  context: PatternMaskContext,
  evidence?: SourceGlyphEvidence,
) {
  const { page, width, height, bitmap } = options;
  if (
    options.mode !== "glyph" ||
    options.conditionOnTypography ||
    width !== page.width ||
    height !== page.height ||
    !isolatedDialogue(options, block)
  )
    return false;
  const frame = expandRect(selection, width, height, 14);
  const patch = whitePaper(bitmap, width, height, selection, frame);
  if (
    !patch ||
    !keepOwnedInk(bitmap, width, selection, glyph, patch) ||
    page.blocks.some(
      (peer) =>
        peer.id !== block.id &&
        rectsTouchOrOverlap(selection, bboxToPixelRect(peer.bbox, page)),
    )
  )
    return false;
  (context.measuredPaper ??= []).push({ blockId: block.id, patch, evidence });
  return true;
}

function keepOwnedInk(
  bitmap: Buffer,
  width: number,
  word: PixelRect,
  glyph: InpaintingWindowMask,
  patch: MeasuredPaperPatch,
) {
  const { bounds, pixels, data } = patch;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const px = bounds.x + (i % bounds.w);
    const py = bounds.y + Math.floor(i / bounds.w);
    if (
      pointInRect({ x: px, y: py }, word) &&
      pointInRect({ x: px, y: py }, glyph.bounds) &&
      glyph.data[(py - glyph.bounds.y) * glyph.bounds.w + px - glyph.bounds.x]
    )
      continue;
    const p = 4 * (py * width + px);
    // Leave a faint fringe outside the selected text intact. A split letter
    // would require another pass, so leave the entire edit to the model.
    for (let c = 0; c < 3; c++)
      if (Math.abs(bitmap[p + c] - pixels[c]) > 36) return;
    data[i] = 0;
  }
  return true;
}
const geometry = { bboxToPixelRect, rectsTouchOrOverlap };
export function pasteMeasuredPaper(
  context: PatternMaskContext,
  bitmap: Buffer,
  width: number,
  edit?: stops.PaperEdit,
) {
  for (const { blockId, patch } of context.measuredPaper ?? []) {
    if (edit && patch.foreground)
      sound.revealSoundPaper(edit, bitmap, context, blockId, patch);
    pasteQwenPaperGradient(patch, bitmap, width);
  }
  for (const patch of context.supplementalPaper ?? []) {
    if (patch.stem)
      stops.finishPaperStop({ ...patch, stem: patch.stem }, bitmap, width);
    else glyphs.finishPaperLettering(patch, bitmap, width);
  }
  if (!edit) return;
  stops.finishDialogueMarks(edit, bitmap, context);
  finishBalloonScreen(edit, bitmap, context);
  return limitSoundEdit(edit, bitmap, context, geometry);
}

function collectPaperCorrection(
  options: Options,
  block: TranslationBlock,
  word: PixelRect,
  context: PatternMaskContext,
) {
  if (
    options.conditionOnTypography &&
    options.typographySegmentation &&
    block.textRole === "ordinary" &&
    block.bubbleLayout?.origin !== "manual"
  ) {
    const { bitmap, width, height } = options;
    const bounds = expandRect(word, width, height, 8);
    const owner = options.sourceEraseConstraintsByBlock?.[block.id];
    const correction = owner
      ? stops.measuredPaperStop(bitmap, width, word, owner, block.sourceText)
      : glyphs.measurePaperLettering({ ...options, bounds, selection: word });
    if (correction) {
      const protectedPlan = {
        modelMask: correction,
        compositeMask: correction,
        constraint: correction,
        featherPx: 0,
      };
      // A detached stop can touch the padded protection around another label.
      // Its paired stem identifies it unless a second original box owns its centre.
      const stop = "stem" in correction;
      if (!stop || sharesStopCentre(options, block.id, correction.bounds))
        protectUnselectedFluxPlan(protectedPlan, options, options.bitmap);
      (context.supplementalPaper ??= []).push({
        ...correction,
        data: protectedPlan.compositeMask.data,
      });
    }
  }
}

function sharesStopCentre(options: Options, id: string, dot: PixelRect) {
  const center = { x: dot.x + dot.w / 2, y: dot.y + dot.h / 2 };
  return options.page.blocks.some(
    (peer) =>
      peer.id !== id &&
      pointInRect(center, bboxToPixelRect(peer.bbox, options.page)),
  );
}

function detectedText(
  segmentation: KoharuTypographySegmentation,
  word: PixelRect,
) {
  let text = false;
  for (const d of segmentation.detections) {
    const { label, mask, box } = d;
    const [x, y, r, b] = box;
    if (
      label === "onomatopoeia" &&
      rectsTouchOrOverlap(word, { x, y, w: r - x, h: b - y })
    )
      return false;
    if (
      label === "text" &&
      mask &&
      pointInRect({ x: (x + r) / 2, y: (y + b) / 2 }, word)
    )
      text = true;
  }
  return text;
}

function uniformGaps(
  source: Buffer,
  width: number,
  word: PixelRect,
  patch: NonNullable<ReturnType<typeof whitePaper>>,
) {
  const { bounds: b, pixels, data } = patch;
  let total = 0,
    consistent = 0,
    exact = 0;
  // Include the unprinted banks even when measuring the original letters
  // marked part of a very shallow gradient as possible compression noise.
  for (let y = word.y - 4; y < word.y + word.h + 4; y++)
    for (let x = word.x - 4; x < word.x + word.w + 4; x++) {
      if (pointInRect({ x, y }, word) && data[(y - b.y) * b.w + x - b.x])
        continue;
      total++;
      const delta = Math.abs(source[4 * (y * width + x) + 1] - pixels[1]);
      consistent += Number(delta <= 1);
      exact += Number(delta === 0);
    }
  return (
    total >= 0.1 * word.w * word.h &&
    consistent >= 0.97 * total &&
    exact >= 0.75 * total
  );
}

/** Keep final writes in the same context that measured and merged the other
 * paper patches. A model edit must still respect the original partition. */
export function repairWhiteDialogue(
  source: Buffer,
  result: Buffer,
  page: MangaPage,
  block: TranslationBlock,
  reading: WhiteDialogueReading,
  segmentation: KoharuTypographySegmentation,
) {
  const { width, height } = page;
  const word = sourceBox(block, page);
  if (!detectedText(segmentation, word)) return;
  const frame = expandRect(word, width, height, 14);
  const patch = measureResidue(source, result, page, block, word, frame);
  if (!patch || !uniformGaps(source, width, word, patch)) return;
  const peers = page.blocks
    .filter((b) => b !== block)
    .map((b) => expandRect(sourceBox(b, page), width, height, 2))
    .filter((r) => rectsTouchOrOverlap(r, word));
  const peer = (x: number, y: number) =>
    peers.some((r) => pointInRect({ x, y }, r));
  if (residue(source, result, width, word, reading, patch, peer))
    pasteQwenPaperGradient(patch, result, width);
}

export function repairCaptionPaper(
  edit: captions.CaptionEdit,
  page: MangaPage,
  source: Buffer,
  model = "qwen-image-2.1",
) {
  if (isIdeogramModel(model))
    return captions.finishPrintLines(edit, page, source);
  if (model !== "qwen-image-2.1") return;
  finishColumnResidues(edit, page, source);
  captions.finishQwenCaptions(edit, page, source);
}

export function restoreTitleRules(
  page: MangaPage,
  context: PatternMaskContext,
  image?: Parameters<typeof preserveIdeogramRules>[0],
) {
  const boxes = [];
  for (const block of page.blocks) {
    if (!context.validationBlockIds.includes(block.id)) continue;
    const box = bboxToPixelRect(block.bbox, page, "center");
    if (image) preserveIdeogramRules(image, box);
    boxes.push({ block, box, pointInRect });
  }
  return boxes;
}
