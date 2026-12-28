import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  hasNativeKoharuInk,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { PixelRect } from "./maskGeometry";
import type { SoundWindows } from "./ideogramSideCaption";
import {
  automaticDialogueSelection,
  originalQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { preserveCaptionBorder } from "./qwenCaptionBorder";

export type CaptionEdit = Pick<
  PaperSelection,
  | "bitmap"
  | "width"
  | "height"
  | "blockIds"
  | "workflowDialogueRunId"
  | "sourceEraseConstraintsByBlock"
  | "bubbleLayoutConstraintBlockIds"
  | "sharedInpaintGroupIdsByBlock"
  | "typographySegmentation"
> & {
  signal?: AbortSignal;
  maskContext: SoundWindows & {
    measuredPaper?: readonly { blockId: string; patch: InpaintingWindowMask }[];
    supplementalPaper?: readonly InpaintingWindowMask[];
  };
};
type Region = {
  block: TranslationBlock;
  word: PixelRect;
  frame: PixelRect;
  overlaps: (r: PixelRect) => boolean;
  inWord: (x: number, y: number) => boolean;
};

function alignedText(
  edit: CaptionEdit,
  word: PixelRect,
  d: ComicPageDetection,
) {
  const [l, t, r, b] = d.box,
    { x, y, w, h } = word;
  return (
    d.score >= 0.6 &&
    Math.max(
      Math.abs(l - x),
      Math.abs(t - y),
      Math.abs(r - x - w),
      Math.abs(b - y - h),
    ) <= 12 &&
    hasNativeKoharuInk(d, edit, word)
  );
}

function adjacentBalloon(edit: CaptionEdit, { overlaps, word }: Region) {
  const near = edit.typographySegmentation?.detections.filter(
    ({ box: [x, y, r, b], label }) =>
      label !== "panel" && overlaps({ x, y, w: r - x, h: b - y }),
  );
  if (near?.length !== 2) return;
  const balloon = near.find((d) => d.label === "bubble"),
    text = near.find((d) => d.label === "text");
  if (
    balloon?.mask &&
    balloon.score >= 0.8 &&
    text &&
    alignedText(edit, word, text)
  )
    return balloon;
}

function independentCaption(edit: CaptionEdit, { block }: Region) {
  const { id } = block;
  return (
    !block.bubbleLayout &&
    Boolean(block.sourceText.trim()) &&
    !edit.sourceEraseConstraintsByBlock?.[id] &&
    !edit.bubbleLayoutConstraintBlockIds?.includes(id) &&
    !edit.sharedInpaintGroupIdsByBlock?.[id]?.length
  );
}

function uprightFrame({ w, h }: PixelRect) {
  return w * h <= 100000 && w >= 50 && h >= 100 && h >= 1.25 * w;
}

function candidate(
  edit: CaptionEdit,
  index: number,
  region: Region | undefined,
) {
  if (
    !region ||
    !uprightFrame(region.frame) ||
    !independentCaption(edit, region)
  )
    return;
  const { id } = region.block;
  if (edit.typographySegmentation?.contextualText?.has(id)) return;
  const m = edit.maskContext,
    core = m.validationWindowMasks[m.validationBlockIds.indexOf(id)];
  if (!core) return;
  const balloon = adjacentBalloon(edit, region);
  if (balloon && isolated(edit, index, region))
    return { core, balloon, region };
}

function isolated(
  edit: CaptionEdit,
  index: number,
  { overlaps, block }: Region,
) {
  const context = edit.maskContext;
  const touches = (patch: InpaintingWindowMask) =>
    overlaps(patch.bounds) &&
    patch.data.some((on, i) =>
      Boolean(
        on &&
        readWindowMaskPixel(
          context.inpaintCompositeMasks[index],
          patch.bounds.x + (i % patch.bounds.w),
          patch.bounds.y + Math.floor(i / patch.bounds.w),
        ),
      ),
    );
  if (
    context.measuredPaper?.some(
      ({ patch, blockId }) => blockId === block.id || touches(patch),
    ) ||
    context.supplementalPaper?.some(touches)
  )
    return false;
  return !context.inpaintCompositeMasks.some(
    (m, i) => i !== index && overlaps(m.bounds),
  );
}

function eligiblePage(page: MangaPage) {
  return (
    !page.maskProvenance &&
    page.blocks.every(
      (b) => !b.inpaintExcluded && b.bubbleLayout?.origin !== "manual",
    ) &&
    originalQwenPage(page)
  );
}

// Sample the detector on both sides of the traced stroke. A drawn rule
// on the same side of the balloon is not evidence of a balloon contour.
function balloonBoundary(edit: CaptionEdit, balloon: ComicPageDetection) {
  return (x: number, y: number, side: number) => {
    const inside = (u: number) =>
      hasNativeKoharuInk(balloon, edit, { x: Math.round(u), y, w: 1, h: 1 });
    return inside(x + side * 10) && !inside(x - side * 10);
  };
}

// A caption has no balloon owner of its own. Its model window can include a
// neighbour's rim. Never use that extra area to supply or select text.
export function finishQwenCaptions(
  edit: CaptionEdit,
  page: MangaPage,
  source: Buffer,
  locate: (bounds: PixelRect) => Region | undefined,
) {
  if (!automaticDialogueSelection(page, edit)) return;
  const m = edit.maskContext;
  let checked = false;
  for (const [index, groups] of m.inpaintWindowGroupIds.entries()) {
    if (groups.length !== 1 || groups[0] !== "qwen-illustrated-caption")
      continue;
    const hard = m.inpaintWindowConstraints[index];
    if (
      !hard ||
      m.inpaintSpeechBubbleWindows[index] ||
      m.inpaintCompositeFeatherPx[index]
    )
      continue;
    edit.signal?.throwIfAborted();
    const composite = m.inpaintCompositeMasks[index];
    const match = candidate(edit, index, locate(composite.bounds));
    if (!match) continue;
    if (!checked) {
      if (!eligiblePage(page)) return;
      checked = true;
    }
    const { word, frame, inWord } = match.region;
    const [left, , right] = match.balloon.box;
    preserveCaptionBorder({
      source,
      bitmap: edit.bitmap,
      width: edit.width,
      core: match.core,
      model: m.inpaintWindowMasks[index],
      writable: (x, y) =>
        Boolean(
          m.pageMask[y * edit.width + x] &&
          readWindowMaskPixel(hard, x, y) &&
          readWindowMaskPixel(composite, x, y),
        ),
      word,
      frame,
      balloonCenter: (left + right) / 2,
      boundary: balloonBoundary(edit, match.balloon),
      inWord,
    });
  }
}
