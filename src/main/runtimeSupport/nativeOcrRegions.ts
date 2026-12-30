import type {
  ComicDetectionBox,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

function plane(mask: Uint8Array, n: number) {
  return (
    mask instanceof Uint8Array &&
    mask.length === n &&
    n >= 1024 &&
    n <= 64 * 1024 * 1024 &&
    isPrivateView(mask)
  );
}

function box(v: Uint32Array | Float64Array, i: number): ComicDetectionBox {
  return [v[i], v[i + 1], v[i + 2], v[i + 3]];
}

export function tryDetectionMask(
  { logits, width, height }: KoharuInstanceMask,
  tail: number,
  gain: number,
) {
  const n = logits.length;
  if (
    !(logits instanceof Float32Array) ||
    !isPrivateView(logits) ||
    n < 1024 ||
    n > 64 * 1024 * 1024 ||
    !isRasterSize(width, height) ||
    n !== width * height
  )
    return;
  const scan = acquireRaster()?.detectionMask;
  if (!scan) return;
  const mask = new Uint8Array(n),
    stats = new Uint32Array(5);
  try {
    const status = scan(
      logits,
      mask,
      n,
      width,
      tail,
      gain,
      stats,
      stats.length,
    );
    if (status === 0) return null;
    if (status === 1) return { mask, area: stats[0], box: box(stats, 1) };
  } catch (error) {
    disableRaster(error);
  }
}

export function tryMaskProfile(
  mask: Uint8Array,
  width: number,
  height: number,
) {
  if (!isRasterSize(width, height) || !plane(mask, width * height)) return;
  const profile = acquireRaster()?.maskProfile;
  if (!profile) return;
  const data = new Float64Array(3 + width + height);
  try {
    if (profile(mask, mask.length, width, data, data.length) === 1) {
      return {
        area: data[0],
        sumX: data[1],
        sumY: data[2],
        columns: data.subarray(3, 3 + width),
        rows: data.subarray(3 + width),
      };
    }
  } catch (error) {
    disableRaster(error);
  }
}

export function tryMaskIntersection(a: Uint8Array, b: Uint8Array) {
  const n = a.length;
  if (!plane(a, n) || !plane(b, n)) return;
  const intersection = acquireRaster()?.maskIntersection;
  if (!intersection) return;
  try {
    const count = intersection(a, b, n);
    if (count >= 0 && count <= n) return count;
  } catch (error) {
    disableRaster(error);
  }
}

export function tryMaskUnion(masks: readonly Uint8Array[]) {
  const n = masks[0]?.length;
  if (!n || !masks.every((mask) => plane(mask, n))) return;
  const merge = acquireRaster()?.maskUnion;
  if (!merge) return;
  const result = new Uint8Array(n);
  try {
    for (const src of masks) if (merge(src, result, n) !== 1) return;
    return result;
  } catch (error) {
    disableRaster(error);
  }
}

type Candidate = {
  bbox: ComicDetectionBox;
  centroid: [number, number];
  sourceMasks: Uint8Array[];
  protectedMask: Uint8Array;
};

function cutPlanes(a: Candidate, b: Candidate) {
  const protectedPixels = tryMaskUnion([a.protectedMask, b.protectedMask]);
  if (!protectedPixels) return;
  const source = (masks: Uint8Array[]) =>
    masks.length === 1 ? masks[0] : tryMaskUnion(masks);
  const left = source(a.sourceMasks),
    right = source(b.sourceMasks);
  const n = protectedPixels.length;
  if (left && right && plane(left, n) && plane(right, n))
    return { left, right, protectedPixels, n };
}

export function tryLosslessCut(
  a: Candidate,
  b: Candidate,
  width: number,
  height: number,
  margin: number,
) {
  if (a.protectedMask.length < 1024) return;
  const choose = acquireRaster()?.losslessCut;
  if (!choose) return;
  const masks = cutPlanes(a, b);
  if (!masks) return;
  const { left, right, protectedPixels, n } = masks;
  const plan = Float64Array.of(
    ...a.bbox,
    ...a.centroid,
    ...b.bbox,
    ...b.centroid,
    width,
    height,
    margin,
  );
  const boxes = new Float64Array(8);
  try {
    const result = choose(
      left,
      right,
      protectedPixels,
      n,
      plan,
      plan.length,
      boxes,
      boxes.length,
    );
    if (result === 0) return null;
    if (result === 1) return { first: box(boxes, 0), second: box(boxes, 4) };
  } catch (error) {
    disableRaster(error);
  }
}
