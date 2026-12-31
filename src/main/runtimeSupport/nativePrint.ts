import type { PixelRect } from "../../shared/region";
import { nativeBitmapView, isRasterRect, rasterStage } from "./nativeRaster";

export function tryDetectPrint(
  bitmap: Buffer,
  width: number,
  rect: PixelRect,
  radius: number,
  focus?: PixelRect,
) {
  const pixels = rect.w * rect.h;
  if (
    pixels > 4 * 1024 * 1024 ||
    !Number.isSafeInteger(radius) ||
    radius < 0 ||
    radius > 64
  )
    return;
  const source = nativeBitmapView(bitmap, width, rect);
  if (!source) return;
  const detect = rasterStage("detectPrint");
  if (!detect) return;
  const bounds = focusOffsets(rect, focus);
  const config = Float64Array.of(width, radius, ...bounds);
  const stats = new Uint32Array(1);
  const mask = new Uint8Array(pixels);
  const result = detect(rect.w, source, config, mask, stats);
  return printResult(result, stats[0], mask);
}
function focusOffsets(rect: PixelRect, focus?: PixelRect) {
  return focus
    ? [
        focus.x - rect.x,
        focus.y - rect.y,
        focus.x + focus.w - rect.x,
        focus.y + focus.h - rect.y,
      ]
    : [];
}
function printResult(
  result: number | undefined,
  count: number,
  mask: Uint8Array,
) {
  if (
    result === undefined ||
    result > 2 ||
    count > mask.length ||
    (result === 0) !== (count === 0)
  )
    return;
  const strategy = (["none", "adaptive", "otsu"] as const)[result];
  return { strategy, count, mask };
}
function frames(box: PixelRect, source: PixelRect) {
  if (!isRasterRect(box) || !isRasterRect(source)) return;
  return Uint32Array.of(
    box.x,
    box.y,
    box.w,
    box.h,
    source.x,
    source.y,
    source.w,
    source.h,
  );
}

export function tryDisplayInk(
  gray: Uint8Array,
  owned: Uint8Array,
  box: PixelRect,
  source: PixelRect,
  variant: "displayInk" | "columnInk" | "layeredInk" = "displayInk",
) {
  const complete = rasterStage(variant);
  if (!complete) return;
  const config = frames(box, source);
  if (!config) return;
  const data = new Uint8Array(owned.length);
  const status = complete(box.w, gray, owned, config, data);
  if (status === 0) return { mask: undefined };
  if (status === 1) return { mask: { bounds: box, data } };
}
export function tryOutlineInk(
  gray: Uint8Array,
  owned: Uint8Array,
  box: PixelRect,
  source?: PixelRect,
) {
  const complete = rasterStage("outlineInk");
  if (!complete || !isRasterRect(box)) return;
  const config = source
    ? frames(box, source)
    : Uint32Array.of(box.x, box.y, box.w, box.h);
  if (!config) return;
  const data = new Uint8Array(owned.length);
  const status = complete(box.w, gray, owned, config, data);
  if (status === 0) return null;
  if (status === 1 || status === 2)
    return { tight: status === 2, mask: { bounds: box, data } };
}

export function tryPrintTone(bitmap: Buffer, stride: number, box: PixelRect) {
  const source = nativeBitmapView(bitmap, stride, box);
  if (!source) return;
  const read = rasterStage("printTone");
  if (!read) return;
  const out = new Float32Array(box.w * box.h);
  if (read(box.w, source, Uint32Array.of(stride), out) === out.length)
    return out;
}
const glowFilter = Float64Array.of(0);
export function trySmoothTone(
  gray: Float32Array,
  box: PixelRect,
  weights?: number[],
) {
  if (gray.length < 512 || gray.length !== box.w * box.h) return;
  const smooth = rasterStage("smoothTone");
  if (!smooth) return;
  const out = new Float32Array(gray.length);
  const config = weights
    ? Float64Array.of(weights[1], weights[2], weights[3])
    : glowFilter;
  if (smooth(box.w, gray, config, out) === out.length) return out;
}

