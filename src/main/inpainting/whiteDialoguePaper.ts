import type { MangaPage } from "../../shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { readWindowMaskPixel } from "./koharuTypographyMask";
import type { PixelRect } from "./maskGeometry";
import { measureFlatDialoguePaper } from "./flatDialoguePaper";
import { originalPrintShape } from "./workflowPrintDetail";

function whiteSurround(
  bitmap: Buffer,
  width: number,
  word: PixelRect,
  margin: number,
  paper: Uint8Array,
) {
  let total = 0,
    clean = 0;
  const { x, y, w, h } = word;
  for (let dy = -margin; dy < h + margin; dy++) {
    for (let dx = -margin; dx < w + margin; dx++) {
      if (dx >= -1 && dx < w + 1 && dy >= -1 && dy < h + 1) continue;
      const p = 4 * ((y + dy) * width + x + dx);
      if (bitmap[p + 3] !== 255) return false;
      total++;
      if (
        Math.abs(bitmap[p] - paper[0]) <= 6 &&
        Math.abs(bitmap[p + 1] - paper[1]) <= 6 &&
        Math.abs(bitmap[p + 2] - paper[2]) <= 6
      )
        clean++;
    }
  }
  return clean >= 0.975 * total;
}

// Compression can introduce small channel differences on otherwise black
// text. The estimate must still be neutral and agree with independent paper
// outside the reading. No new ownership is inferred from that colour.
export function measureWhiteDialoguePaper(
  bitmap: Buffer,
  width: number,
  height: number,
  word: PixelRect,
  bounds: PixelRect,
) {
  const margin = Math.min(8, Math.max(4, Math.round(height * 0.005)));
  const { x, y, w, h } = word;
  if (
    x < margin ||
    y < margin ||
    x + w + margin > width ||
    y + h + margin > height
  )
    return;
  const patch = measureFlatDialoguePaper(bitmap, width, bounds, word, 18);
  if (!patch) return;
  const { pixels } = patch;
  const low = Math.min(...pixels);
  if (
    low < 251 ||
    Math.max(...pixels) - low > 2 ||
    !whiteSurround(bitmap, width, word, margin, pixels)
  )
    return;
  return patch;
}

export type WhiteDialogueReading = {
  pageMask: Uint8Array;
  owner: InpaintingWindowMask;
  core: InpaintingWindowMask;
  constraint: InpaintingWindowMask;
  composite: InpaintingWindowMask;
  model: InpaintingWindowMask;
};

function samePixel(a: Buffer, b: Buffer, p: number) {
  return a[p] === b[p] && a[p + 1] === b[p + 1] && a[p + 2] === b[p + 2];
}

function neutralResult(image: Buffer, p: number) {
  const lo = Math.min(image[p], image[p + 1], image[p + 2]);
  return (
    image[p + 3] === 255 &&
    lo >= 100 &&
    Math.max(image[p], image[p + 1], image[p + 2]) - lo <= 12
  );
}

// Require both a surviving grey ink trace and a newly darkened shoulder.
// An intact stroke or a slight overall exposure shift cannot qualify alone.
function likelyResidue(
  source: Buffer,
  result: Buffer,
  word: PixelRect,
  width: number,
) {
  let changed = 0,
    ink = 0,
    bright = 0,
    cleared = 0,
    residue = 0,
    darkened = 0;
  for (let y = word.y; y < word.y + word.h; y++) {
    let p = 4 * (y * width + word.x);
    for (let x = 0; x < word.w; x++, p += 4) {
      if (!neutralResult(result, p)) return false;
      if (samePixel(source, result, p)) continue;
      const low = source[p + 1] < 150,
        high = result[p + 1] >= 249;
      changed++;
      ink += Number(low);
      bright += Number(high);
      cleared += Number(low && high);
      residue += Number(low && result[p + 1] < 247);
      darkened += Number(source[p + 1] - result[p + 1] > 8);
    }
  }
  return (
    ink >= 40 &&
    cleared >= 0.9 * ink &&
    bright >= 0.9 * changed &&
    residue >= 4 &&
    darkened >= 4
  );
}

function ownsPixel(m: WhiteDialogueReading, x: number, y: number) {
  return (
    readWindowMaskPixel(m.owner, x, y) &&
    readWindowMaskPixel(m.core, x, y) &&
    readWindowMaskPixel(m.constraint, x, y) &&
    readWindowMaskPixel(m.composite, x, y)
  );
}

