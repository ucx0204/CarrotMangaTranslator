import type { PixelRect } from "../../shared/region";

import { nativeBitmapView, isRasterRect } from "./nativeRaster";
import { paperRepair } from "./nativePaper";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";

type Visitor = (runs: readonly number[], area: number, rect: PixelRect) => void;
type GlyphVisitor = (
  runs: readonly number[],
  area: number,
  rect: PixelRect,
  owned: number,
  nearInk: number,
) => void;

function eligible(mask: Uint8Array, width: number, height: number) {
  return (
    mask instanceof Uint8Array &&
    mask.length >= 4096 &&
    mask.length <= 64 * 1024 * 1024 &&
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width * height === mask.length &&
    isPrivateView(mask)
  );
}

// A scan can trigger a nested visit. Loan the common buffer only until
// delivery completes and never retain larger page-sized allocations.
const commonSize = 32 * 1024;
let spare: Uint32Array | undefined;
function records(
  width: number,
  height: number,
  header: 6 | 8,
  visit: GlyphVisitor,
  scan: (output: Uint32Array) => number,
) {
  const capacity = Math.min(
    262144,
    Math.max(commonSize, Math.ceil((width * height) / 8)),
  );
  const pooled = capacity === commonSize;
  const words = pooled && spare ? spare : new Uint32Array(capacity);
  if (pooled) spare = undefined;
  try {
    let n: number;
    try {
      n = scan(words);
    } catch (error) {
      return disableRaster(error);
    }
    if (!Number.isInteger(n) || n < 0 || n > words.length) return false;
    return deliver(words.subarray(0, n), width, height, header, visit);
  } finally {
    if (pooled) spare = words;
  }
}

// Never call a visitor until every record can be consumed. A short final
// record must not cause the callbacks before it to run twice on fallback.
function validHeader(
  words: Uint32Array,
  p: number,
  width: number,
  height: number,
) {
  const count = words[p + 5],
    w = words[p + 2],
    h = words[p + 3],
    area = words[p + 4];
  return (
    count > 0 &&
    w > 0 &&
    h > 0 &&
    area <= w * h &&
    count <= area &&
    words[p] + w <= width &&
    words[p + 1] + h <= height
  );
}

function validRecords(
  words: Uint32Array,
  width: number,
  height: number,
  header: 6 | 8,
) {
  for (let p = 0; p < words.length;) {
    if (!validHeader(words, p, width, height)) return false;
    if (
      header === 8 &&
      (words[p + 6] > words[p + 7] || words[p + 7] > words[p + 4])
    )
      return false;
    const end = p + header + words[p + 5] * 2;
    if (end > words.length) return false;
    for (let i = p + header; i < end; i += 2)
      if (words[i] >= words[i + 1] || words[i + 1] > width * height)
        return false;
    p = end;
  }
  return true;
}

function deliver(
  words: Uint32Array,
  width: number,
  height: number,
  header: 6 | 8,
  visit: GlyphVisitor,
) {
  if (!validRecords(words, width, height, header)) return false;
  // The portable visitor also borrows a single array between calls. Keep
  // this loop outside the native exception handler so consumer errors propagate.
  const runs: number[] = [];
  for (let p = 0; p < words.length;) {
    const rect = {
      x: words[p],
      y: words[p + 1],
      w: words[p + 2],
      h: words[p + 3],
    };
    const count = words[p + 5] * 2;
    runs.length = count;
    for (let k = 0; k < count; k++) runs[k] = words[p + header + k];
    visit(
      runs,
      words[p + 4],
      rect,
      header === 8 ? words[p + 6] : 0,
      header === 8 ? words[p + 7] : 0,
    );
    p += header + count;
  }
  return true;
}

export function tryVisitComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
  visit: Visitor,
  neighbors: 4 | 8,
) {
  if (!eligible(mask, width, height) || !Number.isFinite(minArea)) return false;
  const scan = acquireRaster()?.maskComponents;
  if (!scan) return false;
  const minimum = Math.max(1, Math.min(mask.length + 1, Math.ceil(minArea)));
  return records(width, height, 6, visit, (words) =>
    scan(mask, mask.length, width, neighbors, minimum, words, words.length),
  );
}

/** Only materialize an aligned partial glyph or a usable page reference.
 * Share the record buffer and validation with the full component scan. */
export function tryGlyphCandidates(
  bitmap: Buffer,
  width: number,
  box: PixelRect,
  instance: { bounds: PixelRect; data: Uint8Array },
  selection: PixelRect | undefined,
  visit: Visitor,
) {
  const n = box.w * box.h;
  if (n < 4096 || n > 1_300_000) return false;
  const stage = selection
    ? paperRepair("glyphCandidates", box, instance.bounds, selection)
    : paperRepair("glyphCandidates", box, instance.bounds);
  if (!stage) return false;
  return records(
    box.w,
    box.h,
    6,
    visit,
    (words) =>
      stage.apply(width, bitmap, instance.data, stage.layout, words) ?? -1,
  );
}

