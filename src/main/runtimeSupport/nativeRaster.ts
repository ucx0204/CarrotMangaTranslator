import type { Stages } from "./nativeRasterStages";
import type { PixelRect } from "../../shared/region";
import {
  acquireRaster as binding,
  disableChapterScan,
  disableRaster as disable,
  eligibleGrid,
  isPrivateView as local,
  rasterDisabled,
  separate,
} from "./nativeRasterBinding";

export function tryMaskDistances(
  mask: Uint8Array,
  width: number,
  output: Float32Array,
) {
  if (!(output instanceof Float32Array) || !eligibleGrid(mask, width, output))
    return false;
  try {
    return binding()?.maskDistance(mask, output, mask.length, width) === 1;
  } catch (error) {
    return disable(error);
  }
}

export function tryDilateDisk(
  mask: Uint8Array,
  width: number,
  radius: number,
  output: Uint8Array,
) {
  if (
    !Number.isSafeInteger(radius) ||
    radius < 1 ||
    radius > 64 ||
    !(output instanceof Uint8Array) ||
    !eligibleGrid(mask, width, output)
  )
    return false;
  try {
    return binding()?.disk(mask, output, mask.length, width, radius) === 1;
  } catch (error) {
    return disable(error);
  }
}

export function tryInkDistances(
  mask: Uint8Array,
  width: number,
  output: Uint16Array,
  inside: boolean,
) {
  if (!(output instanceof Uint16Array) || !eligibleGrid(mask, width, output))
    return false;
  try {
    return (
      binding()?.distance(mask, output, mask.length, width, Number(inside)) ===
      1
    );
  } catch (error) {
    return disable(error);
  }
}

export function tryBitmapDifference(
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
) {
  const n = mask.length;
  if (
    rasterDisabled() ||
    n < 16384 ||
    before.length < n * 4 ||
    after.length < n * 4 ||
    !(mask instanceof Uint8Array) ||
    !local(mask) ||
    !separate(before, mask) ||
    !separate(after, mask)
  )
    return false;
  try {
    return binding()?.difference(before, after, mask, n) === 1;
  } catch (error) {
    return disable(error);
  }
}

function scanlineRuntime(pixels: number, width: number) {
  if (
    rasterDisabled() ||
    pixels < 16384 ||
    pixels > 0x7fffffff ||
    !Number.isSafeInteger(pixels) ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    pixels % width !== 0
  )
    return;
  return binding();
}

export function filterRgbaScanlines(input: Uint8Array, width: number) {
  if (!(input instanceof Uint8Array) || !local(input)) return;
  const pixels = input.length / 4;
  const bytes = input.length + pixels / width;
  if (bytes > 0x7fffffff) return;
  const lib = scanlineRuntime(pixels, width);
  if (!lib) return;
  const output = new Uint8Array(bytes);
  try {
    if (lib.rgbaScanlines(input, input.length, output, bytes, width) === 1)
      return output;
  } catch (error) {
    disable(error);
  }
}

/**
 * Both scanline transforms use the same shape contract. Defer compression
 * or inflation until the optional native runtime is ready.
 */
export function transformMaskScanlines(
  pixels: number,
  width: number,
  input: Uint8Array | (() => Uint8Array),
  mode: "filter" | "unfilter",
): Uint8Array | undefined {
  const lib = scanlineRuntime(pixels, width);
  if (!lib) return;
  const decode = mode === "unfilter";
  const scanBytes = pixels + pixels / width;
  const data = typeof input === "function" ? input() : input;
  if (
    !(data instanceof Uint8Array) ||
    data.length !== (decode ? scanBytes : pixels) ||
    !local(data)
  )
    return;
  const output = new Uint8Array(decode ? pixels : scanBytes);
  try {
    if (
      lib.scanlines(
        data,
        data.length,
        output,
        output.length,
        width,
        Number(decode),
      ) === 1
    )
      return output;
  } catch (error) {
    disable(error);
  }
}

/** Inflate only after shape checks and the optional ABI are ready. */
export function unfilterColorScanlines(
  width: number,
  height: number,
  channels: 3 | 4,
  inflate: (length: number) => Uint8Array | undefined,
): Buffer | undefined {
  const pixels = width * height;
  const bytes = pixels * channels + height;
  if (
    !Number.isSafeInteger(height) ||
    height < 1 ||
    (channels !== 3 && channels !== 4) ||
    Math.max(pixels * 4, bytes) > 0x7fffffff
  )
    return;
  const lib = scanlineRuntime(pixels, width);
  if (!lib) return;
  const data = inflate(bytes);
  if (!(data instanceof Uint8Array) || data.length !== bytes || !local(data))
    return;
  const output = Buffer.alloc(pixels * 4);
  try {
    if (
      lib.colorScanlines(
        data,
        bytes,
        output,
        output.length,
        width,
        channels,
      ) === 1
    )
      return output;
  } catch (error) {
    disable(error);
  }
}

// Keep the page stride between rows, but expose only the interval from the
// first selected pixel through the last. No copy and no shared memory.
export function nativeBitmapView(
  bitmap: Uint8Array,
  width: number,
  box: PixelRect,
  minimumPixels = 1024,
) {
  const { x, y, w, h } = box;
  if (rasterDisabled() || !(bitmap instanceof Uint8Array) || !local(bitmap))
    return;
  if (
    ![width, x, y, w, h].every(Number.isSafeInteger) ||
    Math.min(x, y) < 0 ||
    Math.min(w, h) < 1 ||
    x + w > width ||
    (y + h) * width * 4 > bitmap.length
  )
    return;
  if (w * h < minimumPixels || w * h * 4 > 0x7fffffff) return;
  return bitmap.subarray(
    4 * (y * width + x),
    4 * ((y + h - 1) * width + x + w),
  );
}

