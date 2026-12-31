import { tryDarkStock } from "../runtimeSupport/nativePrint";
import { UnverifiedQwenCropError } from "./fluxCropIO";
import { matchIdeogramWhiteHalo } from "./ideogramWhiteHalo";
import { expandWindowMaskToPage } from "./inpaintingWindowMask";
import { unionWindowMasks } from "./koharuTypographyMask";
import type { Ink } from "./ideogramInk";
import type { PixelRect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";

type Candidate = Ink & { inkBounds: PixelRect | null };
type Stroke = { rect: PixelRect; data: Uint8Array; area: number };

function inkOnDarkStock(crop: Candidate) {
  const { original, stencil } = crop;
  const native = tryDarkStock(crop.width, original, stencil);
  if (native !== undefined) return native;
  let marked = 0,
    colour = 0,
    dark = 0,
    light = 0;
  for (let i = 0; i < stencil.length; i++) {
    const p = i * 4;
    if (original[p + 3] !== 255) return false;
    if (!stencil[i]) continue;
    marked++;
    const low = Math.min(original[p], original[p + 1], original[p + 2]);
    const high = Math.max(original[p], original[p + 1], original[p + 2]);
    light += Number(low >= 160);
    if (low <= 64 && high - low > 64 && high <= 205) colour++;
    dark += Number(high < 85);
  }
  return (
    marked > 0 &&
    light >= 0.018 * marked &&
    light <= 0.38 * marked &&
    colour >= 0.023 * marked &&
    dark >= 0.14 * marked
  );
}

function brightStrokes({ width, height, original, stencil }: Candidate) {
  const face = stencil.map((v, i) => {
    const p = i * 4;
    return Number(
      !!v && Math.min(original[p], original[p + 1], original[p + 2]) >= 160,
    );
  });
  return printMaskGrid(width, height).components(face, 80);
}

// Separate the pale strokes from little highlights by testing the coloured
// band around each connected component, including any gap between strokes.
function glowingStroke(crop: Candidate, part: Stroke) {
  const { width, height } = crop,
    { x, y, w, h } = part.rect;
  if (
    Math.min(w, h) < 6 ||
    Math.max(w, h) < 14 ||
    x < 8 ||
    y < 8 ||
    x + w + 8 > width ||
    y + h + 8 > height
  )
    return false;
  const border = { x: x - 8, y: y - 8, w: w + 16, h: h + 16 };
  const padded = expandWindowMaskToPage(
    { bounds: { x: 8, y: 8, w, h }, data: part.data },
    border.w,
    border.h,
  );
  return hasColourBand(
    crop,
    border,
    printMaskGrid(border.w, border.h).distance(padded),
  );
}

function hasColourBand(crop: Candidate, border: PixelRect, d: Float32Array) {
  const { width, original: src, stencil: mask } = crop;
  let n = 0,
    rich = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] < 2.5 || d[i] > 7) continue;
    n++;
    const j =
      (border.y + Math.floor(i / border.w)) * width + border.x + (i % border.w);
    if (!mask[j]) continue;
    const p = j * 4,
      low = Math.min(src[p], src[p + 1], src[p + 2]),
      high = Math.max(src[p], src[p + 1], src[p + 2]);
    if (low < 75 && high - low > 51 && high < 202) rich++;
  }
  return n > 96 && rich > 0.68 * n;
}

function strongest(high: number, b: number, g: number) {
  return high === b ? 0 : high === g ? 1 : 2;
}

// Require a range of hues close to the strokes and a clear falloff to the
// dark stock. A single ink colour or a multicoloured background is insufficient.
function distinctGlow(
  { original: src, stencil: mask }: Candidate,
  d: Float32Array,
) {
  const hues = [0, 0, 0];
  let near = 0,
    far = 0,
    outer = 0;
  for (let i = 0; i < d.length; i++) {
    if (!mask[i] || d[i] < 3 || d[i] > 23) continue;
    const p = i * 4,
      b = src[p],
      g = src[p + 1],
      r = src[p + 2],
      high = Math.max(b, g, r),
      low = Math.min(b, g, r);
    if (d[i] <= 7) {
      near++;
      if (high - low > 55 && low < 85) hues[strongest(high, b, g)]++;
    } else if (d[i] >= 17) {
      far++;
      outer += Number(high - low > 48);
    }
  }
  return (
    near >= 700 &&
    far > 0.18 * near &&
    outer < 0.3 * far &&
    hues.every((n) => n > 0.04 * near)
  );
}

