import { isRasterRect } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";
import type {
  Raster,
  GrayRaster,
} from "../pipeline/codexTypesettingPixelSampling";
import type { TypesettingTransform as Transform } from "../pipeline/codexTypesettingSeamRegistration";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

function privateCrop(image: GrayRaster | Raster, channels: number) {
  const { width, height, data } = image;
  return (
    isRasterSize(width, height) &&
    data.length === width * height * channels &&
    (channels === 1
      ? data instanceof Float32Array
      : data instanceof Uint8Array) &&
    isPrivateView(data)
  );
}

function eligible(
  image: GrayRaster | Raster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const n = image.width * image.height;
  return (
    n >= 1024 &&
    n <= 4_000_000 &&
    isRasterRect(erase) &&
    erase.x + erase.w <= image.width &&
    erase.y + erase.h <= image.height &&
    (!mask ||
      (mask instanceof Uint8Array && mask.length === n && isPrivateView(mask)))
  );
}

function readFit(data: Float64Array): Transform | undefined {
  const [dx, dy, scale, spacing, columns, rows] = data;
  if (![dx, dy, scale].every(Number.isFinite) || scale <= 0) return;
  if (!spacing) return { dx, dy, scale };
  if (!isRasterSize(columns, rows) || 6 + columns * rows * 2 !== data.length)
    return;
  const offsets = Array.from({ length: columns * rows }, (_, i) => {
    const x = data[6 + 2 * i],
      y = data[7 + 2 * i];
    return Number.isFinite(x) && Number.isFinite(y) ? { dx: x, dy: y } : null;
  });
  return { dx, dy, scale, seams: { spacing, columns, rows, offsets } };
}

function validFit(a: GrayRaster, b: GrayRaster) {
  return (
    privateCrop(a, 1) &&
    privateCrop(b, 1) &&
    a.width === b.width &&
    a.height === b.height
  );
}

function optionalSize(view?: Uint8Array | Float64Array) {
  return view?.length ?? 0;
}

export function tryFitRegistration(
  source: GrayRaster,
  candidate: GrayRaster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const { width, height, data } = source;
  if (!validFit(source, candidate) || !eligible(source, erase, mask)) return;
  const fit = acquireRaster()?.fitRegistration;
  if (!fit) return;
  const step = Math.max(24, Math.ceil(Math.sqrt(data.length / 256)));
  const cells = mask
    ? (Math.ceil((width - 1) / step) + 1) * (Math.ceil((height - 1) / step) + 1)
    : 0;
  const result = new Float64Array(6 + 2 * cells);
  const frame = Uint32Array.of(erase.x, erase.y, erase.w, erase.h);
  try {
    if (
      fit(
        data,
        candidate.data,
        data.length,
        width,
        frame,
        frame.length,
        mask ?? null,
        optionalSize(mask),
        result,
        result.length,
      ) === 1
    )
      return readFit(result);
  } catch (error) {
    disableRaster(error);
  }
}

function packWarp({ dx, dy, scale, seams }: Transform) {
  if (!seams) return Float64Array.of(dx, dy, scale, 0, 0, 0);
  const { spacing, columns, rows, offsets } = seams;
  if (columns * rows !== offsets.length || offsets.length > 16384) return;
  const data = new Float64Array(6 + 2 * offsets.length);
  data.set([dx, dy, scale, spacing, columns, rows]);
  offsets.forEach((v, i) => {
    data[6 + 2 * i] = v?.dx ?? NaN;
    data[7 + 2 * i] = v?.dy ?? NaN;
  });
  return data;
}

function privateTarget(
  base: Raster,
  generated: Raster,
  opacity?: Float64Array,
) {
  return (
    privateCrop(base, 4) &&
    privateCrop(generated, 4) &&
    base.data.buffer !== generated.data.buffer &&
    (!opacity ||
      (opacity instanceof Float64Array &&
        isPrivateView(opacity) &&
        opacity.buffer !== base.data.buffer))
  );
}

export function tryCompositeRegistered(
  base: Raster,
  generated: Raster,
  erase: PixelRect,
  offset: { x: number; y: number },
  transform: Transform,
  mask?: Uint8Array,
  opacity?: Float64Array,
) {
  const x = erase.x + offset.x,
    y = erase.y + offset.y;
  if (
    !privateTarget(base, generated, opacity) ||
    !eligible(generated, erase, mask) ||
    !isRasterRect({ ...erase, x, y })
  )
    return false;
  const paint = acquireRaster()?.compositeRegistered;
  if (!paint) return false;
  const warp = packWarp(transform);
  if (!warp) return false;
  const rect = Uint32Array.of(
    erase.x,
    erase.y,
    erase.w,
    erase.h,
    generated.width,
    base.width,
    x,
    y,
  );
  try {
    return (
      paint(
        base.data,
        base.data.length,
        generated.data,
        generated.data.length,
        rect,
        rect.length,
        warp,
        warp.length,
        mask ?? null,
        optionalSize(mask),
        opacity ?? null,
        optionalSize(opacity),
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}
