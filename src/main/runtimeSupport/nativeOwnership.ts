import { nativeBitmapView } from "./nativeRaster";
import type { BBox } from "../../shared/textTypes";

import type {
  BubbleOwnerField,
  RefinedBubbleRegion,
  BubbleOwnershipPartition,
} from "../bubbleLayout/bubbleMaskTypes";
import type { KoharuInstanceMask } from "../bubbleLayout/contracts";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";
import { tryReadingOwnerClip } from "./nativeReadingLayoutOwners";

function box({ x, y, w, h }: BBox) {
  return [x, y, w, h];
}

function validLogits({ width, height, logits }: KoharuInstanceMask) {
  return (
    logits instanceof Float32Array &&
    isPrivateView(logits) &&
    isRasterSize(width, height) &&
    logits.length === width * height &&
    logits.length >= 1024 &&
    logits.length <= 1_000_000
  );
}

export function tryOwnershipField(
  mask: KoharuInstanceMask,
  owners: readonly BBox[],
  scaleX: number,
  scaleY: number,
  originY: number,
) {
  if (!validLogits(mask) || owners.length < 2 || owners.length > 6) return;
  const solve = acquireRaster()?.ownershipField;
  if (!solve) return;
  const { width, height, logits } = mask,
    n = logits.length;
  const plan = Float64Array.of(scaleX, scaleY, originY, ...owners.flatMap(box));
  const costs = new Float32Array(n),
    all = new Float64Array(n * owners.length);
  try {
    const status = solve(
      logits,
      n,
      width,
      plan,
      plan.length,
      costs,
      all,
      all.length,
    );
    if (status === 0) return null;
    if (status === 1) {
      const distances = owners.map((_, i) => all.subarray(i * n, (i + 1) * n));
      return { width, height, scaleX, scaleY, originY, costs, distances };
    }
  } catch (error) {
    disableRaster(error);
  }
}

// Re-use only the contiguous, private maps returned by the native solver.
// Older and portable distance arrays remain valid on their original path.
function fieldViews(field: BubbleOwnerField, gapPx: number, owners: number) {
  const { width, height } = field.window ?? field;
  const { scaleX, scaleY, originY, ownerIndex } = field;
  const desc = [width, height, scaleX, scaleY, originY, ownerIndex];
  if ("claims" in field) {
    if ((field.gapPx !== gapPx && gapPx !== 0) || owners !== field.owners)
      return;
    return { desc, costs: null, all: null, claims: field.claims };
  }
  const { costs, distances } = field;
  const all = pathViews(costs, distances, width * height);
  if (all) return { desc, costs, all };
}

function pathViews(
  costs: Float32Array,
  distances: readonly Float64Array[],
  pixels: number,
) {
  if (
    !(costs instanceof Float32Array) ||
    !isPrivateView(costs) ||
    costs.length !== pixels ||
    distances.length < 2 ||
    distances.length > 6
  )
    return;
  const base = distances[0],
    n = costs.length;
  const sequential = distances.every(
    (view, i) =>
      view instanceof Float64Array &&
      view.length === n &&
      view.buffer === base.buffer &&
      view.byteOffset ===
        base.byteOffset + i * n * Float64Array.BYTES_PER_ELEMENT,
  );
  if (!sequential || !isPrivateView(base)) return;
  return new Float64Array(base.buffer, base.byteOffset, n * distances.length);
}

function clipParams(
  origin: Pick<BBox, "x" | "y">,
  partition: BubbleOwnershipPartition,
  policy: readonly number[],
) {
  const {
    ownerBox,
    competingOwnerBoxes: peers,
    competingBubbleBoxes: bubbles,
    maskOwnership,
    gapPx,
    scope,
  } = partition;
  if (peers.length + bubbles.length > 240 || policy.length !== 4) return;
  const fields = maskOwnership
    ? fieldViews(maskOwnership, gapPx, peers.length + 1)
    : { desc: [0, 0, 0, 0, 0, 0], costs: null, all: null };
  if (!fields) return;
  const plan = Float64Array.of(
    origin.x,
    origin.y,
    gapPx,
    Number(scope === "full"),
    peers.length,
    ...policy,
    ...fields.desc,
    ...box(ownerBox),
    ...peers.flatMap(box),
    ...bubbles.flatMap(box),
  );
  return {
    plan,
    costs: fields.costs,
    all: fields.all,
    claims: "claims" in fields ? fields.claims : undefined,
  };
}

