import { sampleAxes, type Coefficients } from "./nativeFontAxes";
import type { BBox } from "../../shared/textTypes";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";

type Image = { data: Uint8Array; width: number; height: number };

function eligible({ data, width, height }: Image) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width * height >= 256 &&
    width * height <= 4 * 1024 * 1024 &&
    data instanceof Uint8Array &&
    data.length === width * height * 3 &&
    isPrivateView(data)
  );
}

function polarity(value: number) {
  return value === 1 ? ("dark" as const) : ("light" as const);
}

export function readFontMorphology(values: Float64Array) {
  if (values.length !== 9 || !values.every(Number.isFinite)) return;
  return {
    otsuThreshold: values[0],
    foregroundPolarity: polarity(values[1]),
    foregroundPixelCount: values[2],
    connectedComponentCount: values[3],
    globalForegroundDistanceMean: values[4],
    medianComponentDistanceMean: values[5],
    medianComponentFill: values[6],
    foregroundMeanLuma: values[7],
    backgroundMeanLuma: values[8],
  };
}

export function tryFontMorphology(image: Image) {
  if (!eligible(image)) return;
  const fn = acquireRaster()?.fontMorphology;
  if (!fn) return;
  const values = new Float64Array(9);
  try {
    if (
      fn(image.data, image.data.length, image.width, values, values.length) ===
      1
    )
      return readFontMorphology(values);
  } catch (error) {
    disableRaster(error);
  }
}

export function tryFontInk(image: Image, mode: "opencv" | "pil") {
  if (!eligible(image)) return;
  const fn = acquireRaster()?.fontInk;
  if (!fn) return;
  const { data, width, height } = image;
  const pixels = width * height;
  const grayscale = new Uint8Array(pixels);
  const labels = new Int32Array(pixels);
  const parts = new Uint32Array(
    2 + 5 * Math.min(16384, Math.max(64, Math.ceil(pixels / 20))),
  );
  try {
    const count = fn(
      data,
      data.length,
      width,
      Number(mode === "pil"),
      grayscale,
      labels,
      pixels,
      parts,
      parts.length,
    );
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      2 + 5 * count > parts.length
    )
      return;
    const components = Array.from({ length: count }, (_, i) => {
      const p = 2 + 5 * i;
      return {
        label: i + 1,
        area: parts[p],
        x1: parts[p + 1],
        y1: parts[p + 2],
        x2: parts[p + 3],
        y2: parts[p + 4],
      };
    });
    return {
      width,
      height,
      labels,
      components,
      threshold: parts[0],
      foregroundPolarity: polarity(parts[1]),
      grayscale,
    };
  } catch (error) {
    disableRaster(error);
  }
}
export function tryFontForeground(image: Image) {
  if (!eligible(image)) return;
  const extract = acquireRaster()?.fontForeground;
  if (!extract) return;
  const output = new Uint8Array(image.width * image.height);
  try {
    const status = extract(
      image.data,
      image.data.length,
      image.width,
      output,
      output.length,
    );
    if (status === 1) return output;
    if (status === 0) return null;
  } catch (error) {
    disableRaster(error);
  }
}

type Kernel = { first: number; taps: Float64Array };

function packWeights(
  across: readonly Kernel[],
  down: readonly Kernel[],
  channels: 1 | 3,
) {
  const count = (sum: number, k: Kernel) => sum + 2 + k.taps.length;
  const weights = new Float64Array(across.reduce(count, down.reduce(count, 3)));
  weights.set([across.length, down.length, channels]);
  let pos = 3;
  for (const direction of [across, down]) {
    for (const { first, taps } of direction) {
      weights[pos++] = first;
      weights[pos++] = taps.length;
      weights.set(taps, pos);
      pos += taps.length;
    }
  }
  return weights;
}

