import { normalizedSourceFrame } from "../ideogramReviewedSound";
import type { MangaPage } from "../../shared/libraryTypes";
import { usesRegionInpainting } from "../../shared/inpaintingSettingsTypes";
import type {
  InpaintingEngine,
  InpaintingWindowMask as Mask,
} from "./inpaintingEngine";
import type { PatternMaskContext } from "./patternMaskContext";
import {
  unchangedSoundSelection,
  usesReviewedSoundFrame,
} from "../pipeline/ideogramLetteringFrame";
import {
  contains,
  freeTitleArea,
  type TitleInput,
} from "./ideogramReviewedTitle";
import { isIllustratedTitleGroup } from "./qwenIllustratedPlate";
import { largeIllustratedWindow } from "./qwenTextArtwork";
import { completeIsolatedStroke } from "./qwenHorizontalMarks";
import type { ManualSoundEdit } from "./ideogramManualColumn";
import { separateSelection } from "./ideogramTintedBand";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  resolvePatternWindowMarginPx,
  mergeRects,
  type PixelRect,
} from "./maskGeometry";

export function resolvePatternInpaintWindows(
  windows: PixelRect[],
  engine: InpaintingEngine,
  options: { preserveBlockOwnership?: boolean } = {},
): PixelRect[] {
  if (
    (engine.model === "codex" && options.preserveBlockOwnership) ||
    (usesRegionInpainting(engine.model) &&
      (engine.backend === "metal-native" || options.preserveBlockOwnership))
  ) {
    return windows.map((window) => ({ ...window }));
  }
  return mergeRects(windows);
}

type Edit = Omit<TitleInput, "page" | "height"> & {
  protectedMask?: Uint8Array;
  sourceEvidenceMode?: "required" | "disabled";
  workflowDialogueRunId?: string;
  preserveExistingInpainting?: boolean;
  toneReference?: { page: MangaPage };
  inputImagePath?: string;
  engine?: InpaintingEngine;
  width: number;
  height?: number;
};

function originalSelection(o: Edit, page: MangaPage) {
  return (
    !o.blockId &&
    o.blockIds?.length === 1 &&
    !o.excludedBlockIds?.length &&
    !o.workflowDialogueRunId &&
    o.sourceEvidenceMode !== "required" &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance
  );
}
function reviewed(page: MangaPage, b: MangaPage["blocks"][number]) {
  return (
    b.textRole === "sound" &&
    !!b.sourceText.trim() &&
    !b.workflowOrigin &&
    !b.generatedLettering &&
    !b.bubbleLayout &&
    !b.inpaintExcluded &&
    (unchangedSoundSelection(page, b) || usesReviewedSoundFrame(page, b))
  );
}
function singlePrint(c: PatternMaskContext, expected: string) {
  const ids = c.inpaintWindowGroupIds[0];
  return (
    c.inpaintWindows.length === 1 &&
    c.validationBlockIds.length === 1 &&
    c.validationWindowMasks.length === 1 &&
    c.inpaintWindowConstraints.length === 1 &&
    c.inpaintWindowMasks.length === 1 &&
    c.inpaintCompositeMasks.length === 1 &&
    !c.inpaintSpeechBubbleWindows[0] &&
    !c.inpaintCompositeFeatherPx[0] &&
    ids?.length === 1 &&
    isIllustratedTitleGroup(ids) === expected
  );
}
function covered(m: Mask, by: Mask, width: number, protectedMask?: Uint8Array) {
  const r = m.bounds;
  const b = by.bounds;
  if (!contains(b, r)) return false;
  return m.data.every((v, i) => {
    if (!v) return true;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    return (
      !!by.data[(y - b.y) * b.w + x - b.x] && !protectedMask?.[y * width + x]
    );
  });
}

function touchesOtherBlock(
  page: MangaPage,
  b: MangaPage["blocks"][number],
  owner: Mask,
) {
  return page.blocks.some(
    (t) =>
      t !== b &&
      rectsTouchOrOverlap(
        owner.bounds,
        bboxToPixelRect(normalizedSourceFrame(page, t), page),
      ),
  );
}

