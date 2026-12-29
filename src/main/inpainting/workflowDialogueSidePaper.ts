import { usesTypographyInpainting } from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { finishDialogueContour } from "./dialogueContour";
import type {
  PatternPageInpaintingOptions,
  WorkflowDialogueSide,
} from "./inpaintingTypes";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import { bboxToPixelRect, expandRect, type PixelRect } from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { measureWorkflowSideInk } from "./workflowSideInk";
import { interruptedSideRule } from "./workflowSideRule";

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
  const region = page.soundEffectReview?.regions.find(
    (r) => r.id === pair.regionId,
  );
  if (region) return { region, block };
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

function measureSide(o: Edit, region: SoundEffectReviewRegion) {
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
  const marks = measureWorkflowSideInk({ gray, bounds, instance });
  if (marks) return { done, gray, side, bounds, ...marks };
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
  { region, block }: NonNullable<ReturnType<typeof acceptedRegion>>,
) {
  const measured = measureSide(o, region);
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
  if (paper >= 249 && segmentation)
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

// Called only after measuring the model result. A detached stroke never
// counts as evidence that the original dialogue mask was erased.
export function finishWorkflowSides(o: Edit) {
  const pairs = o.options.workflowDialogueSides;
  if (
    !pairs?.length ||
    pairs.length > 2 ||
    !fullPass(o) ||
    !matchesSize(o) ||
    !unchangedReadings(o)
  )
    return;
  const completed: WorkflowDialogueSide[] = [];
  for (const pair of pairs) {
    const region = acceptedRegion(o, pair);
    if (region && clean(o, region)) completed.push(pair);
  }
  if (completed.length) return completed;
}
