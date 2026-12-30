import { isBytePlane, isRasterRect, isRasterSize } from "./nativeWindows";
import type { PixelRect } from "../../shared/region";
import { nativeBitmapView } from "./nativeRaster";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";

// undefined requests the portable implementation. null is a completed
// measurement without a trustworthy surface, common over textured art.
export function tryPaperFit(
  bitmap: Buffer,
  width: number,
  bounds: PixelRect,
  word: PixelRect,
) {
  const { x, y, w, h } = word;
  const n = bounds.w * bounds.h;
  if (
    n > 260_000 ||
    !isRasterRect(word) ||
    x + w > bounds.w ||
    y + h > bounds.h
  )
    return;
  const page = nativeBitmapView(bitmap, width, bounds);
  if (!page) return;
  const fit = acquireRaster()?.fitPaper;
  if (!fit) return;
  const pixels = new Uint8Array(n * 3),
    residual = new Uint8Array(n),
    stats = new Float64Array(2);
  try {
    const status = fit(
      page,
      page.length,
      width,
      bounds.w,
      x,
      y,
      w,
      h,
      pixels,
      pixels.length,
      residual,
      n,
      stats,
      stats.length,
    );
    if (status === 0) return null;
    if (status === 1)
      return { pixels, residual, score: stats[0], saturated: !!stats[1] };
  } catch (error) {
    disableRaster(error);
  }
}
export function tryPrintedPigment(
  tone: Uint8Array,
  width: number,
  height: number,
) {
  if (
    !(tone instanceof Uint8Array) ||
    !isPrivateView(tone) ||
    !isRasterSize(width, height) ||
    tone.length !== width * height ||
    tone.length < 4096 ||
    tone.length > 1_500_000
  )
    return;
  const scan = acquireRaster()?.printedPigment;
  if (!scan) return;
  const mask = new Uint8Array(tone.length);
  try {
    const status = scan(tone, tone.length, width, mask);
    if (status === 1) return mask;
    if (status === 0) return null;
  } catch (error) {
    disableRaster(error);
  }
}

function validDialogueCrop(bounds: PixelRect, word: PixelRect) {
  return (
    isRasterRect(bounds) &&
    isRasterRect(word) &&
    bounds.w * bounds.h <= 260_000 &&
    word.x >= bounds.x &&
    word.y >= bounds.y &&
    word.x + word.w <= bounds.x + bounds.w &&
    word.y + word.h <= bounds.y + bounds.h &&
    Math.min(word.w, word.h) >= 12
  );
}

export function tryFlatDialogue(
  bitmap: Buffer,
  width: number,
  bounds: PixelRect,
  word: PixelRect,
  maxChroma: 8 | 18,
) {
  const { x, y, w, h } = bounds;
  if (!validDialogueCrop(bounds, word)) return;
  const page = nativeBitmapView(bitmap, width, bounds);
  if (!page) return;
  const scan = acquireRaster()?.flatDialogue;
  if (!scan) return;
  const data = new Uint8Array(w * h),
    pixels = new Uint8Array(3);
  const plan = Uint32Array.of(
    x,
    y,
    w,
    h,
    word.x,
    word.y,
    word.w,
    word.h,
    width,
    maxChroma,
  );
  try {
    const status = scan(
      page,
      page.length,
      plan,
      plan.length,
      data,
      data.length,
      pixels,
      pixels.length,
    );
    if (status === 0) return null;
    if (status === 1) return { bounds, data, pixels };
  } catch (error) {
    disableRaster(error);
  }
}

export function tryPrintedKeyline(
  bounds: PixelRect,
  instance: Uint8Array,
  tone: Float32Array,
  sound: boolean,
) {
  const n = instance.length;
  if (
    n < 1024 ||
    n > 4_000_000 ||
    !isBytePlane(instance, bounds) ||
    !(tone instanceof Float32Array) ||
    tone.length !== n ||
    !isPrivateView(tone)
  )
    return;
  const scan = acquireRaster()?.printedKeyline;
  if (!scan) return;
  const data = new Uint8Array(n);
  try {
    const status = scan(instance, tone, data, n, bounds.w, Number(sound));
    if (status === 0) return null;
    if (status === 1) return { bounds, data };
  } catch (error) {
    disableRaster(error);
  }
}