function neutraliseGlow(
  { original: src, stencil: mask }: Candidate,
  d: Float32Array,
) {
  const out = Buffer.from(src);
  for (let i = 0; i < d.length; i++) {
    if (!mask[i] || d[i] >= 36) continue;
    const p = i * 4,
      low = Math.min(src[p], src[p + 1], src[p + 2]),
      high = Math.max(src[p], src[p + 1], src[p + 2]);
    if (d[i] > 10 && high > 210) continue;
    const a = Math.min(1, (36 - d[i]) / 11);
    const tone = Math.min(
      255,
      low + 0.19 * (high - low) + Math.max(0, low - 100) * 0.38,
    );
    for (let k = 0; k < 3; k++)
      out[p + k] = Math.round(src[p + k] + a * (tone - src[p + k]));
  }
  return out;
}

function limited({ inkBounds: b, stencil }: Candidate) {
  return (
    !!b &&
    b.w * b.h >= 16384 &&
    b.w * b.h <= 420000 &&
    stencil.length <= 1024 * 768
  );
}

/** Make bright lettering read as a single white title in the model input.
 * The original colours and ownership remain authoritative for compositing. */
export function ideogramGlowReference(crop: Candidate) {
  if (!limited(crop) || !inkOnDarkStock(crop)) return;
  const parts = brightStrokes(crop);
  if (parts.length < 3 || parts.length > 100) return;
  const { width: w, height: h } = crop;
  const candidates = parts.filter((part) => glowingStroke(crop, part));
  const coverage = candidates.reduce((n, p) => n + p.area, 0);
  if (candidates.length < 3 || coverage < 520 || coverage > 0.055 * w * h)
    return;
  const strokes = candidates
    .map(({ rect: bounds, data }) => ({ bounds, data }))
    .reduce(unionWindowMasks);
  const core = expandWindowMaskToPage(strokes, w, h);
  const d = printMaskGrid(w, h).distance(core);
  if (distinctGlow(crop, d)) return neutraliseGlow(crop, d);
}

function lowChannel(pixels: Buffer, i: number) {
  const p = 4 * i;
  return Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
}

// A bright replacement wall can cover all the old strokes. Require the
// original contrast against their own dark or coloured surrounds as well.
function retainsStroke(
  { width, original, stencil }: Candidate,
  pixels: Buffer,
  { rect: r, data, area }: Stroke,
) {
  let bright = 0,
    samples = 0,
    contrast = 0;
  // glowingStroke has already required eight pixels of context on each side.
  const steps = [6, -6, 6 * width, -6 * width];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const j = (r.y + Math.floor(i / r.w)) * width + r.x + (i % r.w);
    const tone = lowChannel(pixels, j);
    if (tone >= 130) bright++;
    for (const step of steps) {
      const k = j + step;
      if (!stencil[k] || lowChannel(original, k) > 80) continue;
      samples++;
      if (tone >= 130 && tone - lowChannel(pixels, k) >= 60) contrast++;
    }
  }
  return (
    bright >= 0.66 * area && samples >= 0.33 * area && contrast >= 0.6 * samples
  );
}

/** Only for a measured glow reference. A model can clear the colour band
 * while reproducing the bright lettering in precisely the same place. */
export function retainedIdeogramGlow(crop: Candidate, pixels: Buffer) {
  let matches = 0,
    total = 0,
    retained = 0;
  for (const part of brightStrokes(crop)) {
    if (!glowingStroke(crop, part)) continue;
    total += part.area;
    if (retainsStroke(crop, pixels, part)) {
      matches++;
      retained += part.area;
    }
  }
  return matches >= 3 && retained >= 0.5 * total;
}

export function finishGlow(
  base: Candidate,
  reference: Candidate,
  decoded: Buffer,
  pixels: Buffer,
  edgeTone: boolean,
  signal: AbortSignal,
  glow: boolean,
) {
  if (edgeTone && glow)
    pixels = matchIdeogramWhiteHalo(base, decoded, pixels, signal);
  if (reference === base) return pixels;
  if (retainedIdeogramGlow(base, pixels))
    throw new UnverifiedQwenCropError(
      "주변 그림과 일치하는 원문 제거 결과를 얻지 못했습니다.",
    );
  return edgeTone
    ? pixels
    : matchIdeogramWhiteHalo(base, decoded, pixels, signal, "dark");
}
