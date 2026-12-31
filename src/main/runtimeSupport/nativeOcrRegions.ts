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

/** An optional seed is private writable storage, consumed by this union. */
export function tryMaskUnion(masks: readonly Uint8Array[], seed?: Uint8Array) {
  const n = masks[0]?.length;
  if (
    !n ||
    !masks.every((mask) => plane(mask, n) && mask.buffer !== seed?.buffer)
  )
    return;
  if (seed && !plane(seed, n)) return;
  const merge = acquireRaster()?.maskUnion;
  if (!merge) return;
  const result = seed ?? new Uint8Array(n);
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

type TailGap = {
  before: number;
  after: number;
  weakArea: number;
  weakLow: boolean;
};
type SupportedTail = TailGap & {
  weakInsideSubjectDetector: number;
  bodyInsideSubjectDetector: number;
};
export type TextTails = [SupportedTail[], SupportedTail[]];
type PageSize = { imageWidth: number; imageHeight: number };

function unpackTails(stats: Float64Array, count: number) {
  const tails: TextTails = [[], []];
  if (count * 7 > stats.length) return;
  for (let k = 7; k < 7 * count; k += 7) {
    const axis = stats[k];
    if (axis !== 0 && axis !== 1) return;
    tails[axis].push({
      before: stats[k + 1],
      after: stats[k + 2],
      weakArea: stats[k + 3],
      weakLow: !!stats[k + 4],
      weakInsideSubjectDetector: stats[k + 5],
      bodyInsideSubjectDetector: stats[k + 6],
    });
  }
  return tails;
}

export function tryTextDetection(
  source: KoharuInstanceMask,
  detector: ComicDetectionBox,
  page: PageSize,
  policy: readonly number[],
) {
  const { width, height, logits } = source;
  const n = width * height;
  if (
    !isRasterSize(width, height) ||
    n !== logits.length ||
    n < 1024 ||
    n > 64 * 1024 * 1024
  )
    return;
  const read = acquireRaster()?.textMask;
  if (!read) return;
  const params = Float64Array.of(
    page.imageWidth,
    page.imageHeight,
    ...detector,
    ...policy,
  );
  // The minimum 2% separation permits fewer than 50 gaps on either axis.
  const stats = new Float64Array(7 * 101);
  const mask = new Uint8Array(n);
  const count = read(width, logits, params, mask, stats);
  if (count === undefined) return;
  if (count === 0) return null;
  const tails = unpackTails(stats, count);
  if (!tails) return;
  return projectedDetection(mask, stats, width, height, page, tails);
}
function projectedDetection(
  mask: Uint8Array,
  stats: Float64Array,
  width: number,
  height: number,
  page: PageSize,
  tails?: TextTails,
) {
  const area = stats[0];
  const centroid: [number, number] = [
    ((stats[5] / Math.max(1, area) + 0.5) / width) * page.imageWidth,
    ((stats[6] / Math.max(1, area) + 0.5) / height) * page.imageHeight,
  ];
  return { mask, box: box(stats, 1), area, centroid, tails };
}
type Subject = {
  mask: Uint8Array;
  maskWidth: number;
  maskHeight: number;
  pageWidth: number;
  pageHeight: number;
};
export function tryTailOverlap(
  subject: Subject,
  other: Uint8Array,
  detector: ComicDetectionBox,
  axis: 0 | 1,
  gap: TailGap,
) {
  const { mask, maskWidth: w, maskHeight: h, pageHeight, pageWidth } = subject;
  if (!plane(mask, w * h) || !isRasterSize(w, h)) return;
  const params = Float64Array.of(
    pageWidth,
    pageHeight,
    ...detector,
    axis,
    gap.before,
    gap.after,
    Number(gap.weakLow),
  );
  const out = new Uint32Array(3);
  if (acquireRaster()?.tailOverlap?.(w, mask, other, params, out) === 1) {
    return {
      weakIntersection: out[0],
      bodyIntersection: out[1],
      weakInsidePeerDetector: out[2],
    };
  }
}

export function tryRetainMaskSide(
  src: Uint8Array,
  w: number,
  h: number,
  axis: 0 | 1,
  before: number,
  after: number,
  keepLow: boolean,
) {
  if (
    !plane(src, w * h) ||
    !isRasterSize(w, h) ||
    ![before, after].every(Number.isSafeInteger)
  )
    return;
  const keep = acquireRaster()?.retainSide;
  if (!keep) return;
  const out = new Uint8Array(src.length);
  if (
    keep(w, src, Uint32Array.of(axis, before, after, Number(keepLow)), out) ===
    1
  )
    return out;
}

export function tryUntrimmedDetection(
  { logits, width, height }: KoharuInstanceMask,
  page: PageSize,
) {
  const read = acquireRaster()?.detectionMoments;
  const n = width * height;
  if (
    !read ||
    !isRasterSize(width, height) ||
    n !== logits.length ||
    n < 1024 ||
    n > 64 * 1024 * 1024
  )
    return;
  const mask = new Uint8Array(n);
  const stats = new Float64Array(7);
  const result = read(width, logits, mask, stats);
  if (result === 0) return null;
  if (result === 1) return projectedDetection(mask, stats, width, height, page);
}

type Bounded = Pick<Subject, "maskWidth" | "maskHeight" | "mask"> & {
  gridBox: ComicDetectionBox;
};
function aligned(a: Bounded, b: Bounded) {
  return (
    a.maskWidth === b.maskWidth &&
    a.maskHeight === b.maskHeight &&
    a.mask.length === b.mask.length
  );
}

export function tryGridOverlap(a: Bounded, b: Bounded) {
  if (!aligned(a, b)) return;
  const l = Math.max(a.gridBox[0], b.gridBox[0]);
  const t = Math.max(a.gridBox[1], b.gridBox[1]);
  const width = Math.min(a.gridBox[2], b.gridBox[2]) - l;
  const height = Math.min(a.gridBox[3], b.gridBox[3]) - t;
  if (width <= 0 || height <= 0) return 0;
  return acquireRaster()?.regionOverlap?.(
    a.maskWidth,
    a.mask,
    b.mask,
    Uint32Array.of(l, t, width, height),
  );
}
export function tryChildCoverage(parent: Bounded, a: Bounded, b: Bounded) {
  if (!aligned(parent, a) || !aligned(parent, b)) return;
  const [x, y, r, bottom] = parent.gridBox;
  const counts = new Uint32Array(3);
  if (
    acquireRaster()?.childCoverage?.(
      parent.maskWidth,
      parent.mask,
      a.mask,
      b.mask,
      Uint32Array.of(x, y, r - x, bottom - y),
      counts,
    ) === 1
  )
    return counts;
}
