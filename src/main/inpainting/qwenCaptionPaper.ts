import { recoverCaptionHighlight } from "./captionHighlight";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  hasNativeKoharuInk,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import {
  resolveBlockSourceBboxInPixels as sourceBox,
  rectsTouchOrOverlap,
  pointInRect,
  expandRect,
  type PixelRect,
} from "./maskGeometry";
import type { SoundWindows } from "./ideogramSideCaption";
import {
  automaticDialogueSelection,
  originalQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { restorePatternLines } from "./dialoguePatternLines";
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
  protectedMask?: Uint8Array;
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

/** Bind a model window to exactly one OCR region before reading its margin. */
function locate(page: MangaPage, area: PixelRect): Region | undefined {
  const overlaps = (r: PixelRect) => rectsTouchOrOverlap(area, r);
  const blocks = page.blocks.filter((b) => overlaps(sourceBox(b, page)));
  if (blocks.length !== 1) return;
  const block = blocks[0],
    word = sourceBox(block, page);
  const frame = expandRect(area, page.width, page.height, 10);
  const inWord = (x: number, y: number) => pointInRect({ x, y }, word);
  return { block, word, frame, overlaps, inWord };
}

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
    const match = candidate(edit, index, locate(page, composite.bounds));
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

// An unboxed caption can own a wider composite than the printed ink.
// Read only one registered lettering window from a fresh workflow.
function originalPrint(page: MangaPage, edit: CaptionEdit) {
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !edit.protectedMask?.some(Boolean) &&
    automaticDialogueSelection(page, edit)
  );
}

function locatePrintWindow(
  edit: CaptionEdit,
  page: MangaPage,
  area: PixelRect,
  i: number,
) {
  const region = locate(page, area);
  if (region && independentCaption(edit, region) && isolated(edit, i, region))
    return region;
}
function recoverHighlight(
  edit: CaptionEdit,
  page: MangaPage,
  source: Buffer,
  i: number,
) {
  const c = edit.maskContext,
    limit = c.inpaintWindowConstraints[i];
  if (!limit || c.inpaintSpeechBubbleWindows[i]) return;
  const region = locatePrintWindow(edit, page, limit.bounds, i);
  if (!region) return;
  const { block, word } = region;
  if (
    !c.inpaintWindowGroupIds[i].includes("qwen-caption-outline:" + block.id) ||
    !block.sourceFontFacePx ||
    !eligiblePage(page)
  )
    return;
  const seg = edit.typographySegmentation;
  if (
    !seg?.detections.some(
      (d) => d.label === "text" && alignedText(edit, word, d),
    )
  )
    return;
  recoverCaptionHighlight({
    source,
    result: edit.bitmap,
    width: edit.width,
    changed: c.pageMask,
    em: block.sourceFontFacePx,
    model: c.inpaintWindowMasks[i],
    composite: c.inpaintCompositeMasks[i],
    limit,
  });
}
export function finishPrintLines(
  edit: CaptionEdit,
  page: MangaPage,
  source: Buffer,
) {
  if (!originalPrint(page, edit)) return;
  const c = edit.maskContext;
  for (const [i, groups] of c.inpaintWindowGroupIds.entries()) {
    if (groups.length === 2 && groups.includes("qwen-illustrated-caption")) {
      edit.signal?.throwIfAborted();
      recoverHighlight(edit, page, source, i);
      continue;
    }
    if (groups.length !== 1 || groups[0] !== "qwen-printed-art") continue;
    edit.signal?.throwIfAborted();
    const edge = solidPrint(c, i);
    if (!edge) continue;
    const region = locatePrintWindow(edit, page, edge.bounds, i);
    if (!region) continue;
    if (!eligiblePage(page)) return;
    drawPrintLines(edit, source, region, c.inpaintWindowMasks[i], edge);
  }
}
function drawPrintLines(
  edit: CaptionEdit,
  source: Buffer,
  { block, word }: Region,
  selected: InpaintingWindowMask,
  boundary: InpaintingWindowMask,
) {
  const em = block.sourceFontFacePx,
    seg = edit.typographySegmentation;
  if (!em || em < 14 || em > 72 || !seg || seg.contextualText?.has(block.id))
    return;
  const {
    bitmap: result,
    width,
    height,
    maskContext: { pageMask: changed },
  } = edit;
  const text = seg.detections.find(
    (d) => d.label === "text" && alignedText(edit, word, d),
  );
  if (!text || !marginLoss(edit, source, boundary, selected)) return;
  restorePatternLines({
    em,
    width,
    height,
    source,
    result,
    selected,
    boundary,
    changed,
    clear: ({ x, y, w, h }) =>
      !seg.detections.some((d) => {
        if (d === text || d.label === "panel") return false;
        const [l, t, r, b] = d.box;
        return l < x + w && t < y + h && r > x && b > y;
      }),
  });
}
function solidPrint(c: CaptionEdit["maskContext"], i: number) {
  const edge = c.inpaintWindowConstraints[i];
  if (
    edge === c.inpaintCompositeMasks[i] &&
    !c.inpaintSpeechBubbleWindows[i] &&
    !c.inpaintCompositeFeatherPx[i]
  )
    return edge;
}
// Most of these windows are plain paper. Avoid allocating a search frame
// unless the actual model has lost dark ink outside the letter stencil.
function marginLoss(
  edit: CaptionEdit,
  source: Buffer,
  boundary: InpaintingWindowMask,
  selected: InpaintingWindowMask,
) {
  const { bounds: r, data } = boundary;
  if (data.length > 120000) return false;
  let lost = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w),
      at = y * edit.width + x;
    if (
      !edit.maskContext.pageMask[at] ||
      source[4 * at + 1] >= 150 ||
      edit.bitmap[4 * at + 1] < 185
    )
      continue;
    if (!readWindowMaskPixel(selected, x, y) && ++lost >= 44) return true;
  }
  return false;
}
