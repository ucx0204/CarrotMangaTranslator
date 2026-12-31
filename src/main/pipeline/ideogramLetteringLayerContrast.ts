import type { PNG } from "pngjs";
import { rasterStage } from "../runtimeSupport/nativeRaster";
import { grow } from "./ideogramLetteringPixels";

export function flattenTransparency(pixels: PNG) {
  if (rasterStage("flattenReference")?.(pixels.width, pixels.data) === 1)
    return;
  for (let i = 0; i < pixels.data.length; i += 4) {
    const a = pixels.data[i + 3];
    if (a === 255) continue;
    for (let j = 0; j < 3; j++)
      pixels.data[i + j] = Math.round(255 - a + (a * pixels.data[i + j]) / 255);
    pixels.data[i + 3] = 255;
  }
}

// The pale join between two strokes must not become the new stroke.
function openPaper(ink: Uint8Array, i: number, w: number) {
  const across = (step: number) =>
    Math.min(ink[i - step] ?? 0, ink[i + step] ?? 0);
  const valley = Math.max(across(1), across(w), across(w - 1), across(w + 1));
  return Math.min(1, Math.max(0, 1 - (valley - ink[i]) / 110));
}

// A white keyline and a black stroke average to opaque gray at page
// resolution. Recover the ink independently of the surrounding white.
export function restoreSmallInk(
  { width: w, height: h, data }: PNG,
  density: number,
) {
  if (
    rasterStage("tinyStrokes")?.(w, new Float64Array([density]), data) !==
    undefined
  )
    return;
  const ink = new Uint8Array(w * h);
  let mass = 0,
    core = 0;
  for (let i = 0; i < ink.length; i++) {
    const k = i * 4;
    if (data[k] !== data[k + 1] || data[k] !== data[k + 2]) return;
    ink[i] = Math.round(((255 - data[k]) * data[k + 3]) / 255);
    mass += ink[i];
    core += ink[i] * ink[i];
  }
  if (!mass) return;
  const strength = core / (255 * mass);
  if (strength >= 0.78) return;
  const ratio = (255 * density * ink.length) / mass;
  const gain =
    Math.min(
      0.85,
      Math.max(0.45, 2.1 * (0.8 - strength) + 0.42 * (ratio - 0.9)),
    ) * Math.min(1, (0.8 - strength) * 10);
  const rim = grow(ink, w, h, 2);
  for (let i = 0; i < ink.length; i++) {
    const k = 4 * i;
    const a = Math.min(255, Math.max(data[k + 3], Math.round(rim[i] * 1.85)));
    if (!a) continue;
    const v = ink[i] && Math.min(a, ink[i] * (1 + gain * openPaper(ink, i, w)));
    data[k] = data[k + 1] = data[k + 2] = Math.round(255 - (255 * v) / a);
    data[k + 3] = a;
  }
}

export function restoreContrast(pixels: PNG) {
  if (rasterStage("letterContrast")?.(pixels.width, pixels.data) === 1) return;
  for (let i = 3; i < pixels.data.length; i += 4) {
    const opacity = Math.round((pixels.data[i] - 127.5) * 1.3 + 127.5);
    pixels.data[i] = Math.min(255, Math.max(0, opacity));
    if (!pixels.data[i]) pixels.data.fill(0, i - 3, i);
  }
}
