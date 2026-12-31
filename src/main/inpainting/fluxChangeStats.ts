import { tryMaskedChange } from "../runtimeSupport/nativeArtwork";
export type MaskedRegionChangeStats = {
  maskedPixels: number;
  changedPixels: number;
  changedRatio: number;
  meanDelta: number;
};

export function isMaskedRegionEffectivelyUnchanged(
  stats: Pick<
    MaskedRegionChangeStats,
    "changedPixels" | "changedRatio" | "meanDelta"
  >,
): boolean {
  return (
    stats.changedPixels <= 0 &&
    stats.changedRatio < 0.0001 &&
    stats.meanDelta < 0.1
  );
}

export function measureMaskedRegionChange(
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  includeAlpha = false,
): MaskedRegionChangeStats {
  const native = tryMaskedChange(before, after, mask, includeAlpha);
  if (native) return summarize(native[0], native[1], native[2]);
  let maskedPixels = 0;
  let changedPixels = 0;
  let totalDelta = 0;
  const pixelCount = Math.min(
    mask.length,
    Math.floor(before.length / 4),
    Math.floor(after.length / 4),
  );
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if (!mask[pixel]) {
      continue;
    }
    const offset = pixel * 4;
    const delta = pixelDelta(before, after, offset, includeAlpha);
    maskedPixels += 1;
    totalDelta += delta;
    if (delta >= 8) {
      changedPixels += 1;
    }
  }
  return summarize(maskedPixels, changedPixels, totalDelta);
}

export function measureWindowMaskedRegionChange(
  before: Buffer,
  after: Buffer,
  pageWidth: number,
  windowMask: {
    bounds: { x: number; y: number; w: number; h: number };
    data: Uint8Array;
  },
  includeAlpha = false,
): MaskedRegionChangeStats {
  const { bounds, data } = windowMask;
  const native = tryMaskedChange(
    before,
    after,
    data,
    includeAlpha,
    pageWidth,
    bounds,
  );
  if (native) return summarize(native[0], native[1], native[2]);
  const pageHeight = Math.floor(
    Math.min(before.length, after.length) / 4 / pageWidth,
  );
  let maskedPixels = 0;
  let changedPixels = 0;
  let totalDelta = 0;
  for (let localY = 0; localY < bounds.h; localY += 1) {
    const pageY = bounds.y + localY;
    if (pageY < 0 || pageY >= pageHeight) continue;
    for (let localX = 0; localX < bounds.w; localX += 1) {
      const localPixel = localY * bounds.w + localX;
      if (!data[localPixel]) continue;
      const pageX = bounds.x + localX;
      if (pageX < 0 || pageX >= pageWidth) continue;
      const offset = (pageY * pageWidth + pageX) * 4;
      const delta = pixelDelta(before, after, offset, includeAlpha);
      maskedPixels += 1;
      totalDelta += delta;
      if (delta >= 8) changedPixels += 1;
    }
  }
  return summarize(maskedPixels, changedPixels, totalDelta);
}

function summarize(
  maskedPixels: number,
  changedPixels: number,
  totalDelta: number,
): MaskedRegionChangeStats {
  const divisor = maskedPixels || 1;
  return {
    maskedPixels,
    changedPixels,
    changedRatio: changedPixels / divisor,
    meanDelta: totalDelta / divisor,
  };
}

function pixelDelta(
  before: Buffer,
  after: Buffer,
  offset: number,
  includeAlpha: boolean,
): number {
  return (
    Math.abs((before[offset] ?? 0) - (after[offset] ?? 0)) +
    Math.abs((before[offset + 1] ?? 0) - (after[offset + 1] ?? 0)) +
    Math.abs((before[offset + 2] ?? 0) - (after[offset + 2] ?? 0)) +
    (includeAlpha ? Math.abs(before[offset + 3] - after[offset + 3]) : 0)
  );
}
