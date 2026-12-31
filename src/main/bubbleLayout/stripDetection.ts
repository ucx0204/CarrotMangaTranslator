import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "./contracts";
import { overlap } from "./outputs";
import { KOHARU_LAYOUT_INPUT_SIZE } from "./constants";
import {
  tryStripGutter,
  tryStripRows,
} from "../runtimeSupport/nativeLayoutMask";

type Band = { y: number; height: number };
type Candidate = { item: ComicPageDetection; edge: boolean; top: number };

// Bound both the number of model calls for a pathologically thin image and
// the total amount of instance data retained until the page is complete.
const MAX_BANDS = 160;
const MAX_MASK_BYTES = 128 * 1024 * 1024;

export async function detectVerticalStrip(
  image: Electron.NativeImage,
  infer: (crop: Electron.NativeImage) => Promise<ComicPageDetectionResult>,
  signal?: AbortSignal,
): Promise<ComicPageDetectionResult> {
  const { width, height } = image.getSize();
  const page: ComicPageDetectionResult = {
    imageWidth: width,
    imageHeight: height,
    detections: [],
  };
  let bytes = 0;
  let last: Candidate[] = [];
  for (const band of bands(image, width, height)) {
    signal?.throwIfAborted();
    const part = await infer(image.crop({ ...band, x: 0, width }));
    signal?.throwIfAborted();
    if (part.imageWidth !== width || part.imageHeight !== band.height)
      throw new Error("긴 원고의 검출 구간 크기가 원본과 다릅니다.");
    page.executionProvider = part.executionProvider;
    const current = part.detections.map((item) => project(item, band, height));
    const keep = resolveOverlap(last, current);
    page.detections.push(...last.filter((v) => keep.has(v)).map((v) => v.item));
    last = current.filter((v) => keep.has(v));
    // Overlap resolution only reads boxes. Copy masks after it discards
    // clipped duplicates, and never retain a view of a full source plane.
    for (const { item } of last) {
      if (!item.mask) continue;
      item.mask = trimRows(item.mask, band);
      bytes += item.mask.logits.byteLength;
    }
    if (bytes > MAX_MASK_BYTES)
      throw new RangeError(
        "긴 원고의 검출 마스크가 메모리 한도를 초과했습니다.",
      );
  }
  page.detections.push(...last.map((v) => v.item));
  return page;
}

/** Prefer the middle of uninterrupted flat gutters. Use overlapping context
 * on both sides of a forced cut so either neighbour can own a whole balloon. */
function* bands(image: Electron.NativeImage, width: number, height: number) {
  const step = Math.max(KOHARU_LAYOUT_INPUT_SIZE / 2, Math.round(1.5 * width));
  const reach = Math.floor(step / 3);
  const context = Math.round(step / 7);
  if (height > MAX_BANDS * (step - reach))
    throw new RangeError("긴 원고의 검출 구간 수가 한도를 초과했습니다.");
  let start = 0;
  let anchor = 0;
  while (anchor + step + reach < height) {
    const target = anchor + step;
    const end = Math.min(target + reach, height - (step - reach));
    const gap = findGutter(image, width, target - reach, end, target);
    const margin = gap === undefined ? context : 0;
    anchor = gap ?? target;
    yield { y: start, height: anchor + margin - start };
    start = anchor - margin;
  }
  yield { y: start, height: height - start };
}

function findGutter(
  image: Electron.NativeImage,
  width: number,
  start: number,
  end: number,
  target: number,
) {
  const pixels = image
    .crop({ x: 0, y: start, width, height: end - start })
    .toBitmap();
  const minRows = Math.max(8, Math.round(width / 32));
  const native = tryStripGutter(
    pixels,
    width,
    end - start,
    target - start,
    minRows,
  );
  if (native !== undefined) return native === null ? undefined : start + native;
  let best: number | undefined;
  let run = start;
  for (let y = start; y <= end; y++) {
    if (y < end && flatRow(pixels, (y - start) * width * 4, width)) continue;
    if (y - run >= minRows) {
      const middle = Math.floor((y + run) / 2);
      if (
        best === undefined ||
        Math.abs(target - middle) < Math.abs(target - best)
      )
        best = middle;
    }
    run = y + 1;
  }
  return best;
}

function flatRow(pixels: Uint8Array, offset: number, width: number) {
  // Ignore a scanner's outer border. Check all channels so coloured artwork
  // of constant luminance cannot masquerade as an empty gutter.
  const border = Math.floor(width / 100);
  const first = offset + border * 4;
  const end = offset + (width - border) * 4;
  for (let i = first + 4; i < end; i += 4)
    for (let c = 0; c < 3; c++)
      if (Math.abs(pixels[first + c] - pixels[i + c]) > 16) return false;
  return true;
}

function project(
  detection: ComicPageDetection,
  band: Band,
  pageHeight: number,
): Candidate {
  const [left, top, right, bottom] = detection.box;
  const guard = Math.ceil((4 * band.height) / KOHARU_LAYOUT_INPUT_SIZE);
  return {
    top: band.y,
    edge:
      (band.y > 0 && top <= guard) ||
      (band.y + band.height < pageHeight && bottom >= band.height - guard),
    item: {
      ...detection,
      box: [left, top + band.y, right, bottom + band.y],
      mask: detection.mask,
    },
  };
}

/** Keep a negative halo. The native sampler may also read row 1 when it
 * clamps a coordinate at the upper boundary of row 0. */
function trimRows(mask: KoharuInstanceMask, band: Band): KoharuInstanceMask {
  const { width, height, logits } = mask;
  const { first, end } = tryStripRows(mask) ?? portableStripRows(mask);
  return {
    width,
    height: end - first,
    logits: logits.slice(first * width, end * width),
    strip: { ...band, rows: height, first },
  };
}

function portableStripRows({ width, height, logits }: KoharuInstanceMask) {
  const low = logits.findIndex((v) => v > 0);
  const first = Math.max(0, Math.floor(low / width) - 2);
  let high = logits.length - 1;
  while (high >= 0 && logits[high] <= 0) high--;
  const end = Math.min(height, Math.floor(high / width) + 2);
  return { first, end };
}

function resolveOverlap(previous: Candidate[], current: Candidate[]) {
  const keep: Candidate[] = [];
  const ranked = [...previous, ...current].sort(
    (a, b) => Number(a.edge) - Number(b.edge) || b.item.score - a.item.score,
  );
  for (const next of ranked) {
    if (!keep.some((other) => duplicates(other, next))) keep.push(next);
  }
  return new Set(keep);
}

function duplicates(a: Candidate, b: Candidate) {
  if (a.top === b.top || a.item.label !== b.item.label) return false;
  const { iou, nested } = overlap(a.item.box, b.item.box);
  return (
    iou >= 0.5 ||
    (nested >= 0.8 && (a.edge || b.edge || a.item.label === "text"))
  );
}
