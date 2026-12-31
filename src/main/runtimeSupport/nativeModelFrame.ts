import { acquireRaster } from "./nativeRasterBinding";
import { exactCrop, type Crop } from "./nativeScreen";

export function tryFrameOpacity(bitmap: Buffer) {
  if (bitmap.length < 4096) return;
  const status = acquireRaster()?.frameOpaque?.(bitmap.length / 4, bitmap);
  if (status === 1 || status === 0) return status === 1;
}

/** Only use with private scratch copies after a positive host channel-order probe. */
export function tryFrameSwap(pixels: Buffer, grayOnly: boolean) {
  if (pixels.length < 4096) return;
  const status = acquireRaster()?.frameSwap?.(
    pixels.length / 4,
    Uint32Array.of(Number(grayOnly)),
    pixels,
  );
  if (status === 1 || status === 0) return status === 1;
}

export function tryFrameStencil(
  pixels: Buffer,
  width: number,
  stencil: Uint8Array,
) {
  return (
    stencil.length >= 1024 &&
    acquireRaster()?.frameStencil?.(width, pixels, stencil) === 1
  );
}

export function inspectFrame(crop: Crop) {
  if (!exactCrop(crop)) return;
  switch (
    acquireRaster()?.frameInspect?.(crop.width, crop.original, crop.stencil)
  ) {
    case 0:
      return "missing";
    case 1:
      return "opaque";
    case 2:
      return "flatten";
    case 3:
      return "transparent";
  }
}

export function tryFrameReference(
  { width, original, stencil }: Crop,
  mark: boolean,
) {
  const apply = acquireRaster()?.frameGuide;
  if (!apply) return;
  const output = Buffer.allocUnsafe(original.length);
  if (
    apply(width, original, stencil, Uint32Array.of(Number(mark)), output) === 1
  )
    return output;
}
export function tryFramePad(
  source: Buffer,
  output: Buffer,
  stride: number,
  crop: { x: number; y: number; width: number; height: number },
) {
  const { x, y, width, height } = crop;
  const plan = Uint32Array.of(x, y, width, height);
  if (plan[0] !== x || plan[1] !== y || plan[2] !== width || plan[3] !== height)
    return false;
  return acquireRaster()?.framePad?.(stride, source, plan, output) === 1;
}
export function tryFrameGlow(crop: Crop, inkHeight: number) {
  if (
    !exactCrop(crop) ||
    !Number.isSafeInteger(inkHeight) ||
    inkHeight <= 0 ||
    inkHeight > crop.height
  )
    return;
  const status = acquireRaster()?.frameGlow?.(
    crop.width,
    crop.original,
    crop.stencil,
    Uint32Array.of(inkHeight),
  );
  if (status === 0) return null;
  if (status !== undefined) return status / 4;
}
export function tryFrameMask(
  mask: Uint8Array,
  width: number,
  height: number,
  target: { width: number; height: number },
  bitmap: Buffer,
) {
  if (
    width * height !== mask.length ||
    bitmap.length < 4096 ||
    !Number.isSafeInteger(height)
  )
    return false;
  const size = Uint32Array.of(target.width, target.height);
  if (size[0] !== target.width || size[1] !== target.height) return false;
  return acquireRaster()?.frameMask?.(width, mask, size, bitmap) === 1;
}
