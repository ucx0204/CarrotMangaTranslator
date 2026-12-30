import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import { measureCaptionBand } from "./workflowCaptionBand";
import {
  preservesCaptionSpacing,
  captionDisplayArea,
  captionGeometry,
} from "./workflowCaptionGeometry";

// Short loud asides can be printed diagonally between a balloon and a
// character. Their bounding box includes the art at one of the corners.
function shortExclamation(block: TranslationBlock) {
  const text = /^([가-힣]{1,3}(?: [가-힣]{1,3})?)([!?]{2,3})$/u.exec(
    block.translatedText,
  );
  if (!text || !block.sourceText.trimEnd().endsWith(text[2])) return false;
  const count = text[1].replace(" ", "").length;
  return (
    count >= 2 &&
    count <= 4 &&
    block.sourceDirection === "vertical" &&
    block.workflowOrigin?.fontApplied &&
    block.fontSizePx === block.workflowOrigin.initialFontSize &&
    Number(block.sourceFontSizeConfidence) >= 0.65
  );
}

export function planCaptionInset(page: MangaPage, block: TranslationBlock) {
  if (
    !shortExclamation(block) ||
    page.maskProvenance !== "actual-mask" ||
    !page.inpaintMaskPath
  )
    return;
  const target = captionGeometry(page, block);
  if (!target) return;
  const { box, face } = target;
  if (
    box.w < 1.5 * face ||
    box.w > 2.5 * face ||
    box.h < 1.5 * box.w ||
    box.h > 3 * box.w
  )
    return;
  // Two Korean rows at the source face height plus interlinear space.
  const h = Math.round(Math.min(box.h * 0.7, 2.5 * face));
  const guard = Math.max(3, Math.ceil(0.1 * face));
  const x = Math.floor(box.x - 0.8 * box.w),
    y = Math.floor(box.y + (box.h - h) / 2) - guard;
  const width = Math.ceil(2.6 * box.w),
    height = h + 2 * guard;
  if (!captionDisplayArea(page, block, { x, y, w: width, h: height })) return;
  return { box, guard, sample: { x, y, width, height } };
}

type Plan = NonNullable<ReturnType<typeof planCaptionInset>>;

function columnInk(pixels: Buffer, col: number, width: number) {
  let clear = true,
    ink = 0;
  for (let i = 4 * col; i < pixels.length; i += 4 * width) {
    if (pixels[i + 3] !== 255) return;
    const lo = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const hi = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (lo < 239 || hi - lo > 8) clear = false;
    if (hi <= 125) ink++;
  }
  return { clear, ink };
}

// Only use a single clear strip. Ink must intrude into the old box, and
// surround both sides of the new one. A blank margin or dust isn't enough.
function clearStrip({ sample, guard, box }: Plan, pixels: Buffer) {
  const { width, height } = sample;
  if (pixels.length !== 4 * width * height) return;
  let start = 0,
    ink = 0,
    intrusion = 0,
    left = 0;
  let strip: BBox | undefined;
  for (let col = 0; col < width; col++) {
    const column = columnInk(pixels, col, width);
    if (!column) return;
    if (column.clear) continue;
    const x = col + sample.x;
    const w = col - start - 2 * guard;
    if (w >= 0.8 * box.w) {
      if (strip) return;
      left = ink;
      strip = {
        x: x - w - guard,
        y: sample.y + guard,
        w,
        h: height - 2 * guard,
      };
    }
    ink += column.ink;
    if (x >= box.x && x < box.x + box.w) intrusion += column.ink;
    start = col + 1;
  }
  if (strip && Math.min(left, ink - left, intrusion) >= height) return strip;
}

function nearby(a: BBox, b: BBox) {
  const shift = Math.abs(a.x - b.x + (a.w - b.w) / 2);
  return (
    shift >= 0.2 * a.w &&
    shift <= 0.5 * a.w &&
    b.w <= 1.1 * a.w &&
    b.h >= b.w &&
    b.h <= 1.5 * b.w
  );
}

export function measureCaptionInset(
  page: MangaPage,
  block: TranslationBlock,
  image: Electron.NativeImage,
  margin?: AsidePlan | "band",
) {
  if (margin === "band") return measureCaptionBand(page, block, image);
  if (margin) return measurePrintedAside(page, block, margin, image);
  const plan = planCaptionInset(page, block);
  if (!plan) return;
  const strip = clearStrip(plan, image.crop(plan.sample).toBitmap());
  if (!strip || !nearby(plan.box, strip)) return;
  const renderBbox = captionDisplayArea(page, block, strip);
  if (renderBbox)
    return { renderBbox, renderBboxSpace: "normalized_1000" as const };
}

