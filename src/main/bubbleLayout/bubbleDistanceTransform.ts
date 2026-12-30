import {
  tryBalloonMask,
  tryBalloonDistances,
} from "../runtimeSupport/nativeBalloon";
export function erodeBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  insetPx: number,
): Uint8Array {
  if (insetPx === 1)
    return (
      tryBalloonMask(mask, width, height, "erode") ??
      erodeOnePixel(mask, width, height)
    );
  const distances = distanceFromMaskBoundary(mask, width, height);
  const threshold = Math.max(1, insetPx);
  const eroded = new Uint8Array(mask.length);
  for (let index = 0; index < mask.length; index += 1) {
    eroded[index] = mask[index] && distances[index] > threshold ? 1 : 0;
  }
  return eroded;
}

// The outermost ring has zero clearance, even when it is ink. With the
// one-pixel threshold only the four axial neighbors can exclude a pixel.
function erodeOnePixel(mask: Uint8Array, width: number, height: number) {
  const eroded = new Uint8Array(mask.length);
  for (let y = 2; y < height - 2; y++) {
    const end = (y + 1) * width - 2;
    for (let i = y * width + 2; i < end; i++) {
      eroded[i] =
        mask[i] &&
        mask[i - 1] &&
        mask[i + 1] &&
        mask[i - width] &&
        mask[i + width]
          ? 1
          : 0;
    }
  }
  return eroded;
}

export function distanceFromMaskBoundary(
  mask: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const native = tryBalloonDistances(mask, width, height);
  if (native) return native;
  const distances = initializeDistances(mask, width, height);
  runForwardPass(distances, width, height);
  runBackwardPass(distances, width, height);
  return distances;
}

function initializeDistances(
  mask: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const distances = new Float32Array(mask.length);
  const far = width + height;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      distances[index] =
        !mask[index] ||
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1
          ? 0
          : far;
    }
  }
  return distances;
}

function runForwardPass(
  distances: Float32Array,
  width: number,
  height: number,
): void {
  for (let y = 1; y < height; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      distances[index] = Math.min(
        distances[index],
        distances[index - 1] + 1,
        distances[index - width] + 1,
        distances[index - width - 1] + Math.SQRT2,
        distances[index - width + 1] + Math.SQRT2,
      );
    }
  }
}

function runBackwardPass(
  distances: Float32Array,
  width: number,
  height: number,
): void {
  for (let y = height - 2; y >= 0; y -= 1) {
    for (let x = width - 2; x >= 1; x -= 1) {
      const index = y * width + x;
      distances[index] = Math.min(
        distances[index],
        distances[index + 1] + 1,
        distances[index + width] + 1,
        distances[index + width + 1] + Math.SQRT2,
        distances[index + width - 1] + Math.SQRT2,
      );
    }
  }
}
