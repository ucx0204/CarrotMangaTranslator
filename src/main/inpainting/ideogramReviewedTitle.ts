import type { buildKoharuTypographyCompositeMask as Measure } from "./koharuTypographyMask";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import { reviewedSoundPixels, sameSoundFrame } from "../ideogramReviewedSound";
import { isDeepStrictEqual } from "node:util";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect as Rect, bboxToPixelRect } from "./maskGeometry";
import { nativeInkSampler } from "./ideogramSoundTip";
import { measureColumnHalo } from "./ideogramBrushEdges";
import { registeredTitleInk } from "./ideogramColumnGlow";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";

export type TitlePlan = {
  modelMask: Mask;
  compositeMask: Mask;
  spotFace?: Mask;
  constraint?: Mask | null;
  featherPx?: number;
  speechBubble?: boolean;
  usesTypographySegmentation?: boolean;
};
export type TitleInput = {
  page: MangaPage;
  width: number;
  height: number;
  bitmap?: Buffer;
  conditionOnTypography?: boolean;
  mode?: string;
  blockId?: string;
  blockIds?: readonly string[];
  excludedBlockIds?: readonly string[];
  sourceEraseConstraintsByBlock?: object;
  sharedInpaintGroupIdsByBlock?: object;
  bubbleLayoutConstraintBlockIds?: readonly string[];
  typographySegmentation?: KoharuTypographySegmentation;
};

export function contains(a: Rect, b: Rect, d = 0) {
  return (
    a.x + d <= b.x &&
    a.y + d <= b.y &&
    b.x + b.w <= a.x + a.w - d &&
    b.y + b.h <= a.y + a.h - d
  );
}
export function separate(a: Rect, b: Rect) {
  return (
    a.x + a.w + 2 <= b.x ||
    a.y + a.h + 2 <= b.y ||
    b.x + b.w + 2 <= a.x ||
    b.y + b.h + 2 <= a.y
  );
}

