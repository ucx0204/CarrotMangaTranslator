import type { TranslationBlock } from "../../shared/textTypes";
import type { PNG } from "pngjs";
import {
  tryTitleSpread,
  tryTitleIntegrity,
  tryEaseWeight,
} from "../runtimeSupport/nativeTitlePressure";
import { describeLetteringText } from "../../shared/letteringTextStructure";
import { measureBrush } from "./ideogramLetteringBrush";
import { colorBoundary, twoInks } from "./ideogramLetteringColors";
import type { InkFrame } from "./ideogramLetteringEdges";
import { letteringEnclosures } from "./ideogramLetteringFlourish";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { contourLength } from "./ideogramLetteringRelief";

// Large, opaque, color-printed letters on a bright keyline. A single
// color break between words is already handled by the split-ink path.
function printed(p: LetteringPalette) {
  const { frame, samples, inks } = p;
  if (frame.h < 160 || p.noise < 48 || samples.length < 480 || inks.length > 2)
    return false;
  if (
    inks.some(
      (g) =>
        g.hue < 0 ||
        g.light ||
        g.rim < 0.92 ||
        g.width < Math.max(16, frame.h * 0.08) ||
        !bright(g.surround),
    )
  )
    return false;
  if (inks.length === 2 && (colorBoundary(p, "x") || colorBoundary(p, "y")))
    return false;
  return !!twoInks(p);
}
function bright(rgb: number) {
  return Math.min(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255) >= 228;
}
export function heavyTitle(
  block: TranslationBlock,
  src: PNG,
  p: LetteringPalette,
) {
  const t = block.translatedText;
  if (
    block.sourceDirection !== "horizontal" ||
    block.fontSizeIntent === "manual" ||
    t.includes("\n") ||
    !printed(p)
  )
    return;
  const { hangul } = describeLetteringText(t);
  // Double stems with two short ticks can close up even in a large
  // display face. Leave them on the established guide path.
  if (
    hangul.length < 4 ||
    p.frame.w < hangul.length * 76 ||
    hangul.some((c) => c.vowel === "ㅖ" || c.vowel === "ㅒ")
  )
    return;
  const { hx, vy, rough, width } = measureBrush(src, p);
  if (
    Math.min(hx.concentration, vy.concentration) < 0.35 ||
    Math.max(Math.abs(hx.angle), Math.abs(vy.angle)) > 3 ||
    rough > 0.06 ||
    width < p.frame.h * 0.08
  )
    return;
  return { specimen: { ...block, fontFamily: "black-han-sans" }, heavy: true };
}

// The serif guide lightens crossbars vertically and grows stems sideways.
// Display faces can reduce both dimensions with the same interpolation.
export function spread(
  mask: Uint8Array,
  w: number,
  depths: number[],
  edge: number,
  grow: boolean,
  step = grow ? 1 : w,
) {
  const native = tryTitleSpread(mask, w, depths, edge, grow, step);
  if (native) return native;
  const out = mask.slice();
  const margin = w * (Math.ceil(Math.max(...depths)) + 1);
  const select = grow ? Math.max : Math.min;
  for (let i = margin; i < out.length - margin; i++) {
    let a = mask[i];
    if (grow ? a === 255 : !a) continue;
    const x = i % w,
      depth = depths[Number(x >= edge)];
    const n = Math.floor(depth),
      mix = depth - n;
    if (step === 1 && (x <= n || x >= w - n - 1)) continue;
    for (let k = 1; k <= n; k++)
      a = select(a, mask[i - k * step], mask[i + k * step]);
    const b = select(a, mask[i - (n + 1) * step], mask[i + (n + 1) * step]);
    out[i] = Math.round(a + (b - a) * mix);
  }
  return out;
}

// Reuse a fresh destination buffer as scratch storage for the queue.
export function intact(
  before: Uint8Array,
  after: Uint8Array,
  w: number,
  pixels: Uint8Array,
) {
  if (pixels.byteOffset % 4) return false;
  const q = new Uint32Array(pixels.buffer, pixels.byteOffset, before.length);
  const native = tryTitleIntegrity(before, after, w);
  if (native !== undefined) return native;
  const m = new Uint8Array(before.length),
    b = m.slice();
  function count(mask: Uint8Array, threshold: number, ink: boolean) {
    if (threshold === 128) return letteringEnclosures(mask, m, w, q, ink).count;
    for (let i = 0; i < mask.length; i++) b[i] = mask[i] >= threshold ? 255 : 0;
    return letteringEnclosures(b, m, w, q, ink).count;
  }
  for (const t of [90, 128, 180])
    for (const ink of [true, false])
      if (count(before, t, ink) !== count(after, t, ink)) return false;
  return true;
}

// Estimate the typical stroke width from the current mask, including
// the model's own contours. Only reduce ink. Keep all enclosed spaces
// and disconnected strokes even at the two adjacent opacity thresholds.
export function easeTitleWeight(
  mask: Uint8Array,
  w: number,
  area: InkFrame,
  prior?: number,
) {
  const native = tryEaseWeight(mask, w, area, prior);
  if (native !== undefined) return native ?? undefined;
  let mass = 0;
  for (const a of mask) mass += a / 255;
  const fill = mass / (area.w * area.h);
  if (fill < 0.42 || fill > 0.8) return;
  const stroke = (2 * mass) / Math.max(1, contourLength(mask, w));
  if (stroke < 10 || stroke > area.h * 0.25) return;
  if (prior && Math.abs(stroke - prior) > prior * 0.25) return;
  const inset = Math.min(4, stroke * 0.11),
    axes = [inset, inset];
  const first = spread(mask, w, axes, 0, false, 1);
  const next = spread(first, w, axes, 0, false);
  if (!intact(mask, next, w, new Uint8Array(mask.length * 4))) return;
  mask.set(next);
  return stroke;
}
