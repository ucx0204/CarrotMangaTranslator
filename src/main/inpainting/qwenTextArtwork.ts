import {
  type ArtworkInputs,
  nativeBounds,
  cropArtworkInputs,
  twoToneGrid,
  illustratedPrint,
  measurePrintedTones,
} from "./qwenIllustrationTone";
import {
  tryPrintClass,
  tryIllustratedWindow,
  tryDisplayWash,
  tryInkWeights,
  tryArtworkBlend,
} from "../runtimeSupport/nativeArtwork";
import { unsupportedQwenPrediction } from "./qwenSourceContinuation";
import { trimWindowMask } from "./koharuTypographyMask";
import { expandRect, mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { distanceToMask } from "./pageMaskComposite";
import { maskComponents } from "./rasterMasks";
import {
  matchQwenCompositeTone,
  type QwenArtworkContext,
  qwenToneTarget,
} from "./qwenCompositeTone";

type Ink = ReturnType<typeof maskComponents>[number];
export function hasTwoToneDisplayType(inputs: ArtworkInputs) {
  return tryPrintClass(inputs, "display") ?? twoToneGrid(inputs);
}
export function isLargeIllustratedPrint(
  inputs: ArtworkInputs,
  reviewedFill = false,
) {
  return (
    tryPrintClass(inputs, reviewedFill ? "reviewed" : "illustrated") ??
    illustratedPrint(inputs, reviewedFill)
  );
}
/** Encode context at the working resolution, then write the edit on the
 * native grid. Decoder drift in neighbouring panel art must not be written
 * back merely because that art was visible in the model's input. */
export function compositeQwenArtwork(
  source: Buffer,
  prediction: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
  weights?: Float32Array,
  context?: QwenArtworkContext,
): Buffer {
  const result = Buffer.from(source);
  const alpha =
    tryArtworkBlend(result, prediction, stencil, width, height, weights) ??
    blendArtwork(source, prediction, stencil, width, height, result, weights);
  if (!context || weights) return result;
  const tone = qwenToneTarget(context.request, context.signal);
  if (!tone) return result;
  const field = { width, height, original: source, stencil };
  const adjusted = matchQwenCompositeTone(
    tone,
    field,
    alpha,
    prediction,
    result,
  );
  if (adjusted === result) return result;
  const { ownership } = tone;
  const inkBounds = nativeBounds(ownership, width, height);
  const crop = { ...field, stencil: ownership, inkBounds };
  return unsupportedQwenPrediction(crop, adjusted) ? result : adjusted;
}

/** A white keyline around typeset dialogue can separate the printed letters
 * from a flower, balloon border or strand running through the detector box. */
export function qwenTextArtworkWeights(
  source: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
): Float32Array | undefined {
  const native = tryInkWeights(source, stencil, width, height);
  if (native !== undefined) return native ?? undefined;
  const luminance = Uint8Array.from(stencil, (_, i) => {
    const p = i * 4;
    return (29 * source[p] + 150 * source[p + 1] + 77 * source[p + 2]) / 256;
  });
  const ink = luminance.map((value) => Number(value < 117));
  const layers = findTypesetInk(ink, stencil, width, height);
  if (!layers) return;
  const { type, pen, spans } = layers;
  const toType = distanceToMask(type, width, height);
  const toPen = distanceToMask(pen, width, height);
  if (!hasWhiteKeyline(luminance, toType, toPen)) return;
  spans.sort((a, b) => a - b);
  const radius = Math.min(24, Math.max(8, 0.82 * spans[spans.length >> 1]));
  return toType.map((d, i) => {
    const nearType = Math.min(1, Math.max(0, (radius - d) / 3));
    const p = toPen[i];
    const preservePen = d > p + 4 ? Math.min(1, Math.max(0, (p - 3.5) / 4)) : 1;
    return nearType * preservePen;
  });
}

function findTypesetInk(
  ink: Uint8Array,
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  const type = new Uint8Array(stencil.length);
  const pen = new Uint8Array(stencil.length);
  const spans: number[] = [];
  let selected = 0;
  let printed = 0;
  for (const part of maskComponents(ink, width, height, 2)) {
    const pixels = componentPixels(part, width);
    const owned = pixels.reduce((n, i) => n + Number(Boolean(stencil[i])), 0);
    selected += owned;
    if (
      owned >= 0.8 * part.area &&
      part.area >= 3 &&
      insideCrop(part, width, height)
    ) {
      for (const pixel of pixels) type[pixel] = 1;
      printed += owned;
      spans.push(Math.max(part.rect.w, part.rect.h));
    } else if (owned < 0.28 * part.area && part.area >= 20) {
      for (const pixel of pixels) pen[pixel] = 1;
    }
  }
  if (spans.length < 6 || printed < 0.84 * selected || !pen.some(Boolean))
    return;
  return { type, pen, spans };
}

function componentPixels(part: Ink, width: number) {
  const pixels: number[] = [];
  const { x, y, w } = part.rect;
  part.data.forEach((set, i) => {
    if (set) pixels.push((y + Math.floor(i / w)) * width + x + (i % w));
  });
  return pixels;
}

function insideCrop({ rect }: Ink, width: number, height: number) {
  return (
    rect.x > 0 &&
    rect.y > 0 &&
    rect.x + rect.w < width &&
    rect.y + rect.h < height
  );
}

function hasWhiteKeyline(
  gray: Uint8Array,
  type: Float32Array,
  pen: Float32Array,
) {
  let near = 0,
    nearWhite = 0,
    far = 0,
    farWhite = 0;
  for (let i = 0; i < gray.length; i++) {
    if (pen[i] <= 1) continue;
    const white = Number(gray[i] > 242);
    if (type[i] >= 1.5 && type[i] < 2.5) {
      near++;
      nearWhite += white;
    } else if (type[i] >= 6.5 && type[i] < 9.5) {
      far++;
      farWhite += white;
    }
  }
  return (
    near >= 32 &&
    far >= 32 &&
    nearWhite / near >= 0.78 &&
    nearWhite / near - farWhite / far > 0.1
  );
}

export function qwenCropCompositeWeights(
  { original, stencil, width, height }: ArtworkInputs,
  speech: boolean | undefined,
  crop?: { sourceReference: boolean },
) {
  if (speech) return qwenTextArtworkWeights(original, stencil, width, height);
  if (crop?.sourceReference)
    return Float32Array.from(stencil, (on) => Number(!!on));
}

export function largeIllustratedWindow(
  bitmap: Buffer,
  pageWidth: number,
  pageHeight: number,
  mask: InpaintingWindowMask,
  reviewedFill = false,
) {
  const core = trimWindowMask(mask).bounds;
  if (Math.min(core.w, core.h) < 95 || Math.max(core.w, core.h) < 180)
    return false;
  const box = expandRect(core, pageWidth, pageHeight, 32);
  const stencil = projectWindowMask(mask, box);
  const native = tryIllustratedWindow(
    bitmap,
    pageWidth,
    box,
    stencil,
    reviewedFill,
  );
  if (native !== undefined) return native;
  const inputs = cropArtworkInputs(bitmap, pageWidth, box, stencil);
  return isLargeIllustratedPrint(inputs, reviewedFill);
}

/** Large grayscale display faces can bleach the illustration well beyond
 * their detector outline. Measure the falloff at three distances and keep
 * original drawing ink that continues from outside the optical shoulder. */
export function washedDisplayTitle(
  bitmap: Buffer,
  width: number,
  height: number,
  selected: InpaintingWindowMask,
) {
  const { w, h } = selected.bounds;
  if (w < Math.max(480, 0.42 * width, 1.65 * h) || h < 120 || w > 6 * h) return;
  const radius = Math.min(32, Math.max(12, Math.round(0.05 * h)));
  const box = expandRect(selected.bounds, width, height, 2 * radius + 8);
  if (box.w * box.h > 1_450_000) return;
  const core = projectWindowMask(selected, box);
  const native = tryDisplayWash(
    bitmap,
    width,
    box,
    core,
    selected.bounds,
    radius,
  );
  if (native !== undefined) return native ? trimWindowMask(native) : undefined;
  return measureWash(
    cropArtworkInputs(bitmap, width, box, core),
    box,
    selected.bounds,
    radius,
  );
}
function measureWash(
  { original: src, stencil: core }: ArtworkInputs,
  box: PixelRect,
  { w, h }: PixelRect,
  radius: number,
) {
  const { marked, pale, coloured } = measurePrintedTones(src, core);
  if (
    marked < 0.19 * w * h ||
    marked > 0.77 * w * h ||
    pale < 0.2 * marked ||
    coloured > 0.01 * marked
  )
    return;
  const gray = core.map((_, i) => src[4 * i + 1]);
  const face = gray.map((level, i) => Number(!!core[i] && level < 150));
  const strokes = maskComponents(face, box.w, box.h, Math.round(0.002 * w * h));
  const large = strokes.filter(
    ({ rect }) => rect.w > 0.035 * w && rect.h > 0.085 * h,
  );
  if (large.length < 5 || large.length > 40) return;
  const distance = distanceToMask(core, box.w, box.h);
  if (!hasDisplayFalloff(gray, distance, radius)) return;
  const toDrawing = distanceToExposedDrawing(gray, distance, box, radius);
  return trimWindowMask({
    bounds: box,
    data: core.map((on, i) =>
      Number(on || (distance[i] < radius && toDrawing[i] > 1.7)),
    ),
  });
}

function distanceToExposedDrawing(
  gray: Uint8Array,
  distance: Float32Array,
  box: { w: number; h: number },
  radius: number,
) {
  const exposed = gray.map((level, i) => Number(level < 75 && distance[i] > 2));
  const drawing = new Uint8Array(gray.length);
  for (const part of maskComponents(exposed, box.w, box.h, 110)) {
    const { rect, data } = part;
    let outside = false,
      near = 0;
    data.forEach((on, i) => {
      if (!on) return;
      const d =
        distance[
          (rect.y + Math.floor(i / rect.w)) * box.w + rect.x + (i % rect.w)
        ];
      outside ||= d > radius + 8;
      near += Number(d < radius);
    });
    if (outside && near >= 5) mergeMaskIntoPage(drawing, box.w, rect, data);
  }
  return distanceToMask(drawing, box.w, box.h);
}

function hasDisplayFalloff(
  gray: Uint8Array,
  distance: Float32Array,
  radius: number,
) {
  const bands = [
    [0, 0.29],
    [0.61, 0.95],
    [1.58, 2.35],
  ].map(([lo, hi]) => {
    let count = 0,
      dark = 0,
      white = 0;
    for (let i = 0; i < gray.length; i++) {
      if (distance[i] <= lo * radius || distance[i] > hi * radius) continue;
      count++;
      dark += Number(gray[i] < 155);
      white += Number(gray[i] > 244);
    }
    return { count, dark: dark / count, white: white / count };
  });
  const [inner, middle, outer] = bands;
  return (
    bands.every((b) => b.count >= 400) &&
    inner.white >= 0.7 &&
    inner.dark < 0.065 &&
    middle.dark > inner.dark + 0.014 &&
    outer.dark > middle.dark + 0.025 &&
    outer.white < inner.white - 0.065
  );
}
function blendArtwork(
  source: Buffer,
  prediction: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
  result: Buffer,
  weights?: Float32Array,
) {
  const alpha =
    weights ??
    distanceToMask(stencil, width, height).map((distance) =>
      Math.min(1, Math.max(0, (6 - distance) / 2)),
    );

  alpha.forEach((weight, index) => {
    if (!weight) return;
    const offset = index * 4;
    // At the very outside of a soft shoulder, rounding decoder variation
    // can alter an original ink dot by one shade even on intact artwork.
    if (!weights && weight < 0.25 && !stencil[index]) {
      const delta = Math.max(
        ...[0, 1, 2].map((c) =>
          Math.abs(prediction[offset + c] - source[offset + c]),
        ),
      );
      if (weight * delta <= 3) return;
    }
    for (let channel = 0; channel < 3; channel++) {
      const p = offset + channel;
      result[p] = Math.round(source[p] + weight * (prediction[p] - source[p]));
    }
  });

  return alpha;
}
