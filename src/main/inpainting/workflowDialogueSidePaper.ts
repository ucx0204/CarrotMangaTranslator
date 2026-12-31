import { matchBalloonRim } from "../bubbleLayout/balloonRim";
import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import { usesTypographyInpainting } from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { isBytePlane } from "../runtimeSupport/nativeWindows";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { finishDialogueContour, measuredPanelJoin } from "./dialogueContour";
import type {
  PatternPageInpaintingOptions,
  WorkflowDialogueColumn,
  WorkflowDialogueSide,
} from "./inpaintingTypes";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  resolveBlockSourceBboxInPixels,
  type PixelRect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { measureWorkflowSideInk, measureRimReading } from "./workflowSideInk";
import { interruptedSideRule, interruptedSidePanel } from "./workflowSideRule";

type Edit = {
  page: MangaPage;
  options: PatternPageInpaintingOptions;
  source: Buffer;
  bitmap: Buffer;
  pageMask: Uint8Array;
  erasedBlockIds: readonly string[];
  width: number;
  height: number;
};

function fullPass({ page, options }: Edit) {
  const ids = options.blockIds;
  return (
    options.blockId === undefined &&
    !options.excludedBlockIds?.length &&
    !!ids &&
    ids.length === page.blocks.length &&
    page.blocks.every(
      (b, i) =>
        b.id === ids[i] &&
        !b.inpaintExcluded &&
        b.textRole === "ordinary" &&
        b.bubbleLayout?.origin !== "manual",
    ) &&
    options.preserveExistingInpainting === true &&
    !options.protectedMask &&
    options.sourceEvidenceMode !== "required" &&
    usesTypographyInpainting(options.inpaintingEngine?.model)
  );
}

function unchangedReadings({ page }: Edit) {
  const steps = page.pageWorkflow?.steps;
  return (
    steps?.detect?.resumeKey === workflowStageKey(page, "detect") &&
    steps.ocr?.resumeKey === workflowStageKey(page, "ocr") &&
    steps.translate?.resumeKey === workflowStageKey(page, "translate") &&
    !steps.erase &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    untouchedReview(page.soundEffectReview)
  );
}

function untouchedReview(review: MangaPage["soundEffectReview"]) {
  return (
    review?.producer === "hayai-regions-v1" &&
    !review.regionOverrides.length &&
    !review.manualRegions.length &&
    !review.dismissedRegionIds?.length &&
    !review.resolvedRegions.length
  );
}

function matchesSize({
  width,
  height,
  page,
  pageMask,
  source,
  bitmap,
  options,
}: Edit) {
  const seg = options.typographySegmentation;
  return (
    page.width === width &&
    page.height === height &&
    pageMask.length === width * height &&
    source.length === 4 * pageMask.length &&
    bitmap.length === source.length &&
    seg?.imageWidth === width &&
    seg.imageHeight === height
  );
}

function detectorMask(
  edit: Edit,
  region: SoundEffectReviewRegion,
  side: PixelRect,
  bounds: PixelRect,
) {
  const candidates = edit.options.typographySegmentation?.detections.filter(
    (d) => {
      const [x, y, r, b] = d.box;
      return (
        d.label === "onomatopoeia" &&
        Math.abs(d.score - region.detectorConfidence) <= 1e-6 &&
        Math.abs(x - side.x) + Math.abs(r - side.x - side.w) < 0.32 * side.w &&
        Math.abs(y - side.y) + Math.abs(b - side.y - side.h) < 0.32 * side.h
      );
    },
  );
  if (candidates?.length !== 1) return;
  const native = nativeKoharuTextInstance(
    candidates[0],
    edit.page,
    "onomatopoeia",
  );
  return native && projectWindowMask(native, bounds);
}

function sideRegion(
  page: MangaPage,
  block: MangaPage["blocks"][number],
  id: string,
  rim?: RimReading,
) {
  const region = page.soundEffectReview?.regions.find((r) => r.id === id);
  if (rim) {
    if (!region && id === "rim-" + rim.query) return { block, rim };
    return;
  }
  if (region) return { region, block };
}

