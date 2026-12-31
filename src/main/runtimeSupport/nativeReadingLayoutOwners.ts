import type { BBox } from "../../shared/textTypes";
import type {
  BubbleMaskOwnership,
  RefinedBubbleRegion,
} from "../bubbleLayout/bubbleMaskTypes";
import type { KoharuInstanceMask } from "../bubbleLayout/contracts";
import { acquireRaster } from "./nativeRasterBinding";
import { fieldGrid } from "./nativeReadingLayoutGrid";

type OwnerWindow = NonNullable<BubbleMaskOwnership["window"]>;

// The chamfer distance pass needs one background sample beyond each
// active edge. Strip offsets refer to the untrimmed detector grid.
function occupiedWindow(
  grid: NonNullable<ReturnType<typeof fieldGrid>>,
  stats: Float64Array,
) {
  const [area, left, top, right, bottom] = stats;
  if (
    !stats.every(Number.isSafeInteger) ||
    area < 1 ||
    left < 0 ||
    top < 0 ||
    right <= left ||
    bottom <= top ||
    right > grid.width ||
    bottom > grid.kept
  )
    return;
  const x = Math.max(0, left - 1);
  const y = Math.max(0, top + grid.first - 1);
  return {
    x,
    y,
    width: Math.min(grid.width, right + 1) - x,
    height: Math.min(grid.height, bottom + grid.first + 1) - y,
  };
}

export function prepareOwnerWindow(
  mask: KoharuInstanceMask,
  owners: readonly BBox[],
) {
  const grid = fieldGrid(mask);
  if (!grid || owners.length < 2 || owners.length > 6) return;
  const size = grid.width * grid.height;
  if (size < 8192 || size > 1_000_000) return;
  const native = acquireRaster();
  if (!native?.readingMask) return;
  const { width, height, kept, first } = grid;
  const packed = new Uint8Array(Math.ceil(width / 8) * kept);
  const stats = new Float64Array(7);
  const found = native.readingMask(
    width,
    mask.logits,
    Float64Array.of(0),
    new Uint8Array(1),
    packed,
    stats,
  );
  if (found === 0) return null;
  if (found !== 1) return;
  const window = occupiedWindow(grid, stats);
  if (!window) return;
  const n = window.width * window.height;
  const frame = Uint32Array.of(
    kept,
    first,
    height,
    window.x,
    window.y,
    window.width,
    window.height,
  );
  const boxes = owners.flatMap(({ x, y, w, h }) => [x, y, w, h]);
  return { width, height, packed, frame, stats, window, n, boxes };
}

export function tryReadingOwnerField(
  mask: KoharuInstanceMask,
  owners: readonly BBox[],
  scaleX: number,
  scaleY: number,
  originY: number,
): Omit<BubbleMaskOwnership, "ownerIndex"> | null | undefined {
  const solve = acquireRaster()?.readingOwnerField;
  if (!solve) return;
  const prepared = prepareOwnerWindow(mask, owners);
  if (!prepared) return prepared;
  const { width, height, packed, frame, stats, window, n, boxes } = prepared;
  const plan = Float64Array.of(scaleX, scaleY, originY, ...boxes);
  const costs = new Float32Array(n);
  const all = new Float64Array(n * owners.length);
  const status = solve(width, packed, frame, stats, plan, costs, all);
  if (status === 0) return null;
  if (status === 1) {
    const distances = owners.map((_, i) => all.subarray(i * n, (i + 1) * n));
    return { width, height, scaleX, scaleY, originY, window, costs, distances };
  }
}

type Partition = {
  plan: Float64Array;
  costs: Float32Array | null;
  all: Float64Array | null;
  claims?: Uint8Array;
};

export function tryReadingOwnerClip(
  region: RefinedBubbleRegion,
  { x, y }: OwnerWindow,
  { plan, costs, all, claims }: Partition,
) {
  const native = acquireRaster();
  const { mask, width, height } = region;
  const output = new Uint8Array(mask.length);
  const origin = Uint32Array.of(x, y);
  let area: number | undefined;
  if (claims) {
    area = native?.claimedPixels?.(width, mask, origin, plan, claims, output);
  } else if (costs && all) {
    area = native?.readingOwnerClip?.(
      width,
      mask,
      origin,
      plan,
      costs,
      all,
      output,
    );
  }
  if (area !== undefined && area <= mask.length)
    return { bounds: { ...region.bounds }, width, height, area, mask: output };
}