/** Origin is replaced by each selected component's page coordinates. */
export function sharedClaimPlan(
  partition: BubbleOwnershipPartition | undefined,
  policy: readonly number[],
) {
  if (partition?.scope !== "full") return;
  const field = partition.maskOwnership;
  if (!field || !("claims" in field)) return;
  const prepared = clipParams({ x: 0, y: 0 }, partition, policy);
  if (prepared?.claims)
    return {
      plan: prepared.plan,
      claims: prepared.claims,
      window: field.window,
    };
}

function validRegion({ width, height, mask }: RefinedBubbleRegion) {
  return (
    mask instanceof Uint8Array &&
    isPrivateView(mask) &&
    isRasterSize(width, height) &&
    mask.length === width * height &&
    mask.length >= 1024 &&
    mask.length <= 4_000_000
  );
}

export function tryOwnershipPartition(
  region: RefinedBubbleRegion,
  partition: BubbleOwnershipPartition,
  policy: readonly number[],
) {
  if (!validRegion(region)) return;
  const data = clipParams(region.bounds, partition, policy);
  if (!data) return;
  if (partition.maskOwnership?.window)
    return tryReadingOwnerClip(region, partition.maskOwnership.window, data);
  return clipFullField(region, data);
}

function clipFullField(
  region: RefinedBubbleRegion,
  data: NonNullable<ReturnType<typeof clipParams>>,
) {
  const { mask, width, height } = region;
  const clip = acquireRaster()?.partitionMask;
  if (!clip) return;
  const { plan, costs, all } = data;
  const output = new Uint8Array(mask.length);
  try {
    const area = clip(
      mask,
      output,
      mask.length,
      width,
      plan,
      plan.length,
      costs,
      costs?.length ?? 0,
      all,
      all?.length ?? 0,
    );
    if (area >= 0 && area <= mask.length)
      return {
        bounds: { ...region.bounds },
        width,
        height,
        area,
        mask: output,
      };
  } catch (error) {
    disableRaster(error);
  }
}

type BubbleCopy = {
  source: RefinedBubbleRegion;
  mask: Uint8Array;
  changed: boolean;
};
export function tryBubbleGutter(a: BubbleCopy, b: BubbleCopy, gap: number) {
  const first = a.source,
    second = b.source;
  if (
    a.mask.length + b.mask.length < 256 ||
    first.width * first.height !== a.mask.length ||
    second.width * second.height !== b.mask.length ||
    !isRasterSize(first.width, first.height) ||
    !isRasterSize(second.width, second.height)
  )
    return false;
  const split = acquireRaster()?.bubbleGutter;
  if (!split) return false;
  const plan = Float64Array.of(
    second.width,
    Math.round(first.bounds.x),
    Math.round(first.bounds.y),
    Math.round(second.bounds.x),
    Math.round(second.bounds.y),
    gap,
  );
  const status = split(first.width, plan, a.mask, b.mask);
  if (status === undefined) return false;
  a.changed ||= Boolean(status & 1);
  b.changed ||= Boolean(status & 2);
  return true;
}

function bubblePlane(mask: Uint8Array, w: number, h: number) {
  return (
    mask.length >= 256 &&
    mask.length <= 4_000_000 &&
    isRasterSize(w, h) &&
    mask.length === w * h
  );
}

export function tryLargestBubble(
  mask: Uint8Array,
  width: number,
  height: number,
) {
  if (!bubblePlane(mask, width, height)) return;
  const scan = acquireRaster()?.largestBubble;
  if (!scan) return;
  const output = new Uint8Array(mask.length);
  if (scan(width, mask, output) !== undefined) return output;
}
export function tryBubbleExtents(
  mask: Uint8Array,
  width: number,
  height: number,
) {
  if (!bubblePlane(mask, width, height)) return;
  const edges = new Uint32Array(4);
  const area = acquireRaster()?.bubbleExtents?.(width, mask, edges);
  if (area === 0) return null;
  if (area !== undefined) {
    const [minX, minY, maxX, maxY] = edges;
    return { area, minX, minY, maxX, maxY };
  }
}
export function tryBalloonMark(
  bitmap: Uint8Array,
  stride: number,
  x: number,
  y: number,
  w: number,
  h: number,
  leading = 0,
) {
  const page = nativeBitmapView(bitmap, stride, { x, y, w, h }, 256);
  if (!page) return;
  return acquireRaster()?.balloonMark?.(
    stride,
    page,
    Uint32Array.of(w, h, leading),
  );
}