function acceptedRegion(
  { page, erasedBlockIds }: Edit,
  pair: WorkflowDialogueSide,
) {
  if (!erasedBlockIds.includes(pair.blockId)) return;
  const block = page.blocks.find((b) => b.id === pair.blockId);
  if (!block?.workflowOrigin) return;
  const proof = block.workflowOrigin.sideReading;
  if (
    !proof?.prefix ||
    proof.regionId !== pair.regionId ||
    !block.sourceText.startsWith(proof.prefix) ||
    block.workflowOrigin.geometryKey !== workflowRegionKey(page, block)
  )
    return;
  return sideRegion(page, block, pair.regionId, proof.rim);
}

function paint(o: Edit, b: PixelRect, ink: Uint8Array, paper: number) {
  const fill = paper >= 250 ? 255 : paper;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const idx = (b.y + Math.floor(i / b.w)) * o.width + b.x + (i % b.w);
    const pos = idx * 4;
    if (o.bitmap[pos + 1] === fill) continue;
    o.bitmap[pos] = o.bitmap[pos + 1] = o.bitmap[pos + 2] = fill;
    if (o.source[pos + 1] !== fill) o.pageMask[idx] = 1;
  }
}

function sidePrefix(block: MangaPage["blocks"][number]) {
  return block.workflowOrigin?.sideReading?.prefix;
}

function measureSide(
  o: Edit,
  region: SoundEffectReviewRegion,
  block: MangaPage["blocks"][number],
) {
  const { width, height, page } = o;
  const side = bboxToPixelRect(region.bbox, page);
  if (side.w * side.h > 32768) return;
  const bounds = expandRect(side, width, height, 3);
  if (bounds.w !== side.w + 6 || bounds.h !== side.h + 6) return;
  const instance = detectorMask(o, region, side, bounds);
  if (!instance) return;
  const gray = neutralCrop({ ...o, bitmap: o.source }, bounds);
  const done = neutralCrop(o, bounds);
  if (!gray || !done) return;
  const marks = measureWorkflowSideInk(
    { gray, bounds, instance },
    sidePrefix(block),
  );
  if (marks) return { done, gray, side, bounds, ...marks, join: undefined };
  const segmentation = o.options.typographySegmentation;
  if (!segmentation) return;
  const panel = interruptedSidePanel(
    { gray, bounds, instance },
    page,
    o.source,
    side,
  );
  if (!panel || done.some((v, i) => panel.scope[i] && v !== gray[i])) return;
  const join = measuredPanelJoin(
    {
      page,
      block,
      segmentation,
      readingBounds: side,
      owner: { bounds, data: panel.scope },
      original: o.source,
      result: o.bitmap,
      changed: o.pageMask,
    },
    panel.links,
  );
  if (join) return { done, gray, side, bounds, ...panel, join };
}

function verifiedRim(
  o: Edit,
  block: MangaPage["blocks"][number],
  rim: RimReading,
) {
  const segmentation = o.options.typographySegmentation;
  if (!segmentation) return;
  const body = matchBalloonRim(segmentation.detections, rim.box, o.page);
  if (!body) return;
  const word = resolveBlockSourceBboxInPixels(block, o.page);
  const [x, y, right, bottom] = body;
  // The detector may refine the main crop slightly before OCR. A nearby
  // but different body must not confer ownership of the margin.
  if (
    Math.abs(x - word.x) + Math.abs(right - word.x - word.w) > 0.35 * word.w ||
    Math.abs(y - word.y) + Math.abs(bottom - word.y - word.h) > 0.35 * word.h
  )
    return;
  const m = measureRimReading(o.source, o.width, o.height, rim);
  if (!m) return;
  const done = neutralCrop(o, m.bounds);
  if (done) return { ...m, done, join: undefined };
}

function restoreRule(o: Edit, c: NonNullable<ReturnType<typeof measureSide>>) {
  const gap = interruptedSideRule(c);
  if (!gap) return;
  const b = c.bounds;
  for (let y = gap.first; y <= gap.last; y++)
    for (const { x, shade } of gap.run) {
      const i = (b.y + y) * o.width + b.x + x;
      if (o.bitmap[4 * i + 1] - shade < 48) continue;
      o.bitmap.fill(shade, i * 4, i * 4 + 3);
      o.pageMask[i] = 1;
    }
}

