import type {
  ComicDetectionBox,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

function localGrid(view: Float32Array) {
  return (
    view instanceof Float32Array && view.length >= 1024 && isPrivateView(view)
  );
}

// Reinterpret the original bits, including signed zeros and NaN payloads.
// Preserve subviews when the detector and V8 share a backing allocation.
function words(logits: Float32Array) {
  return new Uint32Array(logits.buffer, logits.byteOffset, logits.length);
}

export function layoutMaskCodec() {
  const raster = acquireRaster();
  const measure = raster?.layoutMaskBytes;
  const pack = raster?.packLayoutMask;
  const unpack = raster?.unpackLayoutMask;
  if (!measure || !pack || !unpack) return;
  return {
    measure: ({ width, logits }: KoharuInstanceMask) =>
      measure(width, words(logits)),
    pack: ({ width, logits }: KoharuInstanceMask, data: Uint8Array) =>
      pack(width, words(logits), data),
    unpack: (width: number, data: Uint8Array, logits: Float32Array) =>
      unpack(width, data, words(logits)),
  };
}

function selectedQuery(offset: number, size: number, n: number) {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    Number.isSafeInteger(size) &&
    size > 0 &&
    offset + size * size <= n
  );
}

export function tryLayoutMask(
  source: ArrayLike<number | bigint>,
  offset: number,
  size: number,
  x: number,
  y: number,
  out: Float32Array,
) {
  if (
    !(source instanceof Float32Array) ||
    !localGrid(source) ||
    !localGrid(out) ||
    source.buffer === out.buffer ||
    !selectedQuery(offset, size, source.length)
  )
    return false;
  const project = acquireRaster()?.layoutMask;
  if (!project) return false;
  const plane = source.subarray(offset, offset + size * size);
  try {
    return project(plane, plane.length, size, x, y, out, out.length) === 1;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryClipLogits(
  { width, height, logits }: KoharuInstanceMask,
  rect: ComicDetectionBox,
) {
  if (
    !localGrid(logits) ||
    !isRasterSize(width, height) ||
    width * height !== logits.length ||
    !rect.every(Number.isFinite)
  )
    return false;
  const clip = acquireRaster()?.clipLogits;
  if (!clip) return false;
  try {
    return clip(logits, logits.length, width, ...rect) === 1;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryClaimLogits(logits: Float32Array, owners: Uint8Array) {
  if (
    !localGrid(logits) ||
    !separate(owners, logits) ||
    owners.length !== logits.length
  )
    return false;
  const claim = acquireRaster()?.claimLogits;
  if (!claim) return false;
  try {
    return claim(logits, owners, logits.length) === 1;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryMergeLogits(logits: Float32Array, other: Float32Array) {
  if (
    !localGrid(logits) ||
    !localGrid(other) ||
    other.length !== logits.length ||
    logits.buffer === other.buffer
  )
    return false;
  const merge = acquireRaster()?.mergeLogits;
  if (!merge) return false;
  try {
    return merge(logits, other, logits.length) === 1;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryStripRows({ width, height, logits }: KoharuInstanceMask) {
  if (
    !localGrid(logits) ||
    !isRasterSize(width, height) ||
    width * height !== logits.length
  )
    return;
  const trim = acquireRaster()?.stripRows;
  if (!trim) return;
  const interval = new Uint32Array(2);
  if (trim(width, logits, interval) !== 1) return;
  const [first, end] = interval;
  if (first < end && end <= height) return { first, end };
}

export function tryStripGutter(
  pixels: Uint8Array,
  width: number,
  height: number,
  target: number,
  minimum: number,
) {
  if (!isRasterSize(width, height) || pixels.length !== width * height * 4)
    return;
  const find = acquireRaster()?.stripGutter;
  if (!find) return;
  const plan = Uint32Array.of(target, minimum);
  if (plan[0] !== target || plan[1] !== minimum) return;
  const middle = find(width, pixels, plan);
  if (middle === undefined || middle > height) return;
  return middle === 0 ? null : middle - 1;
}