function isolatedSound(
  o: Edit,
  c: PatternMaskContext,
  page: MangaPage,
  b: MangaPage["blocks"][number],
) {
  const owner = c.inpaintCompositeMasks[0];
  return (
    freeTitleArea({ ...o, page, height: page.height }) &&
    c.inpaintWindowConstraints[0] === owner &&
    !touchesOtherBlock(page, b, owner)
  );
}

function approvedSoundBlock(
  o: Edit,
  c: PatternMaskContext,
  page: MangaPage,
  lettering: boolean,
) {
  if (
    page.width !== o.width ||
    page.height !== o.height ||
    !originalSelection(o, page)
  )
    return;
  const b = page.blocks.find(
    (t) => t.id === o.blockIds?.[0] && t.id === c.validationBlockIds[0],
  );
  if (!b || !reviewed(page, b)) return;
  const kind = lettering
    ? "lettering"
    : "sound:" + b.sourceText.normalize("NFKC").trim();
  if (singlePrint(c, kind) && isolatedSound(o, c, page, b)) return b;
}

export function reviewedSoundSelection(
  o: Edit,
  c: PatternMaskContext,
  page: MangaPage,
) {
  const b = approvedSoundBlock(o, c, page, true);
  if (!b) return;
  const owner = c.inpaintCompositeMasks[0],
    ink = c.inpaintWindowMasks[0];
  if (
    contains(bboxToPixelRect(b.bbox, page, "center"), ink.bounds) &&
    covered(ink, owner, page.width) &&
    covered(owner, c.validationWindowMasks[0], page.width, o.protectedMask)
  )
    return b;
}

type StrokeInput = Edit & {
  bitmap: Buffer;
  page: MangaPage;
  measureQwenBrush?: boolean;
  hasProtectedMask?: boolean;
  collectSourceGlyphEvidence?: boolean;
};

function originalStroke(c: PatternMaskContext, o: StrokeInput) {
  return (
    o.measureQwenBrush &&
    o.page.soundEffectReview &&
    !o.hasProtectedMask &&
    !o.protectedMask &&
    !o.collectSourceGlyphEvidence &&
    !c.sourceGlyphEvidence.length &&
    !c.usesKoharuTypographyComposite &&
    o.typographySegmentation?.imageWidth === o.width &&
    o.typographySegmentation.imageHeight === o.height
  );
}

// Once unselected neighbours have been excluded, only the model's view may
// be missing a stroke inside the existing composite. Keep all write limits
// and the page's original validation target unchanged.
export function completeReviewedStroke(c: PatternMaskContext, o: StrokeInput) {
  if (!originalStroke(c, o)) return;
  const { page } = o;
  const block = approvedSoundBlock(o, c, page, false);
  if (!block || block.sourceDirection !== "horizontal" || block.rotationDeg)
    return;
  const frame = bboxToPixelRect(block.bbox, page, "center");
  const model = c.inpaintWindowMasks[0],
    validation = c.validationWindowMasks[0];
  if (
    !contains(model.bounds, frame) ||
    !covered(model, validation, page.width) ||
    !covered(validation, model, page.width)
  )
    return;
  const complete = completeIsolatedStroke(
    o.bitmap,
    {
      width: page.width,
      height: page.height,
      block,
      segmentation: o.typographySegmentation,
    },
    frame,
    model,
    c.inpaintCompositeMasks[0],
  );
  if (complete) c.inpaintWindowMasks[0] = complete;
}

function titleSource(o: Edit, page: MangaPage) {
  // Previously translated pages use the working bitmap. Never substitute the
  // original scan over a previous edit or opt a retouch into automatic mode.
  if (page.inpaintedImagePath)
    return (
      !!page.inpaintMaskPath &&
      page.maskProvenance === "actual-mask" &&
      o.inputImagePath === page.inpaintedImagePath
    );
  return (
    o.inputImagePath === page.imagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance
  );
}

function titleSelection(o: Edit, page: MangaPage) {
  return (
    page.width === o.width &&
    page.height === o.height &&
    !o.blockId &&
    !o.workflowDialogueRunId &&
    !o.excludedBlockIds?.length &&
    !o.protectedMask &&
    o.sourceEvidenceMode !== "required" &&
    freeTitleArea({ ...o, page, height: page.height }) &&
    titleSource(o, page)
  );
}