function clean(
  o: Edit,
  { region, block, rim }: NonNullable<ReturnType<typeof acceptedRegion>>,
) {
  const measured = rim
    ? verifiedRim(o, block, rim)
    : measureSide(o, region, block);
  if (!measured) return false;
  const { done, gray, side, bounds, strokes, edit, paper } = measured;
  // A single model window may have already removed both readings. Preserve
  // its background, including any tone or texture recovered by the model.
  if (done.every((v, j) => !strokes[j] || Math.abs(v - paper) <= 36))
    return true;
  if (paper > 48 && paper < 249) return false;
  if (done.some((v, j) => edit[j] && Math.abs(v - gray[j]) > 8)) return false;
  paint(o, bounds, edit, paper);
  if (paper >= 249) restoreRule(o, measured);
  const segmentation = o.options.typographySegmentation;
  if (measured.join) measured.join();
  else if (paper >= 249 && segmentation)
    finishDialogueContour({
      page: o.page,
      block,
      segmentation,
      readingBounds: side,
      owner: { bounds, data: edit },
      original: o.source,
      result: o.bitmap,
      changed: o.pageMask,
    });
  return true;
}

function columnOwner(o: Edit, id: string, text: string, box: PixelRect) {
  const b = o.page.blocks.find((b) => b.id === id);
  const owner = o.options.sourceEraseConstraintsByBlock?.[id];
  if (
    !owner ||
    !b ||
    b.sourceText !== text ||
    !b.translatedText.trim() ||
    b.sourceDirection !== "vertical" ||
    b.workflowOrigin?.geometryKey !== workflowRegionKey(o.page, b) ||
    !o.options.workflowPrintBlockIds?.includes(id) ||
    !o.erasedBlockIds.includes(id)
  )
    return;
  return projectWindowMask(owner, box);
}

function sharedColumn(o: Edit, c: WorkflowDialogueColumn) {
  const { upperId, lowerId, bounds, gray } = c;
  const groups = o.options.sharedInpaintGroupIdsByBlock;
  if (!groups?.[upperId]?.some((g) => groups[lowerId]?.includes(g)))
    return false;
  const a = columnOwner(o, upperId, c.upperText, bounds);
  const b = columnOwner(o, lowerId, c.lowerText, bounds);
  return (
    a &&
    b &&
    gray.some((v, i) => v < 140 && a[i]) &&
    gray.some((v, i) => v < 140 && b[i]) &&
    gray.every((v, i) => v >= 248 || a[i] || b[i])
  );
}

function currentColumn(o: Edit, c: WorkflowDialogueColumn) {
  const { bounds, gray } = c;
  const { x, y, w, h } = bounds;
  const run = o.options.workflowDialogueRunId;
  return (
    run &&
    run === o.page.pageWorkflow?.runId &&
    isBytePlane(gray, bounds) &&
    gray.length <= 16_384 &&
    x + w <= o.width &&
    y + h <= o.height &&
    sharedColumn(o, c)
  );
}

// The detector split this column across two owners. Only clear strokes
// from the exact white-paper crop that both OCR reads confirmed.
function finishColumn(o: Edit, c: WorkflowDialogueColumn) {
  if (!currentColumn(o, c)) return;
  const { bounds, gray } = c;
  const original = neutralCrop({ bitmap: o.source, width: o.width }, bounds);
  const done = neutralCrop(o, bounds);
  if (
    !original ||
    !done ||
    gray.some((v, i) => v !== original[i] || done[i] < v - 8)
  )
    return;
  if (!done.some((v, i) => v < 180 && gray[i] < 180)) return;
  const strokes = gray.map((v) => Number(v < 180));
  const edit = dilateBinaryMaskDisk(strokes, bounds.w, bounds.h, 2);
  for (let i = 0; i < edit.length; i++)
    if (gray[i] >= 248 || done[i] >= 248) edit[i] = 0;
  paint(o, bounds, edit, 255);
}

function completeSides(o: Edit, pairs: readonly WorkflowDialogueSide[]) {
  const completed: WorkflowDialogueSide[] = [];
  for (const pair of pairs) {
    const region = acceptedRegion(o, pair);
    if (region && clean(o, region)) completed.push(pair);
  }
  if (completed.length) return completed;
}

// Called only after measuring the model result. A detached stroke never
// counts as evidence that the original dialogue mask was erased.
export function finishWorkflowSides(o: Edit) {
  const { workflowDialogueSides: pairs, workflowDialogueColumn: column } =
    o.options;
  if (!pairs?.length && !column) return;
  if (!fullPass(o) || !matchesSize(o) || !unchangedReadings(o)) return;
  if (!pairs?.length) {
    if (column) finishColumn(o, column);
    return;
  }
  if (pairs.length <= 2) return completeSides(o, pairs);
}