function fresh(page: MangaPage, direct: boolean) {
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !page.erasedWorkflowRegions &&
    !page.translationCompletion &&
    !page.translationCheckpoint &&
    !page.typesettingMethod &&
    (page.analysisStatus === "completed" ||
      (direct &&
        page.analysisStatus === "idle" &&
        !page.pageWorkflow &&
        !page.lastError))
  );
}
export function freshTitleSelection(o: TitleInput, b: Block, direct = false) {
  if (o.blockIds && (o.blockIds.length !== 1 || o.blockIds[0] !== b.id))
    return false;
  if (o.blockId !== undefined && o.blockId !== b.id) return false;
  return (
    !!(o.blockId || o.blockIds) &&
    !o.excludedBlockIds?.length &&
    freeTitleArea(o) &&
    fresh(o.page, direct)
  );
}
export function freeTitleArea(o: TitleInput) {
  return (
    !o.bubbleLayoutConstraintBlockIds?.length &&
    !Object.keys(o.sourceEraseConstraintsByBlock ?? {}).length &&
    !Object.keys(o.sharedInpaintGroupIdsByBlock ?? {}).length
  );
}
function selectedBlock(b: Block) {
  return (
    b.textRole === "sound" &&
    titleText(b.sourceText) &&
    !b.workflowOrigin &&
    !b.inpaintExcluded &&
    !b.bubbleLayout &&
    !b.generatedLettering &&
    b.rotationDeg === 0 &&
    b.bboxSpace === "normalized_1000" &&
    b.renderBboxSpace === "normalized_1000" &&
    !!b.renderBbox &&
    sameSoundFrame(b.bbox, b.renderBbox)
  );
}
export function manualTitle(p: MangaPage, b: Block) {
  const review = p.soundEffectReview;
  if (
    !review ||
    review.producer !== "hayai-regions-v1" ||
    review.contractVersion !== 3 ||
    review.regionOverrides.length ||
    review.regions.length ||
    review.dismissedRegionIds?.length ||
    review.manualRegions.length !== 1 ||
    review.resolvedRegions.length !== 1
  )
    return;
  return manualBox(review, b);
}
function manualBox(
  review: NonNullable<MangaPage["soundEffectReview"]>,
  b: Block,
) {
  const { regionId, blockId } = review.resolvedRegions[0],
    manual = review.manualRegions[0];
  if (
    blockId === b.id &&
    regionId === manual.id &&
    manual.detectorConfidence === 1
  )
    return manual.bbox;
}
function receiptMatches(page: MangaPage, blocks: Block[]) {
  const steps = page.pageWorkflow?.steps;
  if (!steps || Object.keys(steps).length !== 2) return false;
  const detect = steps.detect,
    ocr = steps.ocr;
  if (detect?.status !== "completed" || ocr?.status !== "completed")
    return false;
  const original = { ...page, blocks };
  return (
    detect.inputKey === workflowStageKey({ ...page, blocks: [] }, "detect") &&
    detect.outputKey === workflowStageKey(original, "detect") &&
    ocr.inputKey ===
      workflowStageKey(
        { ...page, blocks: blocks.map((b) => ({ ...b, sourceText: "" })) },
        "ocr",
      ) &&
    ocr.outputKey === workflowStageKey(original, "ocr")
  );
}
function unchangedStyle(b: Block) {
  const origin = b.workflowOrigin,
    style = origin?.initialFontStyle;
  return (
    !!style &&
    origin.initialFontSize === b.fontSizePx &&
    origin.initialFontFamily === b.fontFamily &&
    style.bold === b.bold &&
    style.italic === b.italic &&
    style.fontWeight === b.fontWeight &&
    style.textColor === b.textColor &&
    style.outlineColor === b.outlineColor
  );
}
function sourceEntry(p: MangaPage, b: Block) {
  const origin = b.workflowOrigin;
  return (
    origin?.geometryKey === workflowRegionKey(p, b) &&
    !origin.recognitionBboxes &&
    !origin.recognitionSegments &&
    !origin.fontApplied &&
    !origin.sizeApplied &&
    b.bboxSpace === "normalized_1000" &&
    b.textRole === "ordinary" &&
    b.textDisplayMode === "translation-only" &&
    b.translatedText === "" &&
    unchangedStyle(b)
  );
}
export function unmodifiedTitleBlock(b: Block) {
  return (
    !b.bubbleLayout &&
    !b.renderBbox &&
    !b.generatedLettering &&
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !b.reviewStatus &&
    !b.reviewNote &&
    !b.layoutIntentSuppressed &&
    !b.fontSizeIntent
  );
}
// All detections originate in the same workflow pass. Require a second
// unchanged block with the same formatting to rule out local styling.
function appearance(b: Block) {
  return {
    ...b,
    id: undefined,
    bbox: undefined,
    sourceText: undefined,
    sourceDirection: undefined,
    workflowOrigin: undefined,
    confidence: undefined,
    fontSizePx: undefined,
  };
}
function uniquePeer(
  p: MangaPage,
  b: Block,
  box: Rect,
  rect: typeof bboxToPixelRect,
) {
  const others = p.blocks.filter((v) => v !== b);
  if (!originalTitleRun(p, others)) return;
  const peers = others.filter((v) => !separate(box, rect(v.bbox, p)));
  if (peers.length !== 1) return;
  const peer = peers[0];
  if (peer.sourceDirection !== "vertical" || peer.sourceText !== b.sourceText)
    return;
  return peer;
}
export function originalTitleScan(p: MangaPage, blocks: Block[]) {
  if (!receiptMatches(p, blocks)) return false;
  return blocks.every((b) => sourceEntry(p, b) && unmodifiedTitleBlock(b));
}
export function originalTitleRun(p: MangaPage, others: Block[]) {
  if (others.length < 2 || !originalTitleScan(p, others)) return false;
  const style = appearance(others[0]);
  return others.every((v) => isDeepStrictEqual(appearance(v), style));
}

function detectedInk(
  seg: KoharuTypographySegmentation,
  peer: Block,
  box: Rect,
  selection: Rect,
) {
  const marks = seg.detections.filter(
    ({ box: [x, y, r, b] }) =>
      x < selection.x + selection.w &&
      y < selection.y + selection.h &&
      r > selection.x &&
      b > selection.y,
  );
  if (marks.length !== 1) return;
  const mark = marks[0],
    [x, y, r, b] = mark.box;
  if (
    mark.label !== "text" ||
    Math.round(mark.score * 1e6) / 1e6 !== peer.confidence
  )
    return;
  if (
    Math.max(
      Math.abs(x - box.x),
      Math.abs(y - box.y),
      Math.abs(r - box.x - box.w),
      Math.abs(b - box.y - box.h),
    ) <= 3
  )
    return mark;
}

export function measuredTitlePage(o: TitleInput, plan: TitlePlan) {
  const seg = o.typographySegmentation;
  if (
    !seg ||
    seg.imageWidth !== o.width ||
    seg.imageHeight !== o.height ||
    seg.contextualText?.size
  )
    return;
  if (
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    !plan.speechBubble &&
    o.width === o.page.width &&
    o.height === o.page.height
  )
    return seg;
}

