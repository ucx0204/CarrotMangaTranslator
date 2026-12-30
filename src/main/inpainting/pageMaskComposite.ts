import {
  tryBinaryBlend,
  tryCompositeWindows,
} from "../runtimeSupport/nativeComposite";
import { tryMaskDistances } from "../runtimeSupport/nativeRaster";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { expandRect } from "./maskGeometry";

export function compositeGeneratedPageWithWindowMasks(options: {
  bitmap: Buffer;
  compositeConstraints?: Array<InpaintingWindowMask | null>;
  compositeFeatherPx?: number[];
  compositeMasks: InpaintingWindowMask[];
  generated: Buffer;
  height: number;
  pageMask?: Uint8Array;
  width: number;
}): void {
  assertCompositeOptions(options);
  const layers = options.compositeMasks.map((core, index) =>
    windowLayer(options, core, index),
  );
  if (
    tryCompositeWindows(
      options.bitmap,
      options.generated,
      options.width,
      options.height,
      layers,
      options.pageMask,
    )
  )
    return;
  const alpha = new Float32Array(options.width * options.height);
  for (const layer of layers) {
    const prepared = prepareWindowComposite(options, layer);
    if (prepared) accumulateProjectedAlpha(alpha, options.width, prepared);
  }
  blendGeneratedPage(
    options.bitmap,
    options.generated,
    alpha,
    options.pageMask,
  );
}

function windowLayer(
  options: Parameters<typeof compositeGeneratedPageWithWindowMasks>[0],
  core: InpaintingWindowMask,
  index: number,
) {
  const featherPx = Math.max(
    0,
    Math.round(options.compositeFeatherPx?.[index] ?? 0),
  );
  const constraint = options.compositeConstraints?.[index] ?? null;
  const bounds =
    constraint?.bounds ??
    expandRect(core.bounds, options.width, options.height, featherPx);
  return { core, bounds, constraint, featherPx };
}

function prepareWindowComposite(
  options: Parameters<typeof compositeGeneratedPageWithWindowMasks>[0],
  { core, bounds, constraint, featherPx }: ReturnType<typeof windowLayer>,
) {
  const localCore = projectWindowMask(core, bounds);
  const localConstraint = constraint?.data;
  // Only owned ink can seed a feather. An empty core has no finite distance,
  // even when the feather is wider than the entire projected window.
  if (localConstraint || options.pageMask)
    clipFeatherCore(localCore, bounds, options, localConstraint);
  if (!localCore.includes(1)) return;
  return {
    bounds,
    distances: distanceToMask(localCore, bounds.w, bounds.h),
    featherPx,
    localConstraint,
    localCore,
  };
}

function clipFeatherCore(
  core: Uint8Array,
  bounds: InpaintingWindowMask["bounds"],
  {
    pageMask,
    width,
  }: Parameters<typeof compositeGeneratedPageWithWindowMasks>[0],
  allowed?: Uint8Array,
) {
  for (let y = 0; y < bounds.h; y++) {
    const row = (bounds.y + y) * width + bounds.x;
    for (let x = 0; x < bounds.w; x++) {
      const i = y * bounds.w + x;
      if ((allowed && !allowed[i]) || (pageMask && !pageMask[row + x]))
        core[i] = 0;
    }
  }
}

function accumulateProjectedAlpha(
  pageAlpha: Float32Array,
  pageWidth: number,
  prepared: NonNullable<ReturnType<typeof prepareWindowComposite>>,
): void {
  const { bounds, distances, featherPx, localConstraint, localCore } = prepared;
  for (let localY = 0; localY < bounds.h; localY += 1) {
    for (let localX = 0; localX < bounds.w; localX += 1) {
      const localIndex = localY * bounds.w + localX;
      if (localConstraint && !localConstraint[localIndex]) continue;
      const value = resolveFeatherAlpha(
        localCore[localIndex] ?? 0,
        distances[localIndex] ?? Number.POSITIVE_INFINITY,
        featherPx,
      );
      if (value <= 0) continue;
      const pageIndex = (bounds.y + localY) * pageWidth + bounds.x + localX;
      pageAlpha[pageIndex] = Math.max(pageAlpha[pageIndex] ?? 0, value);
    }
  }
}