/** The destination is a separate scratch tile. Never partially mutate the input on fallback. */
export function tryBytePlanes(
  source: Uint8Array,
  target: Uint8Array,
  inverse: boolean,
) {
  const n = source.length;
  if (
    rasterDisabled() ||
    n < 4096 ||
    n % 4 !== 0 ||
    n > target.length ||
    !(target instanceof Uint8Array) ||
    !local(target) ||
    !separate(source, target)
  )
    return false;
  try {
    return binding()?.bytePlanes(source, target, n, Number(inverse)) === 1;
  } catch (error) {
    return disable(error);
  }
}

export function tryLetteringGray(
  bitmap: Buffer,
  width: number,
  box: PixelRect,
) {
  const pixels = nativeBitmapView(bitmap, width, box);
  if (!pixels) return;
  try {
    const lib = binding();
    if (!lib) return;
    const n = box.w * box.h;
    const gray = new Uint8Array(n);
    const ok = lib.letteringGray(pixels, pixels.length, width, box.w, gray, n);
    if (ok === 1) return gray;
  } catch (error) {
    disable(error);
  }
}

export function tryPatternSamples(
  bitmap: Buffer,
  width: number,
  box: PixelRect,
  step: number,
) {
  const pixels = nativeBitmapView(bitmap, width, box);
  if (!pixels || !Number.isSafeInteger(step) || step < 1) return;
  const count = Math.ceil(box.w / step) * Math.ceil(box.h / step);
  if (count * 8 > 0x7fffffff) return;
  try {
    const lib = binding();
    if (!lib) return;
    const luminances = new Float32Array(box.w * box.h);
    const luminanceSamples = new Float64Array(count);
    const colors = new Uint32Array(3 * 256);
    if (
      lib.patternSamples(
        pixels,
        pixels.length,
        width,
        box.w,
        step,
        luminances,
        luminances.length,
        luminanceSamples,
        count,
        colors,
        colors.length,
      ) === 1
    ) {
      return {
        luminances,
        luminanceSamples,
        pixelCount: luminances.length,
        redSamples: colors.subarray(0, 256),
        greenSamples: colors.subarray(256, 512),
        blueSamples: colors.subarray(512),
      };
    }
  } catch (error) {
    disable(error);
  }
}

export type PatternTextThresholds = {
  brightCutoff: number;
  darkCutoff: number;
  edgeThreshold: number;
  medianColor: { r: number; g: number; b: number };
  minimumColorDistance: number;
};

function patternLimits(thresholds: PatternTextThresholds) {
  const {
    darkCutoff,
    brightCutoff,
    edgeThreshold,
    medianColor: { r, g, b },
    minimumColorDistance,
  } = thresholds;
  const limits = Float64Array.of(
    darkCutoff,
    brightCutoff,
    edgeThreshold,
    r,
    g,
    b,
    minimumColorDistance,
  );
  if (!limits.every(Number.isFinite) || minimumColorDistance < 0) return;
  return limits;
}

export function tryPatternInk(
  bitmap: Buffer,
  width: number,
  box: PixelRect,
  luminances: Float32Array,
  thresholds: PatternTextThresholds,
) {
  const pixels = nativeBitmapView(bitmap, width, box);
  if (
    !pixels ||
    !(luminances instanceof Float32Array) ||
    !local(luminances) ||
    luminances.buffer === pixels.buffer ||
    luminances.length !== box.w * box.h
  )
    return;
  const limits = patternLimits(thresholds);
  if (!limits) return;
  try {
    const lib = binding();
    if (!lib) return;
    const mask = new Uint8Array(luminances.length);
    const count = lib.patternInk(
      pixels,
      pixels.length,
      width,
      box.w,
      luminances,
      mask,
      mask.length,
      limits,
      limits.length,
    );
    if (Number.isInteger(count) && count >= 0 && count <= mask.length)
      return { mask, count };
  } catch (error) {
    disable(error);
  }
}

/** Byte offsets only. A refused scan must never expose a partial prefix. */
export function tryChapterBlockRanges(source: Buffer) {
  if (
    !Buffer.isBuffer(source) ||
    !local(source) ||
    source.length < 128 * 1024 ||
    source.length > 96 * 1024 * 1024
  )
    return;
  const raster = binding();
  if (!raster?.chapterBlocks) return;
  try {
    // Two u32 offsets per non-empty block array. Over-capacity files return 0.
    const slots = new Uint32Array(4000);
    const n = raster.chapterBlocks(source, source.length, slots, slots.length);
    if (Number.isSafeInteger(n) && n > 0 && n <= slots.length && n % 2 === 0)
      return slots.subarray(0, n);
  } catch (error) {
    disableChapterScan(raster, error);
  }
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

/** ABI 10 callers can depend on a typed stage without depending on the library loader. */
export function rasterStage<K extends keyof Stages>(key: K) {
  const stages: Partial<Stages> | null | undefined = binding();
  return stages?.[key];
}