// Pass the reference Lanczos weights unchanged. Only the repeated pixel
// operations move to native code, preserving per-tap float32 rounding.
export function tryFontView(
  image: Image,
  output: Float32Array,
  across: readonly Kernel[],
  down: readonly Kernel[],
  channels: 1 | 3,
) {
  if (
    !eligible(image) ||
    !(output instanceof Float32Array) ||
    !isPrivateView(output) ||
    output.buffer === image.data.buffer
  )
    return false;
  const view = acquireRaster()?.fontView;
  if (!view) return false;
  const plan = packWeights(across, down, channels);
  try {
    return (
      view(
        image.data,
        image.data.length,
        image.width,
        plan,
        plan.length,
        output,
        output.length,
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

// Native inputs deliberately exclude OCR text, font IDs and model metadata.
type BgraImage = { width: number; height: number; bgra: Uint8Array };
type GlyphGeometry = {
  direction: "horizontal" | "vertical";
  fallbackGlyphCount: number;
  lines: readonly {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    glyphCount: number;
  }[];
};

function validFontPage({ width, height, bgra }: BgraImage) {
  return (
    bgra instanceof Uint8Array &&
    isPrivateView(bgra) &&
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    bgra.length === width * height * 4
  );
}

function validTensor(tensor: Float32Array, page: BgraImage, values: number) {
  return (
    tensor instanceof Float32Array &&
    tensor.length === values &&
    isPrivateView(tensor) &&
    tensor.buffer !== page.bgra.buffer
  );
}

export function tryGlyphSupport(
  page: BgraImage,
  box: BBox,
  input: GlyphGeometry,
  values: number,
  destination?: Float32Array,
) {
  if (
    !validFontPage(page) ||
    input.lines.length > 128 ||
    values !== 8 * 96 * 96
  )
    return;
  const support = acquireRaster()?.glyphSupport;
  if (!support) return;
  const plan = Float64Array.of(
    Number(input.direction === "vertical"),
    input.fallbackGlyphCount,
    box.x,
    box.y,
    box.w,
    box.h,
    ...input.lines.flatMap((line) => [
      line.x1,
      line.y1,
      line.x2,
      line.y2,
      line.glyphCount,
    ]),
  );
  const tensor = destination ?? new Float32Array(values);
  if (!validTensor(tensor, page, values)) return;
  try {
    const status = support(
      page.bgra,
      page.bgra.length,
      page.width,
      plan,
      plan.length,
      tensor,
      values,
    );
    if (status === 1) return tensor;
    if (status === 0) return null;
  } catch (error) {
    disableRaster(error);
  }
}

type InkEntry = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: number;
};

function cellRecords(parts: readonly InkEntry[]) {
  return Uint32Array.from(
    parts.flatMap((c) => [c.x1, c.y1, c.x2 - c.x1, c.y2 - c.y1, c.label]),
  );
}

function validCells(
  src: Uint8Array | Int32Array,
  width: number,
  dest: Float32Array,
) {
  return (
    Number.isSafeInteger(width) &&
    width > 0 &&
    src.length > 0 &&
    src.length % width === 0 &&
    isPrivateView(src) &&
    dest instanceof Float32Array &&
    isPrivateView(dest) &&
    src.buffer !== dest.buffer
  );
}

export function tryExpressionCells(
  labels: Int32Array,
  width: number,
  components: readonly InkEntry[],
  out: Float32Array,
) {
  if (
    !(labels instanceof Int32Array) ||
    !validCells(labels, width, out) ||
    components.length > 16 ||
    out.length !== components.length * 4096
  )
    return false;
  const fn = acquireRaster()?.expressionCells;
  if (!fn) return false;
  const parts = cellRecords(components);
  try {
    return (
      fn(labels, labels.length, width, parts, parts.length, out, out.length) ===
      1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryTextureCells(
  gray: Uint8Array,
  width: number,
  dark: boolean,
  components: readonly InkEntry[],
  out: Float32Array,
) {
  if (
    !(gray instanceof Uint8Array) ||
    !validCells(gray, width, out) ||
    components.length > 8 ||
    out.length !== components.length * 9216
  )
    return false;
  const fn = acquireRaster()?.textureCells;
  if (!fn) return false;
  const parts = cellRecords(components);
  try {
    return (
      fn(
        gray,
        gray.length,
        width,
        Number(dark),
        parts,
        parts.length,
        out,
        out.length,
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

// One pass copies a strided window and detects whether all three planes
// are identical, so a grayscale page needs just one Lanczos pass.
export function tryFontCrop(
  input: Uint8Array,
  stride: number,
  rect: { x1: number; y1: number; x2: number; y2: number },
  output: Uint8Array,
  mask?: Uint8Array,
) {
  if (output.length < 3 * 256) return;
  const lib = acquireRaster();
  if (!lib?.cropBgra) return;
  const { x1, y1, x2, y2 } = rect;
  const bounds = Uint32Array.of(x1, y1, x2 - x1, y2 - y1);
  const channels = mask
    ? lib.cropGlyph?.(stride, input, mask, bounds, output)
    : lib.cropBgra(stride, input, bounds, output);
  return channels === 1 || channels === 3 ? channels : undefined;
}

export function trySampleFont(
  image: Image,
  output: Float32Array,
  width: number,
  height: number,
  channels: 1 | 3,
  coefficients: Coefficients,
) {
  if (!eligible(image) || Math.max(image.width, image.height) > 65535)
    return false;
  const lib = acquireRaster();
  if (!lib?.fontSamples) return false;
  const layout = Uint32Array.of(width, height, channels);
  return sampleAxes(lib, image, layout, coefficients, output);
}