export function tryMeasureGlow(
  ink: Uint8Array,
  tone: Float32Array,
  bounds: PixelRect,
  hard: boolean,
) {
  const measure = rasterStage("measureGlow");
  if (!measure) return;
  const data = new Uint8Array(ink.length);
  const status = measure(
    bounds.w,
    ink,
    tone,
    Uint8Array.of(Number(hard)),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryCrossingMargin(
  gray: Uint8Array,
  edge: Uint8Array,
  bounds: PixelRect,
  peers: PixelRect[],
) {
  const measure = rasterStage("crossingMargin");
  if (!measure || !isRasterRect(bounds) || !peers.every(isRasterRect)) return;
  const words = Uint32Array.from(
    [bounds, ...peers].flatMap((r) => [r.x, r.y, r.w, r.h]),
  );
  const data = new Uint8Array(edge.length);
  const status = measure(bounds.w, gray, edge, words, data);
  if (status === 0) return null;
  if (status === 1) return data;
}

// Compute the exp weights with the host math library. In particular, the
// direction of a nearly symmetric pen can otherwise round to another pixel.
let penProfile: Float64Array | undefined;
function publisherProfile() {
  return (penProfile ??= Float64Array.from([
    ...[1, 2, 3].map((i) => Math.exp(-(i * i) / (2 * 0.62 ** 2))),
    ...Array.from({ length: 169 }, (_, i) => {
      const x = (i % 13) - 6,
        y = Math.floor(i / 13) - 6;
      return Math.exp(-(x * x + y * y) / (2 * 2.15 ** 2));
    }),
  ]));
}
export function tryPublisherGlow(
  gray: Uint8Array,
  mask: Uint8Array,
  bounds: PixelRect,
  printed?: Float32Array,
  detected?: Float32Array,
) {
  if (
    !printed ||
    !detected ||
    mask.length !== bounds.w * bounds.h ||
    mask.length > 2_000_000
  )
    return;
  const extend = rasterStage("publisherGlow");
  if (!extend) return;
  const data = new Uint8Array(mask.length);
  const status = extend(
    bounds.w,
    gray,
    mask,
    printed,
    detected,
    publisherProfile(),
    data,
  );
  if (status === 0) return mask;
  if (status === 1) return data;
}
export function tryBrushRim(
  tone: Uint8Array,
  owned: Uint8Array,
  bounds: PixelRect,
) {
  const restore = rasterStage("brushRim");
  if (!restore) return;
  const data = new Uint8Array(owned.length);
  const status = restore(bounds.w, tone, owned, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryCaptionEnvelope(
  gray: Uint8Array,
  mask: Uint8Array,
  bounds: PixelRect,
) {
  const measure = rasterStage("captionEnvelope");
  if (!measure || mask.length > 2_000_000) return;
  const composite = new Uint8Array(mask.length),
    limit = new Uint8Array(mask.length);
  const status = measure(bounds.w, gray, mask, composite, limit);
  if (status === 0) return null;
  if (status === 1)
    return {
      compositeMask: { bounds, data: composite },
      constraint: { bounds, data: limit },
      featherPx: 2,
    };
}

export function tryWhitePrint(
  gray: Uint8Array,
  core: Uint8Array,
  bounds: PixelRect,
) {
  const measure = rasterStage("whitePrint");
  if (!measure) return;
  const data = new Uint8Array(core.length);
  const status = measure(bounds.w, gray, core, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryColourHalo(
  bitmap: Buffer,
  stride: number,
  box: PixelRect,
  ink: Uint8Array,
) {
  const page = nativeBitmapView(bitmap, stride, box);
  if (!page || box.w * box.h !== ink.length) return;
  const measure = rasterStage("colourHalo");
  if (!measure) return;
  const mask = new Uint8Array(ink.length);
  const status = measure(box.w, page, ink, Uint32Array.of(stride), mask);
  if (status === 0) return null;
  if (status === 1) return mask;
}

export function tryLayeredTitle(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  selected: PixelRect,
) {
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (!page) return;
  const words = frames(bounds, selected);
  if (!words) return;
  const measure = rasterStage("layeredTitle");
  if (!measure) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  const status = measure(stride, page, words, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

export function tryBalloonDash(
  bitmap: Buffer,
  stride: number,
  box: PixelRect,
  ink: Uint8Array,
  owned: Uint8Array,
) {
  const measure = rasterStage("balloonDash");
  if (!measure || ink.length !== box.w * box.h) return;
  const page = nativeBitmapView(bitmap, stride, box);
  if (!page) return;
  const data = new Uint8Array(ink.length);
  const status = measure(box.w, page, ink, owned, Uint32Array.of(stride), data);
  if (status === 0) return null;
  if (status === 1) return { bounds: box, data };
}

export function tryDiamondPlate(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  rect: PixelRect,
  gray: Uint8Array,
  marked: Uint8Array,
) {
  const measure = rasterStage("diamondPlate");
  if (!measure || !isRasterRect(rect) || gray.length !== bounds.w * bounds.h)
    return;
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (!page) return;
  const data = new Uint8Array(gray.length);
  const levels = new Uint8Array(gray.length);
  const stats = new Float64Array(33);
  const layout = Uint32Array.of(rect.x, rect.y, rect.w, rect.h, stride);
  const size = measure(
    bounds.w,
    page,
    gray,
    marked,
    layout,
    data,
    levels,
    stats,
  );
  if (size === undefined || size > 8) return;
  if (!size) return null;
  const plates = Array.from({ length: size }, (_, i) => ({
    x: stats[i * 4 + 1],
    y: stats[i * 4 + 2],
    radius: stats[i * 4 + 3],
    score: stats[i * 4 + 4],
  }));
  return { plates, data, levels, level: stats[0] };
}

let railProfile: Float64Array | undefined;
export function tryPlateBacking(
  gray: Uint8Array,
  bounds: PixelRect,
  plates: { x: number; y: number; radius: number }[],
  directions: { dx: number; dy: number }[],
) {
  const trace = rasterStage("plateBacking");
  if (!trace || gray.length !== bounds.w * bounds.h) return;
  const words = Uint32Array.from(
    plates.flatMap(({ x, y, radius }) => [x, y, radius]),
  );
  const profile = (railProfile ??= Float64Array.from([
    ...[1, 2, 3].map((i) => Math.exp(-(i * i) / (2 * 0.85 ** 2))),
    ...directions.flatMap(({ dx, dy }) => [dx, dy]),
  ]));
  const data = new Uint8Array(gray.length);
  const preservedPen = new Uint8Array(data.length);
  if (trace(bounds.w, gray, words, profile, data, preservedPen) === 1)
    return { bounds, data, preservedPen };
}

export function tryDarkStock(
  width: number,
  original: Buffer,
  stencil: Uint8Array,
) {
  if (stencil.length < 1024) return;
  const status = rasterStage("darkStock")?.(width, original, stencil);
  if (status === 0 || status === 1) return status === 1;
}

// The caption reader already holds a tightly packed BGRA crop. Keep
// strided title selections on their existing page-coordinate path.
export function tryDisplayBins(
  bitmap: Buffer,
  width: number,
  b: PixelRect,
  selected: Uint8Array,
  hist: Uint32Array,
) {
  if (
    selected.length < 1024 ||
    b.x !== 0 ||
    b.y !== 0 ||
    b.w !== width ||
    b.h * width !== selected.length
  )
    return false;
  return rasterStage("displayBins")?.(width, bitmap, selected, hist) === 1;
}