function fallbackRegion(c: PatternMaskContext, i: number) {
  const mask = c.inpaintWindowMasks[i];
  if (
    c.inpaintWindowGroupIds[i]?.length !== 0 ||
    c.inpaintWindowConstraints[i] ||
    c.inpaintSpeechBubbleWindows[i] ||
    !c.inpaintCompositeFeatherPx[i] ||
    !mask ||
    mask !== c.inpaintCompositeMasks[i] ||
    mask !== c.validationWindowMasks[i]
  )
    return;
  return mask;
}

function largeTitleText(page: MangaPage, b: MangaPage["blocks"][number]) {
  const box = bboxToPixelRect(b.bbox, page);
  const letters = b.sourceText.normalize("NFKC").match(/[\p{L}\p{N}]/gu);
  return (
    Math.min(box.w, box.h) >= 200 &&
    Math.max(box.w, box.h) >= 360 &&
    (letters?.length ?? 0) >= 12
  );
}

function titleOverDrawing(
  page: MangaPage,
  bitmap: Buffer,
  c: PatternMaskContext,
  i: number,
) {
  const mask = fallbackRegion(c, i);
  if (!mask) return false;
  const block = page.blocks.find((b) => b.id === c.validationBlockIds[i]);
  return (
    block &&
    !block.rotationDeg &&
    reviewed(page, block) &&
    largeTitleText(page, block) &&
    !touchesOtherBlock(page, block, mask) &&
    largeIllustratedWindow(bitmap, page.width, page.height, mask, true)
  );
}

function reviewedTitlePage(o: Edit) {
  const page = o.toneReference?.page;
  if (
    o.engine?.model === "qwen-image-2.1" &&
    page?.soundEffectReview &&
    o.preserveExistingInpainting &&
    titleSelection(o, page)
  )
    return page;
}

// A dense fallback hides the whole illustration from the model. Select
// the reference per approved window, retaining every existing peer hint,
// composite mask, validation boundary and processing order.
export function reviewedTitleReference(
  o: Edit & { bitmap: Buffer },
  c: PatternMaskContext,
) {
  const page = reviewedTitlePage(o);
  if (
    !page ||
    !o.blockIds?.length ||
    c.inpaintWindows.length !== c.validationBlockIds.length
  )
    return;
  const selected = new Set(o.blockIds);
  let hints: ReturnType<typeof isIllustratedTitleGroup>[] | undefined;
  for (const [i, id] of c.validationBlockIds.entries()) {
    if (selected.has(id) && titleOverDrawing(page, o.bitmap, c, i)) {
      hints ??= c.inpaintWindowGroupIds.map(isIllustratedTitleGroup);
      hints[i] = true;
    }
  }
  if (hints) return { illustratedTitleWindows: hints };
}

// A large handwritten effect can share the ordinary illustration sampler.
// Only a reviewed, single selection can authorize a second view of its ink.
export function reviewedSoundRetry(o: Edit, c: PatternMaskContext) {
  const page = o.toneReference?.page;
  if (
    o.engine?.model === "qwen-image-2.1" &&
    page &&
    o.preserveExistingInpainting === true &&
    o.inputImagePath === page.imagePath &&
    reviewedSoundSelection(o, c, page)
  )
    return { verifySoundLettering: true as const };
}

// A reviewed manual addition can leave analysis idle even after OCR. Require
// the original detection and OCR receipts and an isolated, unedited selection.
export function reviewedCaptionWindow(
  edit: ManualSoundEdit,
  block: MangaPage["blocks"][number],
  box: PixelRect | undefined,
) {
  const { page } = edit;
  if (
    !box ||
    !page.soundEffectReview ||
    page.inpaintedImagePath ||
    page.inpaintMaskPath ||
    page.maskProvenance
  )
    return false;
  return separateSelection(
    edit,
    { box, block },
    { bboxToPixelRect, rectsTouchOrOverlap },
  );
}

export function croppedPatternWindow(
  page: MangaPage,
  block: MangaPage["blocks"][number],
  bounds: PixelRect,
) {
  const bbox = normalizedSourceFrame(page, {
    ...block,
    bbox: bounds,
    bboxSpace: "pixels",
  });
  return expandRect(
    bounds,
    page.width,
    page.height,
    resolvePatternWindowMarginPx({ ...block, bbox }, page),
  );
}
