import { rasterStage } from "../runtimeSupport/nativeRaster";
import type { PixelRect } from "./maskGeometry";
import { cropBitmapFromPage } from "./imageRaster";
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
  page?: { width: number; crop: PixelRect },
): MaskedRegionChangeStats {
  const native = tryMaskedChange(
    before,
    after,
    mask,
    includeAlpha,
    page?.width,
    page?.crop,
    !!page,
  );
  if (native) return summarize(native[0], native[1], native[2]);
  if (page) before = cropBitmapFromPage(before, page.width, page.crop);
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

// Qwen can condition on a narrow ink stroke while owning its printed outline.
// Only the final, constrained composites reach bitmap. Wait for every crop so
// neither these edits nor intermediate context pixels can seed a later crop.
export function recordCompositeChanges(
  mask: Uint8Array,
  source: Buffer,
  bitmap: Buffer,
  width: number,
) {
  if (
    mask.length >= 1024 &&
    rasterStage("recordChanges")?.(width, source, bitmap, mask) === 1
  )
    return;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] && source.readUInt32LE(4 * i) !== bitmap.readUInt32LE(4 * i))
      mask[i] = 1;
  }
}

export function unchangedMargin(
  width: number,
  original: Buffer,
  stencil: Uint8Array,
  pixels: Buffer,
  strokes: Uint8Array,
) {
  const active = new Uint8Array(stencil.length);
  const ok =
    (stencil.length >= 1024
      ? rasterStage("unchangedMargin")?.(
          width,
          original,
          pixels,
          stencil,
          strokes,
          active,
        )
      : undefined) ?? measureMargin(stencil, strokes, original, pixels, active);
  return ok ? active : undefined;
}
function measureMargin(
  stencil: Uint8Array,
  strokes: Uint8Array,
  original: Buffer,
  pixels: Buffer,
  active: Uint8Array,
) {
  let owned = 0,
    exposed = 0;
  active.set(stencil);
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    owned++;
    if (
      strokes[i] ||
      original.readUInt32LE(i * 4) !== pixels.readUInt32LE(i * 4)
    )
      continue;
    exposed++;
    active[i] = 0;
  }
  return exposed >= Math.max(24, 0.1 * owned);
}

export function protectUnowned(
  width: number,
  original: Buffer,
  ownership: Uint8Array,
  pixels: Buffer,
) {
  if (
    ownership.length >= 1024 &&
    rasterStage("protectCrop")?.(width, original, ownership, pixels) === 1
  )
    return;
  for (let i = 0; i < ownership.length; i++)
    if (!ownership[i])
      pixels.writeUInt32LE(original.readUInt32LE(4 * i), 4 * i);
}

export function narrowToCondition(
  inputs: { width: number; stencil: Uint8Array; original: Buffer },
  owner: Uint8Array,
  pixels: Buffer,
) {
  const match =
    owner.length >= 1024
      ? rasterStage("narrowPaper")?.(
          inputs.width,
          inputs.original,
          owner,
          inputs.stencil,
          pixels,
        )
      : undefined;
  if (match !== undefined) return match ? pixels : undefined;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i] || inputs.stencil[i]) continue;
    const offset = 4 * i;
    for (let channel = 0; channel < 3; channel++) {
      if (
        Math.abs(pixels[offset + channel] - inputs.original[offset + channel]) >
        12
      )
        return;
    }
    pixels.writeUInt32LE(inputs.original.readUInt32LE(offset), offset);
  }
  return pixels;
}