export function support(frame: Rect, plan: TitlePlan, hard: Mask) {
  const { x, y, w, h } = frame,
    read = nativeInkSampler(plan.compositeMask),
    permit = nativeInkSampler(hard);
  const grid = (sampler: typeof read) =>
    Uint8Array.from({ length: w * h }, (_, i) =>
      sampler(x + (i % w), y + Math.floor(i / w)),
    );
  const owned = grid(read),
    allowed = grid(permit);
  if (!owned.some((v, i) => v && !allowed[i])) return { owned, allowed };
}

// The manual region must resolve to the same printed instance, originally
// read on this page. The peer remains unselected for completion and history.
export function reviewedTitlePeer(
  o: TitleInput,
  b: Block,
  plan: TitlePlan,
  context: { reviewedTitle?: number },
  rect: typeof bboxToPixelRect,
  measure: typeof Measure,
) {
  const { page: p } = o;
  if (!selectedBlock(b) || !freshTitleSelection(o, b)) return;
  const manual = manualTitle(p, b),
    seg = measuredTitlePage(o, plan);
  if (!manual || !seg) return;
  const frame = rect(manual, p, "center"),
    box = rect(b.bbox, p, "center");
  if (!selectionMatches(frame, box, manual, p)) return;
  const peer = uniquePeer(p, b, box, rect);
  if (!peer) return;
  const bounds = rect(peer.bbox, p);
  if (!contains(frame, bounds, 2)) return;
  const mark = detectedInk(seg, peer, bounds, frame);
  if (!mark) return;
  const rebuilt = plan.usesTypographySegmentation
    ? plan
    : recover(plan, measure, {
        block: b,
        page: p,
        width: p.width,
        height: p.height,
        sourceRect: box,
        segmentation: { ...seg, detections: [mark] },
        requireInkInSourceRect: true,
      });
  const allowed = rebuilt && confirmed(o, rebuilt, frame, mark, bounds);
  if (!allowed) return;
  Object.assign(plan, rebuilt, {
    constraint: { bounds: frame, data: allowed },
  });
  context.reviewedTitle = seg.detections.indexOf(mark);
  return {
    id: peer.id,
    ink: { bounds: frame, data: allowed.map((v) => Number(!v)) },
  };
}
function confirmed(
  o: TitleInput,
  plan: TitlePlan,
  frame: Rect,
  mark: KoharuTypographySegmentation["detections"][number],
  bounds: Rect,
) {
  const { page: p, bitmap } = o,
    hard = plan.constraint;
  if (!hard || !bitmap || !validMasks(plan, frame, bounds)) return;
  const fields = support(frame, plan, hard);
  if (!fields) return;
  const { owned, allowed } = fields;
  const e = measureColumnHalo(mark, plan.modelMask, frame, p, owned);
  if (!e || !registeredTitleInk(bitmap, p.width, frame, owned, e)) return;
  return allowed;
}
export function titleText(v: string) {
  return (
    /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{6,24}$/u.test(
      v,
    ) &&
    /\p{Script=Han}/u.test(v) &&
    /[\p{Script=Katakana}\p{Script=Hiragana}]/u.test(v)
  );
}
function selectionMatches(frame: Rect, box: Rect, manual: Rect, p: MangaPage) {
  return (
    sameSoundFrame(reviewedSoundPixels(p, manual), box) &&
    frame.w * frame.h <= MAX_EDGE_TONE_PIXELS &&
    contains(box, frame)
  );
}
export function validMasks(plan: TitlePlan, frame: Rect, bounds: Rect) {
  const owner = plan.compositeMask.bounds;
  return (
    contains(bounds, plan.modelMask.bounds) &&
    owner.w >= 36 &&
    owner.h >= 3 * owner.w &&
    contains(frame, owner) &&
    contains(owner, plan.modelMask.bounds)
  );
}

// An oversized manual box can exclude the actual detection in ownership
// arbitration. Recover only its measured native stencil, never the box.
export function recover(
  plan: TitlePlan,
  measure: typeof Measure,
  options: Omit<Parameters<typeof Measure>[0], "featherPx">,
) {
  if (
    plan.modelMask !== plan.compositeMask ||
    plan.constraint !== null ||
    !plan.featherPx ||
    contains(options.sourceRect, plan.modelMask.bounds)
  )
    return;
  const registered = measure({ ...options, featherPx: plan.featherPx });
  if (!registered) return;
  return {
    usesTypographySegmentation: true,
    modelMask: registered.instance,
    compositeMask: registered.core,
    constraint: registered.featherEnvelope,
  };
}