function nearSelectedInk(
  source: Buffer,
  width: number,
  word: PixelRect,
  m: WhiteDialogueReading,
  x: number,
  y: number,
) {
  for (
    let v = Math.max(word.y, y - 4);
    v <= Math.min(word.y + word.h - 1, y + 4);
    v++
  )
    for (
      let u = Math.max(word.x, x - 4);
      u <= Math.min(word.x + word.w - 1, x + 4);
      u++
    ) {
      if (
        (x - u) ** 2 + (y - v) ** 2 > 16 ||
        source[4 * (v * width + u) + 1] >= 155
      )
        continue;
      if (readWindowMaskPixel(m.model, u, v) && ownsPixel(m, u, v)) return true;
    }
  return false;
}

// A moved box can still have the same detector and mask. Recheck the
// original region before trusting any candidate colour.
export function measureWhiteDialogueResidue(
  source: Buffer,
  result: Buffer,
  page: MangaPage,
  block: TranslationBlock,
  word: PixelRect,
  frame: PixelRect,
) {
  const { width, height } = page;
  if (
    frame.w * frame.h > 100_000 ||
    !likelyResidue(source, result, word, width) ||
    !registeredPaperKey(page, block)
  )
    return;
  return measureWhiteDialoguePaper(source, width, height, word, frame);
}

export function selectWhiteDialogueResidue(
  source: Buffer,
  result: Buffer,
  width: number,
  word: PixelRect,
  m: WhiteDialogueReading,
  patch: NonNullable<ReturnType<typeof measureWhiteDialoguePaper>>,
  protectedByPeer: (x: number, y: number) => boolean,
) {
  // Reuse the measured mask and commit only if every remaining mark is owned.
  const { data, bounds } = patch;
  data.fill(0);
  for (let y = word.y; y < word.y + word.h; y++)
    for (let x = word.x; x < word.x + word.w; x++) {
      const i = y * width + x,
        p = 4 * i;
      if (result[p + 1] >= patch.pixels[1] - 2 || samePixel(source, result, p))
        continue;
      if (!m.pageMask[i] || !ownsPixel(m, x, y) || protectedByPeer(x, y))
        return false;
      if (!nearSelectedInk(source, width, word, m, x, y)) return false;
      data[(y - bounds.y) * bounds.w + x - bounds.x] = 1;
    }
  return true;
}
export function registeredPaperKey(page: MangaPage, block: TranslationBlock) {
  const key = block.workflowOrigin?.geometryKey;
  return key && key === workflowRegionKey(page, block) ? key : undefined;
}
export function redetectedPage(page: MangaPage) {
  const detect = page.pageWorkflow?.steps.detect;
  return (
    detect?.status === "completed" &&
    detect.inputKey !== detect.outputKey &&
    (detect.resumeKey ?? detect.outputKey) === workflowStageKey(page, "detect")
  );
}

// A previous receipt alone cannot prove the eraser succeeded. Even one
// dark pixel in the current source box routes it through normal erasure.
function white(
  working: { bitmap: Buffer; width: number; height: number },
  { x, y, w, h }: PixelRect,
) {
  const { width, bitmap } = working;
  if (
    w * h < 24 ||
    w * h > 640000 ||
    x < 0 ||
    y < 0 ||
    x + w > width ||
    y + h > working.height
  )
    return false;
  for (let j = y; j < y + h; j++) {
    let k = 4 * (j * width + x);
    for (let i = 0; i < w; i++, k += 4)
      if (
        bitmap[k + 3] !== 255 ||
        Math.min(bitmap[k], bitmap[k + 1], bitmap[k + 2]) < 235
      )
        return false;
  }
  return true;
}

function automatic(b: TranslationBlock) {
  return (
    b.textRole === "ordinary" &&
    originalPrintShape(b) &&
    b.bubbleLayout?.origin !== "manual" &&
    b.workflowOrigin?.printEvidence !== "pending"
  );
}

export function wasCleared(
  page: MangaPage,
  b: TranslationBlock,
  prior: ReadonlySet<string>,
  working: { bitmap: Buffer; width: number; height: number },
  bounds: PixelRect,
) {
  if (!automatic(b)) return false;
  const key = registeredPaperKey(page, b);
  if (!key || !prior.has(key)) return false;
  // A newly noticed mark may already be inside a previously cleared OCR
  // crop. The blank check must cover the entire mark, including its tip.
  const proof = b.workflowOrigin?.printEvidence;
  if (typeof proof === "object") {
    const [x, y, r, bottom] = proof.clippedInk;
    if (
      x < bounds.x ||
      y < bounds.y ||
      r > bounds.x + bounds.w ||
      bottom > bounds.y + bounds.h ||
      r <= x ||
      bottom <= y
    )
      return false;
  }
  return white(working, bounds);
}
