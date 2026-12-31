import { isBytePlane, isRasterSize } from "./nativeWindows";
import type { paperRepairStages } from "./nativePaperRepairStages";
import type { paperDetailStages } from "./nativePaperDetailStages";
import type { paperEdgesStages } from "./nativePaperEdgesStages";
import type { PixelRect } from "../../shared/region";
import { nativeBitmapView, isRasterRect } from "./nativeRaster";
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

type PaperMask = { bounds: PixelRect; data: Uint8Array };
type PaperPatch = PaperMask & {
  pixels: Uint8Array;
  repeat?: "rows" | "columns";
};

function rectWords({ x, y, w, h }: PixelRect) {
  return [x, y, w, h];
}

/** Validate page geometry before narrowing any coordinate to a stage word. */
export function paperRepair<
  K extends
    | keyof typeof paperRepairStages
    | keyof typeof paperDetailStages
    | keyof typeof paperEdgesStages,
>(name: K, ...boxes: PixelRect[]) {
  const apply = acquireRaster()?.[name];
  if (apply && boxes.every(isRasterRect))
    return { apply, layout: Uint32Array.from(boxes.flatMap(rectWords)) };
}

export function tryGradientInk(
  residual: Uint8Array,
  box: PixelRect,
  word: PixelRect,
) {
  if (
    !isBytePlane(residual, box) ||
    !isRasterRect(word) ||
    residual.length < 1024 ||
    residual.length > 260_000
  )
    return;
  const recover = acquireRaster()?.gradientInk;
  if (!recover) return;
  const ink = new Uint8Array(residual.length);
  const data = new Uint8Array(ink.length);
  const marks = new Uint8Array(ink.length);
  const status = recover(
    box.w,
    residual,
    Uint32Array.from(rectWords(word)),
    ink,
    data,
    marks,
  );
  if (status === 0) return null;
  if (status === 1 || status === 2)
    return { ink, data, marks: status === 2 ? marks : undefined };
}

export function tryPaperRinging(
  sample: PaperPatch & { ink: Uint8Array; original: Buffer; stride: number },
  word: PixelRect,
) {
  const { bounds, original, stride, ink, pixels, data } = sample;
  if (!isRasterRect(word) || word.x < bounds.x || word.y < bounds.y)
    return false;
  const page = nativeBitmapView(original, stride, bounds);
  if (!page) return false;
  const ring = acquireRaster()?.paperRinging;
  if (!ring) return false;
  const frames = Uint32Array.of(
    ...rectWords(bounds),
    word.x - bounds.x,
    word.y - bounds.y,
    word.w,
    word.h,
  );
  return ring(stride, page, ink, pixels, frames, data) === 1;
}
function patchWords({ bounds, repeat }: PaperPatch, owner?: PixelRect) {
  return Uint32Array.of(
    ...rectWords(bounds),
    repeat === "columns" ? 2 : repeat === "rows" ? 1 : 0,
    ...(owner ? rectWords(owner) : []),
  );
}
export function tryPastePaper(
  patch: PaperPatch,
  bitmap: Buffer,
  stride: number,
) {
  const page = nativeBitmapView(bitmap, stride, patch.bounds);
  if (!page) return false;
  return (
    acquireRaster()?.pastePaper?.(
      stride,
      patch.data,
      patch.pixels,
      patchWords(patch),
      page,
    ) === 1
  );
}

const unbounded = new Uint8Array(1);
export function tryClipPaper(
  patch: PaperPatch,
  data: Uint8Array,
  boundary: PaperMask | undefined,
  bitmap: Buffer,
  stride: number,
) {
  const page = nativeBitmapView(bitmap, stride, patch.bounds);
  if (!page || (boundary && !isBytePlane(boundary.data, boundary.bounds)))
    return;
  const native = acquireRaster();
  if (!native) return;
  const { bounds, data: owner } = boundary ?? {
    data: unbounded,
    bounds: undefined,
  };
  const words = patchWords(patch, bounds);
  // A private candidate needs a single mutable view. Only peer-clipped
  // masks retain a separate original to detect a missing bold stroke.
  const { data: original, pixels } = patch;
  const status =
    data === original
      ? native.clipSelectedPaper?.(stride, page, pixels, words, owner, data)
      : native.clipPaper?.(stride, page, original, pixels, words, owner, data);
  if (status === 0 || status === 1) return status === 1;
}

function paperWindow(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
) {
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (page && isRasterRect(word))
    return {
      page,
      layout: Uint32Array.of(...rectWords(bounds), ...rectWords(word)),
    };
}

export function tryDuotone(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
) {
  const measure = acquireRaster()?.duotone;
  if (!measure) return;
  const window = paperWindow(bitmap, stride, bounds, word);
  if (!window) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  const status = measure(stride, window.page, window.layout, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryPaperLettering(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
) {
  const measure = acquireRaster()?.paperLettering;
  if (!measure) return;
  const window = paperWindow(bitmap, stride, bounds, word);
  if (!window) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  const pixels = new Uint8Array(data.length * 3);
  const status = measure(stride, window.page, window.layout, data, pixels);
  if (status === 0) return null;
  if (status === 1) return { bounds, data, pixels };
}

export function tryFinishLetters(
  patch: PaperMask & { pixels: Uint8Array },
  bitmap: Buffer,
  stride: number,
) {
  const page = nativeBitmapView(bitmap, stride, patch.bounds);
  if (!page || !isBytePlane(patch.data, patch.bounds)) return false;
  return (
    acquireRaster()?.finishLetters?.(
      patch.bounds.w,
      patch.data,
      patch.pixels,
      Uint32Array.of(stride),
      page,
    ) === 1
  );
}

export function tryNeutralCrop(
  bitmap: Uint8Array,
  width: number,
  bounds: PixelRect,
  spread: 0 | 4 = 0,
) {
  const page = nativeBitmapView(bitmap, width, bounds);
  if (!page) return;
  const crop = acquireRaster()?.neutralCrop;
  if (!crop) return;
  const gray = new Uint8Array(bounds.w * bounds.h);
  const status = crop(bounds.w, page, Uint32Array.of(width, spread), gray);
  if (status === 0) return null;
  if (status === 1) return gray;
}
export function tryPaperShadow(
  bitmap: Buffer,
  width: number,
  bounds: PixelRect,
  pixels: Uint8Array,
  word: PixelRect,
) {
  const view = paperWindow(bitmap, width, bounds, word);
  if (!view) return;
  const status = acquireRaster()?.paperShadow?.(
    width,
    view.page,
    pixels,
    view.layout,
  );
  if (status !== undefined) return status - 1;
}
export function tryLostPaperInk(
  bitmap: Buffer,
  width: number,
  wide: PaperMask,
  near: PaperMask,
) {
  const view = paperWindow(bitmap, width, wide.bounds, near.bounds);
  if (!view) return;
  const status = acquireRaster()?.lostPaperInk?.(
    width,
    view.page,
    wide.data,
    near.data,
    view.layout,
  );
  if (status === 0 || status === 1) return status === 1;
}
