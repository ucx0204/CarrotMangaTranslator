import { type PixelRect } from "../../shared/region";
import { acquireRaster } from "./nativeRasterBinding";
import { exactCrop, type Crop } from "./nativeScreen";

export function tryFrameOpacity(bitmap: Uint8Array) {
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

export function tryFrameCorner({
  width,
  height,
  source,
  crop,
  selected,
  generated,
}: {
  width: number;
  height: number;
  source: Buffer;
  crop: { x: number; y: number; w: number; h: number };
  selected: Uint8Array;
  generated: Buffer;
}) {
  const { x, y, w, h } = crop;
  if (
    ![x, y, w, h, width, height].every(Number.isSafeInteger) ||
    width * height * 4 !== source.length
  )
    return;
  const plan = Uint32Array.of(x, y, w, h);
  if (plan[0] !== x || plan[1] !== y || plan[2] !== w || plan[3] !== h) return;
  const status = acquireRaster()?.frameCorner?.(
    width,
    source,
    plan,
    selected,
    generated,
  );
  if (status === 0 || status === 1) return status === 1;
}

type TensorSize = { width: number; height: number };
export type TensorWindow = {
  frame: TensorSize;
  crop: TensorSize & { x: number; y: number };
};
export function rgbLayout({ frame, crop }: TensorWindow) {
  const { x, y, width, height } = crop;
  if (
    ![x, y, width, height, frame.width, frame.height].every(
      Number.isSafeInteger,
    ) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > frame.width ||
    y + height > frame.height ||
    frame.width * frame.height > 1024 ** 2
  )
    return;
  return Uint32Array.of(x, y, width, height);
}

export function tryFrameTensor(bytes: Buffer, geometry: TensorWindow) {
  const stage = acquireRaster()?.frameToTensor,
    plan = rgbLayout(geometry);
  if (!stage || !plan) return;
  const { width, height } = geometry.frame;
  const out = Buffer.allocUnsafe(width * height * 3);
  if (stage(width, bytes, plan, out) === 1) return out;
}

export function decodeFrameTensor(bytes: Buffer, geometry: TensorWindow) {
  const { frame, crop } = geometry;
  const plan = rgbLayout(geometry);
  if (!plan || bytes.length !== 3 * frame.width * frame.height)
    throw new Error("Ideogram 결과 크기가 요청과 다릅니다.");
  const out = Buffer.allocUnsafe(crop.width * crop.height * 4);
  if (acquireRaster()?.tensorToFrame?.(frame.width, bytes, plan, out) === 1)
    return out;
  // A host may have disabled its accelerator while waiting for the model.
  for (let y = 0, i = 0; y < crop.height; y++) {
    let p = ((y + crop.y) * frame.width + crop.x) * 3;
    for (let x = 0; x < crop.width; x++, p += 3, i += 4) {
      out[i] = bytes[p + 2];
      out[i + 1] = bytes[p + 1];
      out[i + 2] = bytes[p];
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Only Windows x64 CPU inference has been checked against this optimized graph. */
export function tryPriorGraph(size: number, source: Buffer) {
  const apply =
    process.platform === "win32" && process.arch === "x64"
      ? acquireRaster()?.priorGraph
      : undefined;
  if (!apply) return;
  const out = Buffer.allocUnsafe(source.length);
  const n = apply(size, source, out);
  if (n === 686454) return out.subarray(0, n);
}

export function packPriorMask(width: number, bitmap: Buffer, mask: Buffer) {
  if (acquireRaster()?.priorPack?.(width, mask, bitmap) === 1) return;
  for (let i = 0; i < bitmap.length; i += 4) bitmap[i + 3] = mask[i];
}

export function tryPriorTensors(
  width: number,
  bitmap: Uint8Array,
  channels: Float32Array,
  holes: Float32Array,
) {
  return acquireRaster()?.priorTensors?.(width, bitmap, channels, holes) === 1;
}

export function tryPriorCrop(
  width: number,
  tensor: Float32Array,
  bitmap: Uint8Array,
) {
  return acquireRaster()?.priorCrop?.(width, tensor, bitmap) === 1;
}

export function applyPriorMask(
  width: number,
  stencil: Buffer,
  rgb: Buffer,
  original: Buffer,
) {
  if (acquireRaster()?.priorApply?.(width, stencil, rgb, original) === 1)
    return;
  for (let i = 0; i < stencil.length; i += 4) {
    if (stencil[i] <= 127) continue;
    original[i] = rgb[i];
    original[i + 1] = rgb[i + 1];
    original[i + 2] = rgb[i + 2];
  }
}

export function tryJacketChannels(
  width: number,
  bitmap: Uint8Array,
  tensor: Float32Array,
) {
  return acquireRaster()?.jacketPlanes?.(width, bitmap, tensor) === 1;
}

export function tryJacketLines(
  width: number,
  probabilities: Float32Array,
  target: TensorSize,
) {
  const find = acquireRaster()?.jacketLines;
  if (!find) return;
  const size = Uint32Array.of(target.width, target.height);
  if (size[0] !== target.width || size[1] !== target.height) return;
  const slots = new Uint32Array(2048 * 4);
  const n = find(width, probabilities, size, slots);
  if (n === undefined) return;
  const result: PixelRect[] = [];
  for (let i = 0; i < 4 * n; i += 4)
    result.push({
      x: slots[i],
      y: slots[i + 1],
      w: slots[i + 2],
      h: slots[i + 3],
    });
  return result;
}

export function compactJacket(width: number, bitmap: Buffer) {
  const apply = acquireRaster()?.jacketGray;
  if (!apply) return bitmap;
  const gray = new Uint8Array(bitmap.length / 4);
  return apply(width, bitmap, gray) === 1 ? gray : bitmap;
}

export function tryFrameSolidMask(width: number, mask: Uint8Array) {
  const apply = acquireRaster()?.frameSolidMask;
  if (!apply) return;
  const stencil = new Uint8Array(mask.length);
  const bounds = new Uint32Array(4);
  const status = apply(width, mask, stencil, bounds);
  if (status === undefined) return;
  const [x, y, w, h] = bounds;
  return { stencil, inkBounds: status === 1 ? { x, y, w, h } : null };
}

export function tryConditionInk(
  width: number,
  mask: Uint8Array,
  radius: number,
) {
  const apply = acquireRaster()?.conditionInk;
  if (!apply || mask.length < 1024) return;
  const closed = new Uint8Array(mask.length);
  if (apply(width, mask, Uint32Array.of(radius), closed) === 1) return closed;
}

// The image has already been resized with the app's normal color management.
// Keep half-pixel nearest-neighbor sampling for its paired binary condition.
export function conditionReferences(
  source: Buffer,
  mask: Uint8Array,
  size: TensorSize,
  target: TensorSize,
): [Buffer, Buffer] | undefined {
  const rgb = tryFrameTensor(source, {
    frame: target,
    crop: { ...target, x: 0, y: 0 },
  });
  if (rgb) return pairConditionRgb(rgb, mask, size, target);
}

export function pairConditionRgb(
  rgb: Buffer,
  mask: Uint8Array,
  size: TensorSize,
  target: TensorSize,
): [Buffer, Buffer] | undefined {
  const render = acquireRaster()?.conditionRgb;
  if (
    !render ||
    mask.length !== size.width * size.height ||
    rgb.length !== target.width * target.height * 3
  )
    return;
  const pixels = Buffer.allocUnsafe(rgb.length);
  const plan = Uint32Array.of(target.width, target.height);
  if (render(size.width, mask, plan, pixels) === 1) return [rgb, pixels];
}

export function packControlRgb(bitmap: Buffer, size: TensorSize) {
  const core = acquireRaster();
  if (!core || bitmap.length !== 4 * size.width * size.height) return;
  const channels = core.pageChannels?.(size.width, bitmap);
  if (channels === 1) {
    const gray = Buffer.allocUnsafe(size.width * size.height);
    if (core.jacketGray?.(size.width, bitmap, gray) === 1) return gray;
  }
  if (channels === 3)
    return tryFrameTensor(bitmap, {
      frame: size,
      crop: { ...size, x: 0, y: 0 },
    });
}

export function conditionPlane(
  mask: Uint8Array,
  size: TensorSize,
  target: TensorSize,
) {
  const apply = acquireRaster()?.conditionMono;
  if (
    !apply ||
    mask.length !== size.width * size.height ||
    target.width * target.height > 1024 ** 2
  )
    return;
  const gray = Buffer.allocUnsafe(target.width * target.height);
  if (
    apply(
      size.width,
      mask,
      Uint32Array.of(target.width, target.height),
      gray,
    ) === 1
  )
    return gray;
}