export function tryPrintedGlyphs(
  bitmap: Buffer,
  width: number,
  box: PixelRect,
  selected: Uint8Array,
  margin: number,
  visit: GlyphVisitor,
) {
  if (
    !eligible(selected, box.w, box.h) ||
    selected.length > 1_300_000 ||
    (margin !== 0 && margin !== 6)
  )
    return false;
  const page = nativeBitmapView(bitmap, width, box);
  if (!page || page.buffer === selected.buffer) return false;
  const scan = acquireRaster()?.printedGlyphs;
  if (!scan) return false;
  return records(box.w, box.h, 8, visit, (words) =>
    scan(
      page,
      page.length,
      width,
      box.w,
      selected,
      selected.length,
      margin,
      words,
      words.length,
    ),
  );
}

export function tryCropMaskRuns(
  runs: readonly number[],
  width: number,
  rect: PixelRect,
) {
  if (runs.length < 128 || runs.length > 2 * 1024 * 1024 || !isRasterRect(rect))
    return;
  const crop = acquireRaster()?.cropRuns;
  if (!crop) return;
  const spans = new Uint32Array(runs);
  for (let i = 0; i < runs.length; i++) if (spans[i] !== runs[i]) return;
  const data = new Uint8Array(rect.w * rect.h);
  const used = crop(
    width,
    spans,
    Uint32Array.of(rect.x, rect.y, rect.w, rect.h),
    data,
  );
  if (used !== undefined) return data;
}

let spareCrop: Uint8Array | undefined;
const pooledBytes = 128 * 1024;

function extractMasks(
  words: Uint32Array,
  bytes: Uint8Array,
  count: number,
  width: number,
  height: number,
) {
  if (!Number.isInteger(count) || count < 0 || 5 * count > words.length) return;
  const parts: { rect: PixelRect; area: number; data: Uint8Array }[] = [];
  let offset = 0;
  for (let p = 0; p < 5 * count; p += 5) {
    const x = words[p],
      y = words[p + 1],
      w = words[p + 2],
      h = words[p + 3],
      area = words[p + 4];
    const end = offset + w * h;
    if (
      !area ||
      area > w * h ||
      x + w > width ||
      y + h > height ||
      end > bytes.length
    )
      return;
    parts.push({ rect: { x, y, w, h }, area, data: bytes.slice(offset, end) });
    offset = end;
  }
  return parts.sort((a, b) => b.area - a.area);
}

export function tryCroppedMasks(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
) {
  if (
    !eligible(mask, width, height) ||
    mask.length > 2_000_000 ||
    !Number.isFinite(minArea)
  )
    return;
  const collect = acquireRaster()?.croppedMasks;
  if (!collect) return;
  const minimum = Math.max(1, Math.min(mask.length + 1, Math.ceil(minArea)));
  const pooled = mask.length <= pooledBytes;
  const bytes = pooled
    ? (spareCrop ?? new Uint8Array(pooledBytes))
    : new Uint8Array(mask.length);
  const words = spare ?? new Uint32Array(commonSize);
  spare = undefined;
  if (pooled) spareCrop = undefined;
  try {
    const count = collect(width, mask, Uint32Array.of(minimum), words, bytes);
    if (count !== undefined)
      return extractMasks(words, bytes, count, width, height);
  } finally {
    spare = words;
    if (pooled) spareCrop = bytes;
  }
}

// The selection already belongs to this edit. A rejected scan leaves
// both inputs unchanged so the caller can still use the crop visitor.
export function trySelectEdit(
  mask: Uint8Array,
  protectedMask: Uint8Array,
  width: number,
  height: number,
  minimum: 1 | 12,
) {
  const apply = acquireRaster()?.selectEdit;
  if (
    !apply ||
    !eligible(mask, width, height) ||
    !eligible(protectedMask, width, height)
  )
    return;
  const totals = new Uint32Array(4);
  if (apply(width, protectedMask, Uint32Array.of(minimum), mask, totals) !== 1)
    return;
  const [selectedPixels, protectedPixels, droppedPixels, components] = totals;
  return {
    width,
    height,
    selectedPixels,
    protectedPixels,
    droppedPixels,
    components,
  };
}

export function tryEditOverlay(
  mask: Uint8Array,
  protectedMask: Uint8Array,
  width: number,
  height: number,
  output: Buffer,
) {
  return (
    eligible(mask, width, height) &&
    eligible(protectedMask, width, height) &&
    acquireRaster()?.editOverlay?.(width, mask, protectedMask, output) === 1
  );
}
