import { normalizeBboxTo1000, pixelsToBbox } from "../shared/bboxNormalization";
import { normalizedRegionToPixelRect } from "../shared/region";
import type { MangaPage } from "../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../shared/textTypes";

// Reading a reviewed effect uses a one-pixel minimum, before any
// round trip back to normalized coordinates.
export function reviewedSoundPixels(page: MangaPage, bbox: BBox) {
  return normalizedRegionToPixelRect(bbox, page, 1);
}

export function normalizedSourceFrame(
  page: MangaPage,
  block: TranslationBlock,
) {
  return normalizeBboxTo1000(block.bbox, page, block.bboxSpace);
}

export function sameSoundFrame(a: BBox, b: BBox) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}
// A drag can store the difference of two normalized pointer positions.
// Project both corners back exactly before accepting that representation.
export function matchesReviewedSoundCorners(
  page: MangaPage,
  selection: BBox,
  pixels: BBox,
) {
  const { x, y, w, h } = pixels;
  const start = pixelsToBbox(pixels, page.width, page.height);
  const end = pixelsToBbox(
    { x: 0, y: 0, w: x + w, h: y + h },
    page.width,
    page.height,
  );
  return sameSoundFrame(selection, {
    x: start.x,
    y: start.y,
    w: end.w - start.x,
    h: end.h - start.y,
  });
}

function exactAutomaticLayout(block: TranslationBlock) {
  return (
    block.autoFitText &&
    block.fontSizeIntent !== "manual" &&
    !block.layoutIntent &&
    !block.layoutIntentSuppressed &&
    !block.bubbleLayout &&
    block.bubbleLayoutPaddingRatio === undefined
  );
}
// Materializing a reviewed sound through the reading service writes the
// same normalized rectangle twice. Keep any subsequent user movement,
// including a fractional change too small to alter the rasterized crop.
export function matchesReviewedSoundFrame(
  page: MangaPage,
  block: TranslationBlock,
  approved: BBox,
) {
  if (
    block.textRole !== "sound" ||
    !exactAutomaticLayout(block) ||
    !block.renderBbox ||
    block.renderBboxSpace !== "normalized_1000" ||
    block.bboxSpace !== "normalized_1000" ||
    !sameSoundFrame(block.bbox, block.renderBbox)
  )
    return false;
  return matchesMaterializedSource(page, block, approved);
}

export function matchesMaterializedSource(
  page: MangaPage,
  block: TranslationBlock,
  approved: BBox,
) {
  const rect = reviewedSoundPixels(page, approved);
  return sameSoundFrame(block.bbox, normalizeBboxTo1000(rect, page, "pixels"));
}
