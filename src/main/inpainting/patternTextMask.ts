import { tryDetectPrint } from "../runtimeSupport/nativePrint";
import { clamp } from "../../shared/geometry";
import {
  tryPatternSamples,
  tryPatternInk,
  type PatternTextThresholds,
} from "../runtimeSupport/nativeRaster";
import type { PixelRect } from "./maskGeometry";
import {
  finalizeDetectedTextMask,
  localLuminanceEdge,
} from "./patternMaskMorphology";
import { readRgb } from "./rasterMasks";

type Rgb = ReturnType<typeof readRgb>;

type PatternTextMaskResult = {
  count: number;
  mask: Uint8Array;
  strategy: "adaptive" | "otsu" | "none";
};

type PatternTextMaskOptions = {
  focusRect?: PixelRect;
};

export function buildPatternTextMask(
  bitmap: Buffer,
  width: number,
  _height: number,
  rect: PixelRect,
  dilationRadius: number,
  options: PatternTextMaskOptions = {},
): PatternTextMaskResult {
  const native = tryDetectPrint(
    bitmap,
    width,
    rect,
    dilationRadius,
    options.focusRect,
  );
  if (native) return native;
  const sample = collectPatternTextSamples(bitmap, width, rect);
  if (sample.luminanceSamples.length < 8) {
    return emptyPatternMask(sample.pixelCount);
  }

  const thresholds = resolvePatternTextThresholds(sample);
  const initial =
    tryPatternInk(bitmap, width, rect, sample.luminances, thresholds) ??
    buildInitialPatternMask(bitmap, width, rect, sample, thresholds);
  const adaptive = finalizeDetectedTextMask({
    initial,
    luminances: sample.luminances,
    pixelCount: sample.pixelCount,
    rect,
    focusRect: options.focusRect,
    dilationRadius,
    edgeThreshold: thresholds.edgeThreshold,
  });
  if (adaptive) {
    return { ...adaptive, strategy: "adaptive" };
  }

  const otsuInitial = buildOtsuPatternMask(sample, rect);
  if (!otsuInitial) {
    return emptyPatternMask(sample.pixelCount);
  }
  const otsu = finalizeDetectedTextMask({
    initial: otsuInitial,
    luminances: sample.luminances,
    pixelCount: sample.pixelCount,
    rect,
    focusRect: options.focusRect,
    dilationRadius,
    edgeThreshold: 12,
  });
  return otsu
    ? { ...otsu, strategy: "otsu" }
    : emptyPatternMask(sample.pixelCount);
}

type PatternTextSample = {
  blueSamples: Uint32Array;
  greenSamples: Uint32Array;
  luminances: Float32Array;
  luminanceSamples: Float64Array;
  pixelCount: number;
  redSamples: Uint32Array;
};

function collectPatternTextSamples(
  bitmap: Buffer,
  width: number,
  rect: PixelRect,
): PatternTextSample {
  const pixelCount = rect.w * rect.h;
  const sampleStep = Math.max(1, Math.floor(Math.max(rect.w, rect.h) / 140));
  const native = tryPatternSamples(bitmap, width, rect, sampleStep);
  if (native) return native;
  const sample: PatternTextSample = {
    blueSamples: new Uint32Array(256),
    greenSamples: new Uint32Array(256),
    luminances: new Float32Array(pixelCount),
    luminanceSamples: new Float64Array(
      Math.ceil(rect.w / sampleStep) * Math.ceil(rect.h / sampleStep),
    ),
    pixelCount,
    redSamples: new Uint32Array(256),
  };
  // Percentiles use f64 samples even though edge detection reads the f32 grid.
  let index = 0;
  for (let y = 0; y < rect.h; y++) {
    const sampled = y % sampleStep === 0;
    for (let x = 0; x < rect.w; x++) {
      const color = readRgb(bitmap, width, rect.x + x, rect.y + y);
      const lum = luminance(color);
      sample.luminances[y * rect.w + x] = lum;
      if (!sampled || x % sampleStep !== 0) continue;
      sample.luminanceSamples[index++] = lum;
      sample.redSamples[color.r]++;
      sample.greenSamples[color.g]++;
      sample.blueSamples[color.b]++;
    }
  }
  sample.luminanceSamples.sort();
  return sample;
}

function resolvePatternTextThresholds(
  sample: PatternTextSample,
): PatternTextThresholds {
  const sortedLum = sample.luminanceSamples;
  const p12 = percentile(sortedLum, 0.12);
  const p25 = percentile(sortedLum, 0.25);
  const p50 = percentile(sortedLum, 0.5);
  const p75 = percentile(sortedLum, 0.75);
  const p88 = percentile(sortedLum, 0.88);
  return {
    minimumColorDistance: 34,
    brightCutoff: Math.max(p50 + 24, p75 - 6),
    darkCutoff: Math.min(p50 - 18, p25 + 10),
    edgeThreshold: Math.max(18, Math.min(38, (p88 - p12) * 0.2)),
    medianColor: {
      r: median(sample.redSamples, sortedLum.length),
      g: median(sample.greenSamples, sortedLum.length),
      b: median(sample.blueSamples, sortedLum.length),
    },
  };
}

