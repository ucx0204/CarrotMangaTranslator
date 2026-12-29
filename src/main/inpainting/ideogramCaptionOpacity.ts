import type { Ink } from "./ideogramInk";
import { expandRect, type PixelRect } from "./maskGeometry";

type Crop = Ink & { inkBounds?: PixelRect | null };
type Sample = { crop: Crop; frame: PixelRect; decoded: Buffer };

function neutral(b: Buffer, i: number) {
  return (
    b[i + 3] === 255 &&
    Math.abs(b[i] - b[i + 1]) <= 5 &&
    Math.abs(b[i + 2] - b[i + 1]) <= 5
  );
}

function visit(
  { crop, frame: f, decoded }: Sample,
  sample: (i: number, source: number, prediction: number) => void,
) {
  const { original, width } = crop;
  for (let y = f.y; y < f.y + f.h; y++) {
    let i = y * width + f.x;
    for (let x = 0; x < f.w; x++, i++) {
      const j = 4 * i;
      if (!neutral(original, j)) return false;
      sample(i, original[j + 1], decoded[j + 1]);
    }
  }
  return true;
}

// Artwork viewed through a white translucent panel has C = a + (1-a/255) P.
// Fit a from visible dark strokes, where that equation is well conditioned.
function measuredOpacity(s: Sample) {
  const hist = new Uint32Array(256);
  let marks = 0,
    cleared = 0,
    selected = 0,
    evidence = 0;
  const valid = visit(s, (i, a, b) => {
    if (s.crop.stencil[i]) {
      selected++;
      if (a < 65) marks++;
      if (a > 150 && b < 90) cleared++;
      return;
    }
    if (b > 62) return;
    evidence++;
    hist[Math.max(0, Math.round((255 * (a - b)) / (255 - b)))]++;
  });
  if (
    !valid ||
    selected < 1800 ||
    marks < 0.025 * selected ||
    cleared < 0.08 * selected ||
    evidence < 260
  )
    return;
  let remaining = evidence / 2;
  for (let a = 0; a < hist.length; a++) {
    remaining -= hist[a];
    if (remaining > 0) continue;
    if (a >= 48 && a <= 210) return a;
    return;
  }
}

function lighten(g: number, a: number) {
  return Math.round(g + ((255 - g) * a) / 255);
}

// Independently test bright paper, screen midtones and both sides of the
// crop. A flat grey mark or a single boundary line is insufficient evidence.
function agrees(s: Sample, opacity: number) {
  const f = s.frame;
  let total = 0,
    matches = 0,
    light = 0,
    mid = 0,
    left = 0,
    right = 0;
  visit(s, (i, a, b) => {
    if (s.crop.stencil[i]) return;
    total++;
    if (Math.abs(a - lighten(b, opacity)) > 20) return;
    matches++;
    if (b > 215) light++;
    else if (b > 72) mid++;
    else if (i % s.crop.width < f.x + f.w * 0.5) left++;
    else right++;
  });
  return (
    matches >= 0.9 * total &&
    Math.min(light, mid) >= 0.055 * total &&
    Math.min(left, right) >= Math.max(40, 0.04 * total)
  );
}

/** Ideogram sometimes removes an entire translucent caption box along with
 * the type. Restore its measured opacity over the generated art. Keep the
 * original compositor, acceptance check and all unselected pixels intact. */
export function restoreCaptionOpacity(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
) {
  const { width, height, inkBounds: b } = crop;
  if (!b || Math.min(b.w, b.h) < 46 || b.w * b.h > 360000) return;
  const frame = expandRect(b, width, height, 12);
  const s = { crop, frame, decoded };
  const opacity = measuredOpacity(s);
  if (!opacity || !agrees(s, opacity)) return;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let i = y * width + b.x, end = i + b.w; i < end; i++) {
      if (!crop.stencil[i]) continue;
      const j = 4 * i;
      pixels.fill(lighten(decoded[j + 1], opacity), j, j + 3);
    }
  }
}
