import type { Ink } from "./ideogramInk";
import type { PixelRect } from "./maskGeometry";
import { screenLuma } from "./ideogramScreen";
import { trySoftenTint } from "../runtimeSupport/nativeEdgeTone";
type Crop = Ink & { inkBounds: PixelRect | null };
export function darkSurface(data: Buffer, p: number) {
  const low = Math.min(data[p], data[p + 1], data[p + 2]);
  const high = Math.max(data[p], data[p + 1], data[p + 2]);
  if (high <= 138 && high - low <= 65) return { low, high };
}

export function neutralGlow(low: number, high: number, shift: number) {
  return low >= 32 && high <= 130 && high - low <= 48 && shift >= 5;
}

function chroma(a: Buffer, i: number) {
  const p = 4 * i;
  return (
    Math.max(a[p], a[p + 1], a[p + 2]) - Math.min(a[p], a[p + 1], a[p + 2])
  );
}
function removedLight(
  { original: s, stencil }: Crop,
  pixels: Buffer,
  i: number,
  d: number,
) {
  let run = 0;
  for (let k = 3; k <= 32; k++) {
    const j = i + k * d,
      p = 4 * j;
    if (!stencil[j] || s[p + 3] !== 255 || pixels[p + 3] !== 255) return false;
    if (
      Math.min(s[p], s[p + 1], s[p + 2]) >= 110 &&
      screenLuma(s, p) >= 140 &&
      Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) < 110
    ) {
      if (++run === 3) return true;
    } else run = 0;
  }
  return false;
}
// A clipped glow rises gradually towards an erased stroke. A foil edge,
// a flat colour patch and an isolated bright speck cannot supply this ramp.
function risingTint(crop: Crop, pixels: Buffer, i: number, d: number) {
  const { original: s, stencil } = crop;
  for (let k = -6; k <= 2; k++) {
    const j = i + k * d,
      inside = k >= 0;
    if (!!stencil[j] !== inside || s[4 * j + 3] !== 255) return false;
    if (k === -6) continue;
    for (let c = 0; c < 3; c++)
      if (Math.abs(s[4 * j + c] - s[4 * (j - d) + c]) > 24) return false;
  }
  return (
    chroma(s, i + 2 * d) >= chroma(s, i - 6 * d) + 14 &&
    removedLight(crop, pixels, i, d)
  );
}
function darkCut(s: Buffer, r: Buffer, i: number, j: number) {
  const p = 4 * j;
  return (
    !!darkSurface(r, 4 * i) &&
    chroma(r, i) <= 22 &&
    chroma(s, j) >= 15 &&
    Math.max(s[p], s[p + 1], s[p + 2]) <= 128 &&
    chroma(s, i) >= 15
  );
}
function tintShift(
  s: Buffer,
  r: Buffer,
  p: number,
  q: number,
  hits: Uint8Array,
  x: number,
) {
  const shift = s[q] - r[p];
  let total = 0;
  for (let z = -4; z <= 4; z++)
    if (hits[x + z]) total += (5 - Math.abs(z)) * (s[q + 4 * z] - r[p + 4 * z]);
  const amount = (0.76 * Math.sign(shift) * total) / 25 - 5;
  return Math.round(
    Math.sign(shift) * Math.min(54, Math.abs(shift), Math.max(0, amount)),
  );
}
function cutProfile(
  crop: Crop,
  pixels: Buffer,
  left: number,
  d: number,
  n: number,
) {
  const { original: s } = crop;
  const hits = new Uint8Array(n);
  for (let x = 0; x < n; x++) {
    const i = left + x;
    if (darkCut(s, pixels, i, i - d) && risingTint(crop, pixels, i, d))
      hits[x] = 1;
  }
  const shifts = new Int8Array(3 * n);
  for (let x = 0; x < n; x++) {
    if (!hits[x]) continue;
    let count = 0;
    for (let u = Math.max(0, x - 7); u <= Math.min(n - 1, x + 7); u++)
      count += hits[u];
    if (count < 7) continue;
    for (let c = 0; c < 3; c++) {
      const p = 4 * (left + x) + c;
      shifts[3 * x + c] = tintShift(s, pixels, p, p - 4 * d, hits, x);
    }
  }
  return shifts;
}
function fadeTint(r: Buffer, shifts: Int8Array, left: number, d: number) {
  for (let x = 0; 3 * x < shifts.length; x++) {
    if (!(shifts[3 * x] | shifts[3 * x + 1] | shifts[3 * x + 2])) continue;
    for (let k = 0; k < 3; k++) {
      const p = 4 * (left + x + d * k);
      if (!darkSurface(r, p)) break;
      for (let c = 0; c < 3; c++) {
        const delta = Math.round(shifts[3 * x + c] * (1 - k / 3));
        r[p + c] = Math.max(0, r[p + c] + delta);
      }
    }
  }
}
// The neutral fit must already have passed its own quality checks. Keep the
// remaining hue correction inside three owned rows, with no hue extrapolation.
export function softenClippedLight(crop: Crop, pixels: Buffer) {
  const { width: w, height: h, inkBounds: b } = crop;
  if (!b || b.h < 64 || Math.min(b.y, h - b.y - b.h) < 6) return;
  if (Math.min(b.x, w - b.x - b.w) < 1) return;
  if (trySoftenTint(crop, b, pixels)) return;
  for (const d of [w, -w]) {
    const left = b.x + w * (d > 0 ? b.y : b.y + b.h - 1);
    const shifts = cutProfile(crop, pixels, left, d, b.w);
    fadeTint(pixels, shifts, left, d);
  }
}
