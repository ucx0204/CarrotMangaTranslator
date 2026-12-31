import { tryPastePaper } from "./nativePaper";
import type { PixelRect } from "../../shared/region";
import { nativeBitmapView, isRasterRect } from "./nativeRaster";
import { acquireRaster } from "./nativeRasterBinding";
import { pairFrames, isBytePlane } from "./nativeWindows";

function localFocus(bounds: PixelRect, focus: PixelRect) {
  if (
    !isRasterRect(focus) ||
    focus.x < bounds.x ||
    focus.y < bounds.y ||
    focus.x + focus.w > bounds.x + bounds.w ||
    focus.y + focus.h > bounds.y + bounds.h
  )
    return;
  return [focus.x - bounds.x, focus.y - bounds.y, focus.w, focus.h];
}

export function tryCaptionStrips(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  selected: PixelRect,
  mask: Uint8Array,
) {
  const read = acquireRaster()?.captionStrips;
  if (!read || mask.length > 4_000_000 || !isBytePlane(mask, bounds)) return;
  const frame = nativeBitmapView(bitmap, stride, bounds);
  const target = localFocus(bounds, selected);
  if (!frame || !target) return;
  const data = new Uint8Array(mask.length),
    levels = new Uint8Array(mask.length);
  const status = read(
    bounds.w,
    frame,
    mask,
    Uint32Array.of(stride, ...target),
    data,
    levels,
  );
  if (status === 0) return null;
  if (status !== undefined && status <= 256)
    return { bounds, data, levels, level: status - 1 };
}

