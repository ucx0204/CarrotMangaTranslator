import type { PixelRect } from "./maskGeometry";
import { cropBitmapFromPage, maskBoundsInRect } from "./imageRaster";
import { distanceToMask } from "./pageMaskComposite";
export type ArtworkInputs = {
  original: Buffer;
  stencil: Uint8Array;
  width: number;
  height: number;
};

export function cropArtworkInputs(
  bitmap: Buffer,
  pageWidth: number,
  box: PixelRect,
  stencil: Uint8Array,
): ArtworkInputs {
  return {
    original: cropBitmapFromPage(bitmap, pageWidth, box),
    stencil,
    width: box.w,
    height: box.h,
  };
}

export function nativeBounds(mask: Uint8Array, w: number, h: number) {
  return maskBoundsInRect(mask, w, { x: 0, y: 0, w, h });
}

/** Heavy two-tone display type can fill most of the selected area with
 * lettering. Encoding that image as a handwritten caption copies it back.
 * Measure the interiors of both ink tones on a quarter-resolution grid. */
export function twoToneGrid(inputs: ArtworkInputs) {
  const { original, stencil, width, height } = inputs;
  const bounds = nativeBounds(stencil, width, height);
  if (!bounds || Math.min(bounds.w, bounds.h) < 250) return false;
  const cols = Math.ceil(bounds.w / 4),
    rows = Math.ceil(bounds.h / 4);
  const black = new Uint8Array(cols * rows),
    grey = new Uint8Array(black.length);
  let marked = 0,
    coloured = 0;
  for (let i = 0; i < black.length; i++) {
    const pos =
      (bounds.y + 4 * Math.floor(i / cols)) * width + bounds.x + 4 * (i % cols);
    const p = 4 * pos,
      b = original[p],
      g = original[p + 1],
      r = original[p + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const selected = !!stencil[pos];
    marked += Number(selected);
    coloured += Number(selected && chroma > 14);
    const outside = !selected || chroma > 8;
    black[i] = Number(outside || g > 31);
    grey[i] = Number(outside || g < 55 || g > 129);
  }
  if (marked < 4000 || coloured > 0.012 * marked) return false;
  const radius = Math.max(1.5, (Math.min(bounds.w, bounds.h) * 0.013) / 4);
  const interior = (outside: Uint8Array) =>
    distanceToMask(outside, cols, rows).reduce(
      (n, d) => n + Number(d > radius),
      0,
    ) / marked;
  return interior(black) > 0.105 && interior(grey) > 0.045;
}

/** Large overprints on actual line art and halftone need the full illustrated
 * reference. The paper immediately outside the print distinguishes them
 * from ordinary dialogue on a flat field. */
export function illustratedPrint(inputs: ArtworkInputs, reviewedFill = false) {
  const { original, stencil, width, height } = inputs;
  const bounds = nativeBounds(stencil, width, height);
  if (
    !bounds ||
    Math.min(bounds.w, bounds.h) < 95 ||
    Math.max(bounds.w, bounds.h) < 180
  )
    return false;
  const { marked, dark, pale, coloured } = measurePrintedTones(
    original,
    stencil,
  );
  const fill = marked / (bounds.w * bounds.h);
  // Dense fallback boxes are only eligible with an approved title selection.
  const dense = fill >= 0.91;
  if (
    marked < 10600 ||
    fill <= 0.13 ||
    dense !== reviewedFill ||
    coloured >= 0.07 * stencil.length
  )
    return false;
  if (dark <= 0.075 * marked || dark >= 0.76 * marked || pale <= 0.12 * marked)
    return false;
  return hasTexturedPrintBank(original, distanceToMask(stencil, width, height));
}

export function measurePrintedTones(original: Buffer, stencil: Uint8Array) {
  let marked = 0,
    dark = 0,
    pale = 0,
    coloured = 0;
  for (let i = 0; i < stencil.length; i++) {
    const j = 4 * i;
    if (
      Math.max(original[j], original[j + 1], original[j + 2]) -
        Math.min(original[j], original[j + 1], original[j + 2]) >
      38
    )
      coloured++;
    if (!stencil[i]) continue;
    marked++;
    const gray =
      (29 * original[j] + 150 * original[j + 1] + 77 * original[j + 2]) / 256;
    dark += Number(gray < 105);
    pale += Number(gray > 225);
  }
  return { marked, dark, pale, coloured };
}

function hasTexturedPrintBank(original: Buffer, distance: Float32Array) {
  let count = 0,
    midtones = 0,
    total = 0,
    squared = 0;
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] <= 6 || distance[i] >= 27) continue;
    const j = 4 * i,
      v =
        (29 * original[j] + 150 * original[j + 1] + 77 * original[j + 2]) / 256;
    count++;
    total += v;
    squared += v * v;
    midtones += Number(v >= 55 && v <= 216);
  }
  return (
    count > 100 &&
    midtones > 0.1 * count &&
    squared / count - (total / count) ** 2 > 18 ** 2
  );
}

export function hasWhitePrintRim(gray: Uint8Array, distance: Float32Array) {
  let inside = 0,
    ink = 0,
    white = 0,
    near = 0,
    nearWhite = 0,
    far = 0,
    farWhite = 0;
  for (let i = 0; i < gray.length; i++) {
    const d = distance[i],
      v = gray[i];
    if (d === 0) {
      inside++;
      ink += Number(v < 130);
      white += Number(v >= 245);
    } else if (d < 3.1) {
      near++;
      nearWhite += Number(v >= 245);
    } else if (d > 10 && d < 17) {
      far++;
      farWhite += Number(v >= 245);
    }
  }
  if (near < 50 || far < 50 || inside < 400) return false;
  return (
    ink > inside * 0.06 &&
    white > inside * 0.23 &&
    nearWhite / near > farWhite / far + 0.055
  );
}