function shortColumn(box: BBox) {
  return (
    box.w >= 24 && box.h >= 1.5 * box.w && box.h <= 4 * box.w && box.h <= 640
  );
}

// An aside can start at the very edge of a balloon and continue outside.
// Require the two source boxes to be stacked, and the proposed layout to
// have been pulled substantially toward the other speaker.
export function printedAside(
  page: MangaPage,
  b: TranslationBlock,
  box: BBox,
  main: BBox,
  prior: BBox,
  previous: BubbleLayoutBlockPatch,
) {
  const below = box.y >= main.y + main.h;
  const distance = below ? box.y - main.y - main.h : main.y - box.y - box.h;
  const drift = box.y + box.h / 2 - prior.y - prior.h / 2;
  if (
    distance < 0 ||
    distance > 0.3 * box.h ||
    box.x >= main.x + main.w ||
    main.x >= box.x + box.w ||
    (below ? drift : -drift) < 0.3 * box.h ||
    !shortColumn(box) ||
    !asideSource(page, b)
  )
    return;
  const x = Math.ceil(box.x),
    y = Math.ceil(box.y);
  const width = Math.floor(box.x + box.w) - x,
    height = Math.floor(box.y + box.h) - y;
  if (!captionDisplayArea(page, b, { x, y, w: width, h: height })) return;
  // This contour was proposed by the detector but never saved. Preserve
  // the shared erasure metadata without requesting a saved-layout reset.
  const priorPatch = { ...previous };
  delete priorPatch.bubbleLayout;
  return {
    block: b,
    previous: priorPatch,
    margin: { below, sample: { x, y, width, height } },
  };
}

function asideSource(page: MangaPage, b: TranslationBlock) {
  return (
    page.maskProvenance === "actual-mask" &&
    !!page.inpaintMaskPath &&
    b.workflowOrigin?.fontApplied &&
    b.workflowOrigin.initialFontSize === b.fontSizePx &&
    b.textDisplayMode === "translation-only" &&
    Number(b.sourceFontSizeConfidence) >= 0.65 &&
    Number(b.sourceFontFacePx) >= 12 &&
    preservesCaptionSpacing(b) &&
    /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,6}(?:\.{3}|…)$/u.test(
      b.sourceText,
    ) &&
    /^[가-힣] ?[가-힣](?: ?[가-힣])?(?:\.{3}|…)$/u.test(b.translatedText)
  );
}
type AsidePlan = NonNullable<ReturnType<typeof printedAside>>["margin"];

// Count full-width clean rows from the outside edge. A dark separator
// must cross the original box and meet the outer paper, without a tint.
function openRows({ below, sample }: AsidePlan, pixels: Buffer) {
  const { width, height } = sample;
  if (pixels.length !== 4 * width * height) return;
  let outside = height,
    ink = 0,
    first = width,
    last = -1;
  for (let step = 0; step < height; step++) {
    const y = below ? height - step - 1 : step;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x),
        a = pixels[i],
        b = pixels[i + 1],
        c = pixels[i + 2];
      if (pixels[i + 3] !== 255) return;
      const hi = Math.max(a, b, c),
        lo = Math.min(a, b, c);
      if (lo < 239 || hi - lo > 8) outside = Math.min(outside, step);
      if (hi <= 125 && step - outside < width * 0.25) {
        first = Math.min(first, x);
        last = Math.max(last, x);
        ink++;
      }
    }
  }
  if (outside >= 0.42 * height && reachesMargin(width, ink, first, last))
    return outside;
}
function reachesMargin(
  width: number,
  ink: number,
  first: number,
  last: number,
) {
  return (
    ink >= 0.3 * width &&
    last - first >= 0.15 * width &&
    (first === 0 || last === width - 1)
  );
}
function measurePrintedAside(
  page: MangaPage,
  b: TranslationBlock,
  plan: AsidePlan,
  image: Electron.NativeImage,
) {
  if (!asideSource(page, b)) return;
  const { below, sample } = plan,
    { x, y, width, height } = sample;
  const clean = openRows(plan, image.crop(sample).toBitmap());
  if (!clean) return;
  const face = Number(b.sourceFontFacePx),
    guard = Math.max(3, Math.ceil(0.13 * face));
  const w = width - 2 * guard,
    h = clean - 2 * guard;
  if (w < 2.6 * face || h < 3 * face || w > 4 * face) return;
  const renderBbox = captionDisplayArea(page, b, {
    x: x + guard,
    y: y + (below ? height - clean : 0) + guard,
    w,
    h,
  });
  if (renderBbox)
    return {
      renderBbox,
      renderBboxSpace: "normalized_1000" as const,
    };
}