function buildInitialPatternMask(
  bitmap: Buffer,
  width: number,
  rect: PixelRect,
  sample: PatternTextSample,
  thresholds: PatternTextThresholds,
): { mask: Uint8Array; count: number } {
  const mask = new Uint8Array(sample.pixelCount);
  let count = 0;
  for (let y = 0; y < rect.h; y += 1) {
    for (let x = 0; x < rect.w; x += 1) {
      if (isPatternTextPixel(bitmap, width, rect, sample, thresholds, x, y)) {
        mask[y * rect.w + x] = 1;
        count += 1;
      }
    }
  }
  return { mask, count };
}

function buildOtsuPatternMask(
  sample: PatternTextSample,
  rect: PixelRect,
): { mask: Uint8Array; count: number } | null {
  const threshold = resolveOtsuThreshold(sample.luminances);
  // Reuse the exact ordered samples from the first pass.
  const sorted = sample.luminanceSamples;
  const medianLuminance = percentile(sorted, 0.5);
  const separation = Math.abs(
    percentile(sorted, 0.95) - percentile(sorted, 0.05),
  );
  if (threshold === null || separation < 4) {
    return null;
  }

  const lightBackground = medianLuminance >= 128;
  const minimumEdge = Math.max(4, Math.min(12, separation * 0.35));
  const mask = new Uint8Array(sample.pixelCount);
  let count = 0;
  for (let y = 0; y < rect.h; y += 1) {
    for (let x = 0; x < rect.w; x += 1) {
      const index = y * rect.w + x;
      const value = sample.luminances[index] ?? medianLuminance;
      const candidate = lightBackground
        ? value <= threshold
        : value > threshold;
      const separatedFromBackground =
        Math.abs(value - medianLuminance) >= Math.max(3, separation * 0.25);
      if (
        candidate &&
        (separatedFromBackground ||
          localLuminanceEdge(sample.luminances, rect.w, rect.h, x, y) >=
            minimumEdge)
      ) {
        mask[index] = 1;
        count += 1;
      }
    }
  }
  return { mask, count };
}

function resolveOtsuThreshold(luminances: Float32Array): number | null {
  if (luminances.length === 0) {
    return null;
  }
  const histogram = new Uint32Array(256);
  let totalSum = 0;
  for (const value of luminances) {
    const bucket = clamp(Math.round(value), 0, 255);
    histogram[bucket] += 1;
    totalSum += bucket;
  }

  let backgroundCount = 0;
  let backgroundSum = 0;
  let bestVariance = -1;
  let bestThreshold = 0;
  for (let threshold = 0; threshold < 255; threshold += 1) {
    backgroundCount += histogram[threshold] ?? 0;
    if (backgroundCount === 0) {
      continue;
    }
    const foregroundCount = luminances.length - backgroundCount;
    if (foregroundCount === 0) {
      break;
    }
    backgroundSum += threshold * (histogram[threshold] ?? 0);
    const backgroundMean = backgroundSum / backgroundCount;
    const foregroundMean = (totalSum - backgroundSum) / foregroundCount;
    const variance =
      backgroundCount *
      foregroundCount *
      (backgroundMean - foregroundMean) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      bestThreshold = threshold;
    }
  }
  return bestVariance > 0 ? bestThreshold : null;
}

function isPatternTextPixel(
  bitmap: Buffer,
  width: number,
  rect: PixelRect,
  sample: PatternTextSample,
  thresholds: PatternTextThresholds,
  x: number,
  y: number,
): boolean {
  const index = y * rect.w + x;
  const lum = sample.luminances[index] ?? 0;
  if (lum > thresholds.darkCutoff && lum < thresholds.brightCutoff)
    return false;
  if (
    lum <= thresholds.darkCutoff &&
    colorDistance(
      readRgb(bitmap, width, rect.x + x, rect.y + y),
      thresholds.medianColor,
    ) >= thresholds.minimumColorDistance
  )
    return true;
  return (
    localLuminanceEdge(sample.luminances, rect.w, rect.h, x, y) >=
    thresholds.edgeThreshold
  );
}

function emptyPatternMask(pixelCount: number): PatternTextMaskResult {
  return { mask: new Uint8Array(pixelCount), count: 0, strategy: "none" };
}

// RGB samples are bytes. Count them in one pass and take the same upper
// median as the sorted array, including even-sized samples.
function median(histogram: Uint32Array, count: number): number {
  let target = Math.floor(count / 2);
  for (let channel = 0; channel < histogram.length; channel++) {
    target -= histogram[channel];
    if (target < 0) return channel;
  }
  return 0;
}

function percentile(sortedValues: Float64Array, ratio: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = clamp(
    Math.round((sortedValues.length - 1) * ratio),
    0,
    sortedValues.length - 1,
  );
  return sortedValues[index] ?? 0;
}

function colorDistance(left: Rgb, right: Rgb): number {
  const dr = left.r - right.r;
  const dg = left.g - right.g;
  const db = left.b - right.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function luminance(color: Rgb): number {
  return color.r * 0.299 + color.g * 0.587 + color.b * 0.114;
}
