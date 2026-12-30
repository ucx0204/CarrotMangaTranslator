import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  ClippedReading,
} from "./contracts";
import { KOHARU_LAYOUT_SCORE_THRESHOLDS } from "./constants";
import { clippedPrintOutlines } from "./clippedPrintOutlines";
import {
  expandRect,
  rectsTouchOrOverlap as touches,
  type PixelRect,
} from "../inpainting/maskGeometry";
import { nativeKoharuTextInstance } from "../inpainting/koharuTypographyMask";
import { projectWindowMask } from "../inpainting/bubbleLayoutConstraintMask";
import { neutralCrop } from "../inpainting/neutralBitmap";
import { maskComponents } from "../inpainting/rasterMasks";

export function possibleClippedReading({
  label,
  mask,
  score,
  box,
  reviewAsDrawing,
}: ComicPageDetection) {
  const w = box[2] - box[0],
    h = box[3] - box[1];
  return (
    !!mask &&
    !reviewAsDrawing &&
    label === "text" &&
    score > KOHARU_LAYOUT_SCORE_THRESHOLDS[0] &&
    score < 0.52 &&
    w >= 18 &&
    w <= 86 &&
    h >= 2.2 * w &&
    h <= 8 * w
  );
}
type Head = {
  gray: Uint8Array;
  marks: Uint8Array;
  outline: Uint8Array;
  bounds: PixelRect;
  word: PixelRect;
};

function isolated(
  page: ComicPageDetectionResult,
  selected: ComicPageDetection,
  rect: PixelRect,
) {
  return !page.detections.some((p) => {
    if (p === selected || p.label === "panel") return false;
    const [x, y, r, b] = p.box;
    return touches(rect, { x, y, w: r - x, h: b - y });
  });
}

function complete(f: Head) {
  const { gray, marks, outline } = f;
  let total = 0,
    matched = 0,
    excess = 0,
    white = 0;
  for (let i = 0; i < gray.length; i++) {
    if (outline[i] && gray[i] >= 238) white++;
    if (gray[i] >= 136) continue;
    if (outline[i]) total++;
    if (!marks[i]) continue;
    if (outline[i]) matched++;
    else excess++;
  }
  return (
    total >= 120 &&
    matched >= 0.55 * total &&
    excess < 0.03 * total &&
    white > 0.7 * total &&
    white < 5 * total
  );
}

function clipped(f: Head) {
  const {
    gray,
    marks,
    outline,
    bounds: { w, h, y },
    word,
  } = f;
  const dark = outline.map((v, i) => Number(v && gray[i] < 136));
  let head = 0,
    anchors = 0;
  for (const { area, rect: r, data } of maskComponents(
    dark,
    w,
    h,
    Math.max(6, 0.006 * word.w ** 2),
  )) {
    let detected = 0,
      above = 0;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const row = r.y + Math.floor(i / r.w);
      if (row + y < word.y) above++;
      if (marks[row * w + r.x + (i % r.w)]) detected++;
    }
    if (above) {
      if (!leading(area, detected, above, word)) return false;
      head++;
    } else {
      if (detected < 0.34 * area) return false;
      if (area >= 0.04 * word.w ** 2) anchors++;
    }
  }
  return head === 1 && anchors >= 2;
}
function leading(
  area: number,
  detected: number,
  above: number,
  word: PixelRect,
) {
  return (
    area >= 0.044 * word.w ** 2 &&
    above > 0.4 * area &&
    above < 0.95 * area &&
    detected >= Math.max(3, 0.02 * area)
  );
}

function measure(
  page: ComicPageDetectionResult,
  d: ComicPageDetection,
  bitmap: Uint8Array,
) {
  const { imageWidth: width, imageHeight: height } = page;
  const native = nativeKoharuTextInstance(d, { width, height });
  if (!native) return;
  const word = native.bounds,
    em = word.w / 1.2;
  const bounds = expandRect(word, width, height, Math.ceil(1.45 * em));
  const gray = neutralCrop({ bitmap, width }, bounds);
  if (!gray) return;
  const marks = projectWindowMask(native, bounds);
  for (const { rect: r, outline } of clippedPrintOutlines({
    bounds,
    gray,
    word,
    em,
  })) {
    const rect = { ...r, x: r.x + bounds.x, y: r.y + bounds.y };
    const bottom = rect.y + rect.h;
    if (
      rect.y > word.y - 0.4 * word.w ||
      Math.abs(bottom - word.y - word.h) > 0.28 * word.w ||
      Math.abs(rect.x + rect.w / 2 - word.x - word.w / 2) > 0.21 * word.w ||
      !isolated(page, d, rect)
    )
      continue;
    const f = { bounds, gray, word, outline, marks };
    if (complete(f) && clipped(f))
      return {
        detected: d.box,
        outline: [rect.x, rect.y, rect.x + rect.w, bottom],
      } satisfies ClippedReading;
  }
}

// Measurements live only for the current automatic recognition pass. They
// never move the block, change a cached mask or authorize an erase.
export function clippedReadings(
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
) {
  const found: ClippedReading[] = [];
  for (const d of page.detections) {
    if (!possibleClippedReading(d)) continue;
    const hit = measure(page, d, bitmap);
    if (hit) found.push(hit);
    if (found.length >= 2) break;
  }
  return found;
}