export function tryCaptionRings(
  gray: Uint8Array,
  mask: Uint8Array,
  bounds: PixelRect,
  selected: PixelRect,
) {
  const read = acquireRaster()?.captionRings;
  if (!read || mask.length > 4_000_000 || !isBytePlane(mask, bounds)) return;
  const target = localFocus(bounds, selected);
  if (!target) return;
  const data = new Uint8Array(mask.length);
  const status = read(bounds.w, gray, mask, Uint32Array.from(target), data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryCaptionColumn(
  gray: Uint8Array,
  raw: Uint8Array,
  bounds: PixelRect,
  selection: PixelRect,
  left: number,
) {
  const read = acquireRaster()?.captionColumn;
  if (
    !read ||
    !isBytePlane(raw, bounds) ||
    raw.length > 4_000_000 ||
    !Number.isSafeInteger(left) ||
    left < bounds.x ||
    left >= bounds.x + bounds.w
  )
    return;
  const target = localFocus(bounds, selection);
  if (!target) return;
  const data = new Uint8Array(raw.length);
  const status = read(
    bounds.w,
    gray,
    raw,
    Uint32Array.of(...target, left - bounds.x),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function trySharedBalloon(
  tones: Uint8Array,
  boxes: PixelRect[],
  joint: PixelRect,
  frame: PixelRect,
  detected: Uint8Array,
) {
  const read = acquireRaster()?.sharedBalloon;
  if (
    !read ||
    !isBytePlane(tones, frame) ||
    tones.length > 4_000_000 ||
    !isRasterRect(joint) ||
    boxes.length > 32 ||
    !boxes.every(isRasterRect)
  )
    return;
  const plan = Uint32Array.of(
    ...pairFrames(frame, joint),
    ...boxes.flatMap((b) => [b.x, b.y, b.w, b.h]),
  );
  const data = new Uint8Array(tones.length);
  const status = read(frame.w, tones, detected, plan, data);
  if (status === 0) return null;
  if (status === 1) return { bounds: frame, data };
}
export function tryPeerTips(
  tones: Uint8Array,
  frame: PixelRect,
  peer: PixelRect,
  selected: Uint8Array,
) {
  const read = acquireRaster()?.peerTips;
  if (
    !read ||
    !isBytePlane(tones, frame) ||
    tones.length > 4_000_000 ||
    !isRasterRect(peer)
  )
    return;
  const data = new Uint8Array(tones.length);
  if (read(frame.w, tones, selected, pairFrames(frame, peer), data) === 1)
    return data;
}
export function tryExtendPrint(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  selected: PixelRect,
  detected: Uint8Array,
  mask: Uint8Array,
  mode: "holes" | "exterior",
) {
  const extend = acquireRaster()?.extendPrint;
  if (
    !extend ||
    !isBytePlane(detected, bounds) ||
    detected.length > 4_000_000 ||
    !isRasterRect(selected)
  )
    return;
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (!page) return;
  const plan = Uint32Array.of(
    stride,
    Number(mode === "exterior"),
    ...pairFrames(bounds, selected),
  );
  const data = new Uint8Array(detected.length);
  const status = extend(bounds.w, page, detected, mask, plan, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryIsolatedType(
  bitmap: Buffer,
  stride: number,
  rect: PixelRect,
  detected: Uint8Array,
  owned: Uint8Array,
  reach: Float32Array,
) {
  const read = acquireRaster()?.isolatedType;
  if (!read || !isBytePlane(detected, rect) || detected.length > 4_000_000)
    return;
  const page = nativeBitmapView(bitmap, stride, rect);
  if (!page) return;
  const status = read(
    rect.w,
    page,
    detected,
    owned,
    reach,
    Uint32Array.of(stride),
  );
  if (status !== undefined) return status === 1;
}
export function trySubtitleRules(
  gray: Uint8Array,
  ink: Uint8Array,
  bounds: PixelRect,
) {
  const read = acquireRaster()?.subtitleRules;
  if (!read || !isBytePlane(ink, bounds) || ink.length > 120000) return;
  const data = new Uint8Array(ink.length);
  const status = read(bounds.w, gray, ink, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryPublisherRibbon(
  gray: Uint8Array,
  bounds: PixelRect,
  rect: PixelRect,
) {
  const read = acquireRaster()?.publisherRibbon;
  if (
    !read ||
    !isBytePlane(gray, bounds) ||
    gray.length > 4_000_000 ||
    !isRasterRect(rect)
  )
    return;
  const data = new Uint8Array(gray.length);
  const status = read(
    bounds.w,
    gray,
    Uint32Array.of(rect.x, rect.y, rect.w, rect.h),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryCaptionBand(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  target: PixelRect,
  gray: Uint8Array,
  marked: Uint8Array,
) {
  const read = acquireRaster()?.captionBand;
  if (!read || !isBytePlane(gray, bounds) || gray.length > 4_000_000) return;
  const frame = nativeBitmapView(bitmap, stride, bounds);
  const focus = localFocus(bounds, target);
  if (!frame || !focus) return;
  const data = new Uint8Array(gray.length),
    stats = new Uint32Array(3);
  const status = read(
    bounds.w,
    frame,
    gray,
    marked,
    Uint32Array.of(stride, ...focus),
    data,
    stats,
  );
  if (status === 0) return null;
  const [start, h, level] = stats;
  if (status === 1 && h > 0 && start + h <= bounds.h && level <= 255)
    return {
      bounds: { ...bounds, y: bounds.y + start, h },
      level,
      data: data.slice(0, h * bounds.w),
    };
}
type Caption = {
  bounds: PixelRect;
  data: Uint8Array;
  level: number;
  levels?: Uint8Array;
};
function validCaption({ level, bounds, data }: Caption) {
  return (
    Number.isInteger(level) &&
    level >= 0 &&
    level <= 255 &&
    data.length <= 4_000_000 &&
    isBytePlane(data, bounds)
  );
}
export function tryRefineCaption(
  source: Buffer,
  prediction: Buffer,
  stride: number,
  caption: Caption,
) {
  const read = acquireRaster()?.refineCaption;
  const { bounds, data, level, levels } = caption;
  if (!read || !validCaption(caption)) return;
  const original = nativeBitmapView(source, stride, bounds),
    decoded = nativeBitmapView(prediction, stride, bounds);
  if (!original || !decoded) return;
  const pixels = new Uint8Array(3 * data.length);
  const plan = Uint32Array.of(stride, level, Number(!!levels));
  const status = read(
    bounds.w,
    original,
    decoded,
    data,
    levels ?? data,
    plan,
    pixels,
  );
  if (status === 0) return null;
  if (status !== 1) return;
  const out = Buffer.from(source);
  if (tryPastePaper({ bounds, data, pixels }, out, stride)) return out;
}
