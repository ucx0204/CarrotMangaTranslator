import { nativeBitmapView, isRasterRect } from "./nativeRaster";
import { acquireRaster } from "./nativeRasterBinding";
import type { PixelRect } from "../../shared/region";
import {
  type Window as MaskWindow,
  isBytePlane,
  pairFrames,
  isRasterSize,
} from "./nativeWindows";

function screenPoints(
  width: number,
  levels: ArrayLike<number>,
  bank: Uint8Array,
  points: number[],
) {
  if (
    !isRasterSize(width, bank.length / width) ||
    levels.length !== bank.length ||
    points.length < 100 ||
    points.length > 65535
  )
    return;
  const indices = new Uint32Array(points.length);
  for (let i = 0; i < indices.length; i++) {
    indices[i] = points[i];
    if (indices[i] !== points[i] || indices[i] >= bank.length) return;
  }
  return indices;
}

export function tryScreenOffsets(
  width: number,
  levels: ArrayLike<number>,
  bank: Uint8Array,
  points: number[],
  center: number,
) {
  const lib = acquireRaster();
  if (!lib) return;
  const ids = screenPoints(width, levels, bank, points);
  if (!ids) return;
  const out = new Float64Array(130 * 3);
  const mean = Float64Array.of(center);
  const count =
    levels instanceof Uint8Array
      ? lib.screenOffsets?.(width, levels, bank, ids, mean, out)
      : levels instanceof Float32Array
        ? lib.toneOffsets?.(width, levels, bank, ids, mean, out)
        : undefined;
  if (count === undefined || count > 130) return;
  return Array.from({ length: count }, (_, i) => ({
    dx: out[3 * i],
    dy: out[3 * i + 1],
    cost: out[3 * i + 2],
  }));
}

export function tryScreenPitch(
  width: number,
  levels: Uint8Array,
  bank: Uint8Array,
  points: number[],
  center: number,
) {
  const pitch = acquireRaster()?.screenPitch;
  if (!pitch) return;
  const ids = screenPoints(width, levels, bank, points);
  if (ids) return pitch(width, levels, bank, ids, Float64Array.of(center));
}

export type Crop = {
  width: number;
  height: number;
  stencil: Uint8Array;
  original: Buffer;
};
export function exactCrop({ width, height, stencil, original }: Crop) {
  return (
    isRasterSize(width, height) &&
    width * height === stencil.length &&
    original.length === stencil.length * 4
  );
}
export function tryLattice(crop: Crop, decoded: Buffer, pixels?: Buffer) {
  const lib = acquireRaster();
  if (!lib || !exactCrop(crop)) return;
  const { width, original, stencil } = crop;
  const field = new Uint8Array(40 * 40);
  const stats = new Uint32Array(5 + 256);
  const status = pixels
    ? lib.restoreLattice?.(
        width,
        original,
        stencil,
        decoded,
        field,
        stats,
        pixels,
      )
    : lib.measureLattice?.(width, original, stencil, decoded, field, stats);
  if (status === undefined) return;
  if (!status) return null;
  const [xStep, yStep, damage, dot, paper] = stats;
  return {
    field: field.slice(0, xStep * yStep),
    xStep,
    yStep,
    damage,
    dot,
    paper,
    hist: stats.slice(5),
  };
}
export function tryScreenRule(crop: Crop, level: number) {
  const estimate = acquireRaster()?.screenRule;
  if (
    !estimate ||
    !exactCrop(crop) ||
    !Number.isInteger(level) ||
    level < 0 ||
    level > 255
  )
    return;
  const out = new Float64Array(3);
  const status = estimate(
    crop.width,
    crop.original,
    crop.stencil,
    Uint8Array.of(level),
    out,
  );
  if (status !== undefined)
    return status ? { x: out[0], y: out[1], score: out[2] } : null;
}
type Size = { width: number; height: number };

