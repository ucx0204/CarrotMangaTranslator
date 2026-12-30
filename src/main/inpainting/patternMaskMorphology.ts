import { visitMaskComponents } from "./rasterMasks";
import { tryDilateDisk } from "../runtimeSupport/nativeRaster";
import type { PixelRect } from "./maskGeometry";

type BinaryMask = { count: number; mask: Uint8Array };

export function finalizeDetectedTextMask({
  initial,
  luminances,
  pixelCount,
  rect,
  focusRect,
  dilationRadius,
  edgeThreshold,
}: {
  initial: BinaryMask;
  luminances: Float32Array;
  pixelCount: number;
  rect: PixelRect;
  focusRect?: PixelRect;
  dilationRadius: number;
  edgeThreshold: number;
}): BinaryMask | null {
  const coverage = initial.count / Math.max(1, pixelCount);
  if (initial.count === 0 || coverage < 0.0015 || coverage > 0.42) {
    return null;
  }
  const connected = removeTinyMaskComponents(
    initial.mask,
    rect.w,
    rect.h,
    Math.max(4, Math.round(pixelCount * 0.00035)),
    rect,
    focusRect,
  );
  const dilated = dilateBinaryMaskDisk(
    connected.mask,
    rect.w,
    rect.h,
    dilationRadius,
  );
  const protectedMask = protectOutlineFringe({
    connectedMask: connected.mask,
    dilatedMask: dilated,
    edgeThreshold,
    focusRect,
    luminances,
    rect,
  });
  const count = countMaskPixels(protectedMask);
  if (connected.count === 0 || count / Math.max(1, pixelCount) > 0.52) {
    return null;
  }
  return { mask: protectedMask, count };
}

export function localLuminanceEdge(
  luminances: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const center = luminances[y * width + x] ?? 0;
  let maxDiff = 0;
  const left = Math.max(0, x - 1),
    right = Math.min(width - 1, x + 1);
  for (
    let row = Math.max(0, y - 1);
    row <= Math.min(height - 1, y + 1);
    row++
  ) {
    for (let i = row * width + left; i <= row * width + right; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(center - (luminances[i] ?? center)));
    }
  }
  return maxDiff;
}

function countMaskPixels(mask: Uint8Array): number {
  let count = 0;
  for (const value of mask) {
    if (value) {
      count += 1;
    }
  }
  return count;
}

export function dilateBinaryMaskDisk(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (radius <= 0) {
    return mask;
  }
  if (Number.isSafeInteger(radius) && radius <= Math.max(width, height)) {
    return dilateDiskRuns(mask, width, height, radius);
  }
  const output = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      dilateMaskPixel(mask, output, width, height, radius, x, y);
    }
  }
  return output;
}

/** Adjacent ink pixels sweep one continuous interval on each row of the disk. */
function dilateDiskRuns(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
) {
  const output = new Uint8Array(mask.length);
  if (
    width * height === mask.length &&
    tryDilateDisk(mask, width, radius, output)
  )
    return output;
  const horizontalReach = Array.from({ length: radius + 1 }, (_, dy) =>
    Math.floor(Math.sqrt(radius * radius - dy * dy)),
  );
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    for (let x = 0; x < width; x++) {
      if (!mask[offset + x]) continue;
      const left = x;
      while (x + 1 < width && mask[offset + x + 1]) x++;
      for (
        let row = Math.max(0, y - radius);
        row <= Math.min(height - 1, y + radius);
        row++
      ) {
        const reach = horizontalReach[Math.abs(row - y)];
        const start = row * width;
        output.fill(
          1,
          start + Math.max(0, left - reach),
          start + Math.min(width, x + reach + 1),
        );
      }
    }
  }
  return output;
}

function dilateMaskPixel(
  mask: Uint8Array,
  output: Uint8Array,
  width: number,
  height: number,
  radius: number,
  x: number,
  y: number,
): void {
  if (!mask[y * width + x]) {
    return;
  }
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const nx = x + dx;
      const ny = y + dy;
      if (
        dx * dx + dy * dy <= radius * radius &&
        isInside(nx, ny, width, height)
      ) {
        output[ny * width + nx] = 1;
      }
    }
  }
}

function removeTinyMaskComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
  rect: PixelRect,
  focusRect?: PixelRect,
): BinaryMask {
  const output = new Uint8Array(mask.length);
  let keptCount = 0;
  visitMaskComponents(mask, width, height, minArea, (runs, area) => {
    if (
      focusRect &&
      !componentBelongsToFocus(runs, area, width, rect, focusRect)
    )
      return;
    for (let i = 0; i < runs.length; i += 2)
      output.fill(1, runs[i], runs[i + 1]);
    keptCount += area;
  });
  return { mask: output, count: keptCount };
}

function componentBelongsToFocus(
  runs: readonly number[],
  area: number,
  width: number,
  rect: PixelRect,
  focusRect: PixelRect,
): boolean {
  let inside = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const start = runs[i],
      y = rect.y + Math.floor(start / width);
    if (y < focusRect.y || y >= focusRect.y + focusRect.h) continue;
    const x = rect.x + (start % width),
      end = x + runs[i + 1] - start;
    inside += Math.max(
      0,
      Math.min(end, Math.ceil(focusRect.x + focusRect.w)) -
        Math.max(x, Math.ceil(focusRect.x)),
    );
  }
  return inside / area >= 0.12;
}

function protectOutlineFringe({
  connectedMask,
  dilatedMask,
  edgeThreshold,
  focusRect,
  luminances,
  rect,
}: {
  connectedMask: Uint8Array;
  dilatedMask: Uint8Array;
  edgeThreshold: number;
  focusRect?: PixelRect;
  luminances: Float32Array;
  rect: PixelRect;
}): Uint8Array {
  if (!focusRect) {
    return dilatedMask;
  }
  const output = Uint8Array.from(dilatedMask);
  const protectedEdgeThreshold = Math.max(24, edgeThreshold * 1.2);
  for (let y = 0; y < rect.h; y += 1) {
    for (let x = 0; x < rect.w; x += 1) {
      const index = y * rect.w + x;
      if (
        !output[index] ||
        connectedMask[index] ||
        pointInsideRect(rect.x + x, rect.y + y, focusRect)
      ) {
        continue;
      }
      if (
        localLuminanceEdge(luminances, rect.w, rect.h, x, y) >=
        protectedEdgeThreshold
      ) {
        output[index] = 0;
      }
    }
  }
  return output;
}

function pointInsideRect(x: number, y: number, rect: PixelRect): boolean {
  return (
    x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
  );
}

function isInside(
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  return x >= 0 && x < width && y >= 0 && y < height;
}
