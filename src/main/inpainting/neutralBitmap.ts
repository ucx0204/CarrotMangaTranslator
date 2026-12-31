import { tryNeutralCrop } from "../runtimeSupport/nativePaper";
import type { PixelRect } from "./maskGeometry";

/** Require opaque, strictly neutral samples before any monochrome repair. */
export function neutralCrop(
  { bitmap, width }: { bitmap: Uint8Array; width: number },
  b: PixelRect,
) {
  const native = tryNeutralCrop(bitmap, width, b);
  if (native !== undefined) return native ?? undefined;
  const gray = new Uint8Array(b.w * b.h);
  for (let i = 0; i < gray.length; i++) {
    const j = ((Math.floor(i / b.w) + b.y) * width + b.x + (i % b.w)) * 4;
    const g = bitmap[j + 1];
    if (bitmap[j + 3] !== 255 || g !== bitmap[j] || g !== bitmap[j + 2]) return;
    gray[i] = g;
  }
  return gray;
}