function screenPage(bitmap: Buffer, size: Size, bounds: PixelRect) {
  return (
    isRasterSize(size.width, size.height) &&
    bitmap.length === 4 * size.width * size.height &&
    isRasterRect(bounds) &&
    bounds.w * bounds.h <= 4_000_000
  );
}
export function tryFramedScreen(
  bitmap: Buffer,
  size: Size,
  instance: MaskWindow,
  owner: MaskWindow,
  bounds: PixelRect,
) {
  const read = acquireRaster()?.framedScreen;
  if (
    !read ||
    !screenPage(bitmap, size, bounds) ||
    !isBytePlane(instance.data, instance.bounds) ||
    !isBytePlane(owner.data, owner.bounds)
  )
    return;
  const plan = Uint32Array.of(
    ...pairFrames(owner.bounds, instance.bounds),
    bounds.x,
    bounds.y,
    bounds.w,
    bounds.h,
  );
  const data = new Uint8Array(bounds.w * bounds.h);
  const status = read(
    size.width,
    bitmap,
    instance.data,
    owner.data,
    plan,
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryRuledGutter(
  bitmap: Buffer,
  size: Size,
  box: PixelRect,
  bounds: PixelRect,
  core: Uint8Array,
) {
  const read = acquireRaster()?.ruledGutter;
  if (
    !read ||
    !screenPage(bitmap, size, bounds) ||
    !isRasterRect(box) ||
    !isBytePlane(core, bounds)
  )
    return;
  const data = new Uint8Array(core.length);
  const status = read(size.width, bitmap, core, pairFrames(bounds, box), data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryScreenAverage(
  values: Float32Array,
  bounds: PixelRect,
  tmp: Float32Array,
  r: number,
) {
  if (
    !Number.isInteger(r) ||
    r < 0 ||
    r > 64 ||
    values.length !== bounds.w * bounds.h ||
    values.length < 512
  )
    return false;
  return (
    acquireRaster()?.screenAverage?.(
      bounds.w,
      Uint32Array.of(r),
      values,
      tmp,
    ) === 1
  );
}
export function tryScreenDensity(
  f: MaskWindow & { ink: Uint8Array; distance: Float32Array; radius: number },
  low: Float32Array,
  tmp: Float32Array,
) {
  const read = acquireRaster()?.screenDensity;
  if (
    !read ||
    !isBytePlane(f.data, f.bounds) ||
    low.length > 1_048_576 ||
    low.length !== f.data.length
  )
    return;
  const density = new Float32Array(low.length);
  const status = read(
    f.bounds.w,
    f.ink,
    f.data,
    low,
    f.distance,
    Float64Array.of(f.radius),
    density,
    tmp,
  );
  if (status === 0) return null;
  if (status === 1) return density;
}
type ScreenFit = {
  shades: Float32Array;
  center: number;
  gain: number;
  basis: { x: number; y: number }[];
};
export function tryScreenPrediction(width: number, n: number, fit: ScreenFit) {
  const predict = acquireRaster()?.screenPredict;
  if (!predict || n > 4_000_000) return;
  const [a, b] = fit.basis;
  if (!a || !b) return;
  const out = new Uint8Array(n);
  const params = Float64Array.of(a.x, a.y, b.x, b.y, fit.center, fit.gain);
  if (predict(width, fit.shades, params, out) === 1) return out;
}
export function tryDotMargins(
  bitmap: Buffer,
  width: number,
  word: PixelRect,
  { bounds, pixels }: MaskWindow & { pixels: Uint8Array },
) {
  const read = acquireRaster()?.dotMargins;
  if (!read || !isRasterRect(word)) return;
  const crop = nativeBitmapView(bitmap, width, bounds);
  if (!crop) return;
  const status = read(width, crop, pixels, pairFrames(bounds, word));
  if (status !== undefined) return status === 1;
}
type DottedField = {
  gray: Uint8Array;
  patch: MaskWindow;
  word: PixelRect;
  box: readonly number[];
  owner: MaskWindow;
  balloon: MaskWindow;
  distance: Float32Array;
  radius: number;
};

export function tryDotRestore(
  f: DottedField,
  screen: { prediction: Uint8Array; level: number },
) {
  const read = acquireRaster()?.dotRestore;
  const { patch, word, owner, balloon, gray } = f;
  const { bounds } = patch;
  if (
    !read ||
    gray.length > 65536 ||
    !isBytePlane(gray, bounds) ||
    !isRasterRect(word) ||
    !isRasterRect(owner.bounds) ||
    !isRasterRect(balloon.bounds)
  )
    return;
  const rects = Uint32Array.of(
    ...pairFrames(bounds, word),
    ...pairFrames(owner.bounds, balloon.bounds),
  );
  const params = Float64Array.of(...f.box, f.radius, screen.level);
  const data = new Uint8Array(gray.length),
    pixels = new Uint8Array(gray.length * 3);
  const status = read(
    bounds.w,
    gray,
    screen.prediction,
    patch.data,
    owner.data,
    balloon.data,
    f.distance,
    rects,
    params,
    data,
    pixels,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data, pixels };
}

export function tryKnownPaper(crop: Crop) {
  if (!exactCrop(crop) || crop.stencil.length < 1024) return;
  const read = acquireRaster()?.knownPaper;
  if (!read) return;
  const known = new Uint8Array(crop.stencil.length);
  const status = read(crop.width, crop.original, crop.stencil, known);
  if (status === 0) return null;
  if (status === 1) return known;
}

export function tryPaperSurface(
  crop: Crop,
  known: Uint8Array,
  owner: Uint8Array,
  pixels: Buffer,
) {
  if (!exactCrop(crop)) return;
  return (
    acquireRaster()?.restorePaperTone?.(
      crop.width,
      crop.original,
      crop.stencil,
      known,
      owner,
      pixels,
    ) === 1
  );
}

export function tryOwnedPaper(
  crop: Crop,
  selected: Uint8Array,
  owner: Uint8Array,
) {
  if (!exactCrop(crop)) return;
  const select = acquireRaster()?.ownedPaper;
  if (!select) return;
  const mask = new Uint8Array(crop.stencil.length);
  const status = select(crop.width, crop.original, selected, owner, mask);
  if (status === 0) return null;
  if (status === 1) return mask;
}

export function tryPatchPaper(crop: Crop, mask: Uint8Array) {
  if (!exactCrop(crop) || mask.length > 2_000_000) return;
  const patch = acquireRaster()?.patchPaper;
  if (!patch) return;
  const pixels = Buffer.allocUnsafe(crop.original.length);
  if (patch(crop.width, crop.original, mask, pixels) === 1) return pixels;
}

// Width and height describe the aperture. The input includes the surrounding 24px on all sides.
export function tryUniformScreen(
  bitmap: Buffer,
  width: number,
  area: PixelRect,
) {
  const predict = acquireRaster()?.uniformScreen;
  if (!predict) return;
  const { x, y, w, h } = area;
  const page = nativeBitmapView(bitmap, width, {
    x: x - 24,
    y: y - 24,
    w: w + 48,
    h: h + 48,
  });
  if (!page) return;
  const tones = new Uint8Array(w * h);
  const status = predict(width, page, Uint32Array.of(w, h), tones);
  if (status === 0) return null;
  if (status === 1) return tones;
}
