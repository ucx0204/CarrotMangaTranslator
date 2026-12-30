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

export function isRasterRect({ x, y, w, h }: PixelRect) {
  return (
    [x, y, w, h].every(Number.isSafeInteger) &&
    x >= 0 &&
    y >= 0 &&
    w > 0 &&
    h > 0 &&
    x + w <= 0x7fffffff &&
    y + h <= 0x7fffffff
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
  const frames = Uint32Array.of(
    bounds.x,
    bounds.y,
    bounds.w,
    bounds.h,
    target.x,
    target.y,
    target.w,
    target.h,
  );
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

function gridInfo(
  mask: KoharuInstanceMask,
  page: { width: number; height: number },
) {
  if (
    !isRasterSize(mask.width, mask.height) ||
    !isRasterSize(page.width, page.height)
  )
    return;
  const { strip } = mask;
  const data = [
    page.width,
    page.height,
    mask.width,
    strip?.rows ?? mask.height,
    strip?.first ?? 0,
    strip?.y ?? 0,
    strip?.height ?? page.height,
  ];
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
  const data = gridInfo(mask, page);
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
