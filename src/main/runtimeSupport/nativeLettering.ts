import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

function plane(mask: Uint8Array, width: number, height: number) {
  return (
    mask instanceof Uint8Array &&
    isPrivateView(mask) &&
    isRasterSize(width, height) &&
    mask.length === width * height &&
    mask.length >= 1024
  );
}

export function tryFollowInk(
  guide: Uint8Array,
  ink: Uint8Array,
  width: number,
  stroke: number,
) {
  const height = ink.length / width;
  if (
    !plane(ink, width, height) ||
    !plane(guide, width, height) ||
    !Number.isFinite(stroke) ||
    ink.length > 4_000_000
  )
    return;
  const warp = acquireRaster()?.followInk;
  if (!warp) return;
  const out = new Uint8Array(ink.length);
  try {
    if (warp(guide, ink, out, ink.length, width, stroke) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}

export function tryAlignInk(
  guide: Uint8Array,
  layer: Uint8Array,
  width: number,
  height: number,
  contrast: number,
) {
  if (
    !isRasterSize(width, height) ||
    !plane(layer, width * 4, height) ||
    guide.length !== layer.length ||
    !separate(guide, layer) ||
    !Number.isFinite(contrast) ||
    contrast <= 0 ||
    layer.length > 16_000_000
  )
    return false;
  const align = acquireRaster()?.alignInk;
  if (!align) return false;
  try {
    const status = align(guide, layer, layer.length, width, contrast);
    // A deliberate veto is a successful decision. Do not edit twice.
    return status === 1 || status === 0;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryGrowAlpha(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
) {
  if (
    !plane(mask, width, height) ||
    !Number.isSafeInteger(radius) ||
    radius < 0 ||
    radius > 65535
  )
    return;
  const expand = acquireRaster()?.growAlpha;
  if (!expand) return;
  const out = new Uint8Array(mask.length);
  try {
    if (expand(mask, out, mask.length, width, radius) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}
