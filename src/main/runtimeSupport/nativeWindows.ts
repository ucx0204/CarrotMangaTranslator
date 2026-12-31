import { type BBox } from "../../shared/textTypes";
import { type RefinedBubbleRegion } from "../bubbleLayout/bubbleMaskTypes";
import { isRasterRect } from "./nativeRaster";
import type { BubbleLayout } from "../../shared/bubbleLayout";
import type { PixelRect } from "../../shared/region";
import type { KoharuInstanceMask } from "../bubbleLayout/contracts";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";

export function isRasterSize(width: number, height: number, max = 65535) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    Math.min(width, height) > 0 &&
    Math.max(width, height) <= max
  );
}

export function isBytePlane(view: Uint8Array, rect: PixelRect) {
  return (
    view instanceof Uint8Array &&
    isPrivateView(view) &&
    isRasterRect(rect) &&
    view.length === rect.w * rect.h
  );
}

export function tryProjectMask(
  source: Uint8Array,
  bounds: PixelRect,
  output: Uint8Array,
  target: PixelRect,
) {
  if (
    Math.min(source.length, output.length) < 4096 ||
    !isBytePlane(source, bounds) ||
    !isBytePlane(output, target) ||
    source.buffer === output.buffer
  )
    return false;
  const project = acquireRaster()?.projectMask;
  if (!project) return false;
  const frames = pairFrames(bounds, target);
  try {
    return (
      project(
        source,
        source.length,
        output,
        output.length,
        frames,
        frames.length,
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

function boundsSource(source: Uint8Array, width: number, rect: PixelRect) {
  return (
    rect.w * rect.h >= 4096 &&
    isRasterRect(rect) &&
    source instanceof Uint8Array &&
    isPrivateView(source) &&
    isRasterSize(width, source.length / width) &&
    width >= rect.x + rect.w &&
    rect.y + rect.h <= source.length / width
  );
}

export function tryMaskBounds(
  source: Uint8Array,
  width: number,
  rect: PixelRect,
) {
  const { x, y, w, h } = rect;
  if (!boundsSource(source, width, rect)) return;
  const scan = acquireRaster()?.maskBounds;
  if (!scan) return;
  const frame = Uint32Array.of(x, y, w, h);
  try {
    const status = scan(source, source.length, width, frame, frame.length);
    if (status === 0) return null;
    if (status === 1) {
      const [left, top, rw, rh] = frame;
      const result = { x: left, y: top, w: rw, h: rh };
      if (
        isRasterRect(result) &&
        left >= x &&
        top >= y &&
        left + rw <= x + w &&
        top + rh <= y + h
      )
        return result;
    }
  } catch (error) {
    disableRaster(error);
  }
}

export function gridInfo(
  mask: KoharuInstanceMask,
  page: { width: number; height: number },
  acceptTile = false,
) {
  if (
    !isRasterSize(mask.width, mask.height) ||
    !isRasterSize(page.width, page.height)
  )
    return;
  const { strip } = mask;
  const data = [page.width, page.height, mask.width];
  if (strip) data.push(strip.rows, strip.first, strip.y, strip.height);
  else data.push(mask.height, 0, 0, page.height);
  if (strip?.columns) {
    if (!acceptTile) return;
    data.push(strip.columns.total, strip.columns.first);
  }
  if (data.every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 0x7fffffff))
    return data;
}

function privateLogits(mask: KoharuInstanceMask, output: Uint8Array) {
  const { logits } = mask;
  return (
    logits instanceof Float32Array &&
    isPrivateView(logits) &&
    separate(output, logits) &&
    logits.length === mask.width * mask.height
  );
}

// Retain strip coordinates in the detector grid. A single source pixel
// matters at the top and bottom edge of a vertically split page.
export function tryInstanceMask(
  output: Uint8Array | undefined,
  bounds: PixelRect,
  mask: KoharuInstanceMask,
  page: { width: number; height: number },
  clip: PixelRect,
) {
  const { logits } = mask;
  if (
    !output ||
    clip.w * clip.h < 1024 ||
    !isBytePlane(output, bounds) ||
    !isRasterRect(clip) ||
    !privateLogits(mask, output)
  )
    return;
  const data = gridInfo(mask, page, true);
  if (!data) return;
  const sample = acquireRaster()?.instanceMask;
  if (!sample) return;
  const plan = Uint32Array.of(
    bounds.x,
    bounds.y,
    bounds.w,
    bounds.h,
    clip.x,
    clip.y,
    clip.w,
    clip.h,
    ...data,
  );
  try {
    const status = sample(
      logits,
      logits.length,
      output,
      output.length,
      plan,
      plan.length,
    );
    if (status === 0 || status === 1) return status === 1;
  } catch (error) {
    disableRaster(error);
  }
}
export function trySquareDilation(
  mask: Uint8Array,
  width: number,
  radius: number,
) {
  if (
    mask.length < 4096 ||
    !(mask instanceof Uint8Array) ||
    !isPrivateView(mask) ||
    !isRasterSize(width, mask.length / width) ||
    !Number.isSafeInteger(radius) ||
    radius <= 0 ||
    radius > 65535
  )
    return;
  const square = acquireRaster()?.square;
  if (!square) return;
  const out = new Uint8Array(mask.length);
  try {
    if (square(mask, out, mask.length, width, radius) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}

export type Window = { bounds: PixelRect; data: Uint8Array };

export function pairFrames(a: PixelRect, b: PixelRect) {
  return Uint32Array.of(a.x, a.y, a.w, a.h, b.x, b.y, b.w, b.h);
}

export function tryWindowCrop(
  source: Uint8Array,
  stride: number,
  rect: PixelRect,
  dst: Uint8Array,
  mode: "isolate" | "mask" | "bitmap",
) {
  if (rect.h < 8 || rect.w * rect.h < 1024 || !isRasterRect(rect)) return false;
  const channels = mode === "isolate" ? 0 : mode === "bitmap" ? 4 : 1;
  const params = Uint32Array.of(rect.x, rect.y, rect.w, rect.h, channels);
  return acquireRaster()?.windowCrop?.(stride, source, params, dst) === 1;
}

export function tryWindowIntersection(left: Window, right: Window) {
  const bounds = left.bounds;
  if (
    left.data.length < 1024 ||
    !isBytePlane(left.data, bounds) ||
    !isBytePlane(right.data, right.bounds)
  )
    return;
  const intersect = acquireRaster()?.windowIntersection;
  if (!intersect) return;
  const data = new Uint8Array(left.data.length);
  const status = intersect(
    bounds.w,
    left.data,
    right.data,
    pairFrames(bounds, right.bounds),
    data,
  );
  if (status !== undefined) return { bounds, data };
}

export function tryWindowUnion(left: Window, right: Window, box: PixelRect) {
  const n = box.w * box.h;
  if (
    n < 1024 ||
    n > 4_000_000 ||
    !isBytePlane(left.data, left.bounds) ||
    !isBytePlane(right.data, right.bounds)
  )
    return;
  const combine = acquireRaster()?.windowUnion;
  if (!combine) return;
  const data = new Uint8Array(n),
    words = new Uint32Array(4);
  const status = combine(
    box.w,
    left.data,
    right.data,
    pairFrames(left.bounds, right.bounds),
    data,
    words,
  );
  if (status !== 1) return;
  const [x, y, w, h] = words;
  const bounds = { x, y, w, h };
  if (!isRasterRect(bounds) || w * h > n) return;
  return { bounds, data: w * h === n ? data : data.slice(0, w * h) };
}

export function tryBubbleSpans(
  layout: BubbleLayout,
  bounds: PixelRect,
  box: PixelRect,
  data: Uint8Array,
) {
  if (data.length < 1024 || !isRasterRect(bounds)) return;
  const fill = acquireRaster()?.windowSpans;
  if (!fill) return;
  const count = layout.regions.reduce((sum, r) => sum + r.spans.length, 0);
  const spans = new Float64Array(count * 4);
  let offset = 0;
  for (const region of layout.regions) {
    for (const span of region.spans) {
      spans[offset++] = span.blockStart;
      spans[offset++] = span.blockEnd;
      spans[offset++] = span.inlineStart;
      spans[offset++] = span.inlineEnd;
    }
  }
  const args = Uint32Array.of(
    bounds.x,
    bounds.y,
    bounds.w,
    bounds.h,
    Number(layout.direction === "horizontal"),
  );
  const render = Float64Array.of(box.x, box.y, box.w, box.h);
  const status = fill(bounds.w, args, render, spans, data);
  if (status !== undefined) return status === 1;
}

export function tryLayoutRegions(
  mask: KoharuInstanceMask,
  crop: { x: number; y: number; width: number; height: number },
  options: {
    imageWidth: number;
    imageHeight: number;
    promptBoxes: readonly BBox[];
    sourceEraseMask?: boolean;
  },
) {
  const { x, y, width: w, height: h } = crop;
  const { imageWidth: width, imageHeight: height, promptBoxes } = options;
  const refine = acquireRaster()?.layoutRegions;
  if (
    !refine ||
    w * h < 1024 ||
    w * h > 16_777_216 ||
    !isRasterRect({ x, y, w, h }) ||
    !promptBoxes.length ||
    promptBoxes.length > 128
  )
    return;
  const grid = gridInfo(mask, { width, height });
  if (!grid) return;
  const output = new Uint8Array(w * h);
  if (!privateLogits(mask, output)) return;
  const plan = Uint32Array.of(
    x,
    y,
    w,
    h,
    ...grid,
    Number(!!options.sourceEraseMask),
  );
  const prompts = Float64Array.of(
    ...promptBoxes.flatMap((p) => [p.x, p.y, p.w, p.h]),
  );
  const notes = new Float64Array(21);
  const count = refine(w, mask.logits, plan, prompts, output, notes);
  return unpackLayoutRegions(output, notes, count, x, y);
}
function unpackLayoutRegions(
  output: Uint8Array,
  notes: Float64Array,
  count: number | undefined,
  x: number,
  y: number,
) {
  if (count === 0) return null;
  if (count === undefined || count > 4) return;
  const regions: RefinedBubbleRegion[] = [];
  let offset = 0;
  for (let i = 1; i <= 5 * count; i += 5) {
    const width = notes[i + 2],
      height = notes[i + 3],
      end = offset + width * height;
    const bounds = {
      x: x + notes[i],
      y: y + notes[i + 1],
      w: width,
      h: height,
    };
    if (end > output.length || !isRasterRect(bounds)) return;
    regions.push({
      width,
      height,
      bounds,
      area: notes[i + 4],
      mask: output.subarray(offset, end),
    });
    offset = end;
  }
  return { regions, promptCoverage: notes[0] };
}