function resolveFeatherAlpha(
  core: number,
  distance: number,
  featherPx: number,
): number {
  if (core) return 1;
  if (featherPx <= 0 || !Number.isFinite(distance)) return 0;
  return clampUnit(1 - distance / featherPx);
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function distanceToMask(
  mask: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const far = width + height + 1;
  const distances = new Float32Array(mask.length);
  if (
    mask.length === width * height &&
    tryMaskDistances(mask, width, distances)
  )
    return distances;
  for (let i = 0; i < mask.length; i++) distances[i] = mask[i] ? 0 : far;
  runDistancePass(distances, width, height, false);
  runDistancePass(distances, width, height, true);
  return distances;
}

function runDistancePass(
  distances: Float32Array,
  width: number,
  height: number,
  reverse: boolean,
): void {
  const yStart = reverse ? height - 1 : 0;
  const yEnd = reverse ? -1 : height;
  const yStep = reverse ? -1 : 1;
  const xStart = reverse ? width - 1 : 0;
  const xEnd = reverse ? -1 : width;
  const xStep = reverse ? -1 : 1;
  for (let y = yStart; y !== yEnd; y += yStep) {
    for (let x = xStart; x !== xEnd; x += xStep) {
      updateDistanceAt(distances, width, height, x, y, reverse);
    }
  }
}

function updateDistanceAt(
  distances: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  reverse: boolean,
): void {
  const index = y * width + x;
  const step = reverse ? 1 : -1;
  let distance = distances[index] ?? Number.POSITIVE_INFINITY;
  distance = Math.min(
    distance,
    readDistance(distances, width, height, x + step, y) + 1,
    readDistance(distances, width, height, x, y + step) + 1,
    readDistance(distances, width, height, x + step, y + step) + Math.SQRT2,
    readDistance(distances, width, height, x - step, y + step) + Math.SQRT2,
  );
  distances[index] = distance;
}

function readDistance(
  distances: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return Number.POSITIVE_INFINITY;
  }
  return distances[y * width + x] ?? Number.POSITIVE_INFINITY;
}

/** Electron supplies premultiplied BGRA. Blend alpha with the same weight
 * as colour, including the native runner's repair of transparent backgrounds. */
export function blendGeneratedPage(
  bitmap: Buffer,
  generated: Buffer,
  alpha: Float32Array | Uint8Array,
  pageMask?: Uint8Array,
): void {
  if (
    generated.length < alpha.length * 4 ||
    bitmap.length < alpha.length * 4 ||
    (pageMask && pageMask.length !== alpha.length)
  )
    throw new Error("Generated-page composite bitmap size drifted.");
  if (tryBinaryBlend(bitmap, generated, alpha, pageMask)) return;
  for (let index = 0; index < alpha.length; index += 1) {
    const value = alpha[index];
    if (value <= 0 || (pageMask && !pageMask[index])) continue;
    const offset = index * 4;
    if (value >= 1) {
      bitmap[offset] = generated[offset];
      bitmap[offset + 1] = generated[offset + 1];
      bitmap[offset + 2] = generated[offset + 2];
      bitmap[offset + 3] = generated[offset + 3];
      continue;
    }
    for (let channel = 0; channel < 4; channel += 1) {
      bitmap[offset + channel] = Math.round(
        bitmap[offset + channel] * (1 - value) +
          generated[offset + channel] * value,
      );
    }
  }
}

function assertCompositeOptions(options: {
  bitmap: Buffer;
  compositeConstraints?: Array<InpaintingWindowMask | null>;
  compositeFeatherPx?: number[];
  compositeMasks: InpaintingWindowMask[];
  generated: Buffer;
  height: number;
  width: number;
}): void {
  const expectedBytes = options.width * options.height * 4;
  if (
    options.bitmap.length < expectedBytes ||
    options.generated.length < expectedBytes
  ) {
    throw new Error("Generated-page composite bitmap size drifted.");
  }
  if (
    (options.compositeConstraints &&
      options.compositeConstraints.length !== options.compositeMasks.length) ||
    (options.compositeFeatherPx &&
      options.compositeFeatherPx.length !== options.compositeMasks.length)
  ) {
    throw new Error("Generated-page composite mask inventory drifted.");
  }
}
