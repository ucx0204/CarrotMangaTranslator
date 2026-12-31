import type { BubbleMaskRefinementInput } from "../bubbleLayout/bubbleMaskTypes";
import type {
  OriginalInkCrop,
  OriginalInkRgb,
} from "../bubbleLayout/bubbleOriginalInkRepair";
import { isRasterSize } from "./nativeWindows";
import type { PixelRect } from "../../shared/region";
import { nativeBitmapView } from "./nativeRaster";
import {
  acquireRaster,
  disableRaster,
  eligibleGrid,
  isPrivateView,
} from "./nativeRasterBinding";

export function trySourceFontCore(
  bitmap: Uint8Array,
  stride: number,
  box: PixelRect,
) {
  const src = nativeBitmapView(bitmap, stride, box);
  if (!src || box.w * box.h > 1_000_000) return;
  const core = acquireRaster()?.fontCore;
  if (!core) return;
  const mask = new Uint8Array(box.w * box.h);
  const counts = new Uint32Array(2);
  try {
    if (
      core(
        src,
        src.length,
        stride,
        box.w,
        mask,
        mask.length,
        counts,
        counts.length,
      ) === 1
    ) {
      return {
        componentCount: counts[0],
        foregroundRatio: counts[1] / mask.length,
        width: box.w,
        height: box.h,
        mask,
      };
    }
  } catch (error) {
    disableRaster(error);
  }
}

export function tryBalloonMask(
  mask: Uint8Array,
  width: number,
  height: number,
  operation: "fill" | "erode",
) {
  if (
    mask.length < 1024 ||
    !(mask instanceof Uint8Array) ||
    !isPrivateView(mask) ||
    !isRasterSize(width, height) ||
    width * height !== mask.length
  )
    return;
  const run = acquireRaster()?.balloonMask;
  if (!run) return;
  const out = new Uint8Array(mask.length);
  try {
    if (run(mask, out, mask.length, width, Number(operation === "erode")) === 1)
      return out;
  } catch (error) {
    disableRaster(error);
  }
}

export function tryBalloonDistances(
  mask: Uint8Array,
  width: number,
  height: number,
) {
  if (
    mask.length < 1024 ||
    width * height !== mask.length ||
    !Number.isSafeInteger(height)
  )
    return;
  const distance = acquireRaster()?.balloonDistances;
  if (!distance) return;
  const out = new Float32Array(mask.length);
  if (!eligibleGrid(mask, width, out)) return;
  try {
    if (distance(mask, out, mask.length, width) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}

export function tryBalloonFlood(
  input: BubbleMaskRefinementInput,
  crop: OriginalInkCrop,
  reference: OriginalInkRgb,
  tolerance: number,
) {
  const { bitmap, imageWidth, promptBoxes } = input;
  const { x, y, width: w, height: h } = crop;
  if (w * h > 4_000_000 || promptBoxes.length > 128) return;
  const view = nativeBitmapView(bitmap, imageWidth, { x, y, w, h });
  if (!view) return;
  const run = acquireRaster()?.balloonFlood;
  if (!run) return;
  const { b, g, r } = reference;
  const stats = new Float64Array(4);
  const filled = new Uint8Array(w * h);
  const frame = Uint32Array.of(x, y, w, h);
  const options = Float64Array.of(
    b,
    g,
    r,
    tolerance,
    Number(!!input.repairOriginalTextInk),
    ...promptBoxes.flatMap((p) => [p.x, p.y, p.w, p.h]),
  );
  try {
    if (
      run(
        view,
        view.length,
        imageWidth,
        frame,
        frame.length,
        options,
        options.length,
        filled,
        filled.length,
        stats,
        stats.length,
      ) === 1
    ) {
      return {
        filled,
        filledArea: stats[0],
        promptCoverage: stats[1],
        edgeTouch: stats[2],
        hasUnrepairablePromptInk: !!stats[3],
      };
    }
  } catch (error) {
    disableRaster(error);
  }
}

export function tryBubbleBands(
  region: { width: number; height: number; mask: Uint8Array },
  horizontal: boolean,
  pitch: number,
) {
  const { width, height, mask } = region;
  if (
    mask.length < 1024 ||
    width * height !== mask.length ||
    !isRasterSize(width, height)
  )
    return;
  const scan = acquireRaster()?.bubbleBands;
  if (!scan) return;
  const count = Math.ceil((horizontal ? height : width) / pitch);
  if (!Number.isInteger(count) || count < 1 || count > 96) return;
  const pairs = new Uint32Array(count * 2);
  const plan = Uint32Array.of(Number(!horizontal), pitch);
  if (scan(width, mask, plan, pairs) === count) return pairs;
}
