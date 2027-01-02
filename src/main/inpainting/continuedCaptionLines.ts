import { consumeMaskRuns } from "../maskRowRuns";
import { neutralInk, type Crop } from "./ideogramPatchPaper";
import type { PixelRect } from "./maskGeometry";

// A white keyline cuts a long panel stroke into short disconnected
// islands. Their reappearance after erasure is expected only if the
// *whole* output under ownership consists of supported parallel lines.
function darkPlane(c: Crop, owner: Uint8Array, pixels: Buffer) {
  const plane = new Uint8Array(owner.length);
  let before = 0,
    after = 0,
    white = 0,
    count = 0;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i]) continue;
    const p = i * 4;
    if (!neutralInk(pixels, p) || !neutralInk(c.original, p)) return;
    count++;
    const v = pixels[p + 1];
    if (v > 230) white++;
    if (v < 151) plane[i] = 1;
    if (!c.stencil[i]) continue;
    before += Number(c.original[p + 1] < 151);
    after += plane[i];
  }
  if (before - after >= 180 && after < before * 0.86 && white > 0.68 * count)
    return plane;
}

function lineFit(c: Crop, runs: readonly number[], r: PixelRect, area: number) {
  const vertical = r.h > r.w;
  let u = 0,
    v = 0,
    uu = 0,
    uv = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      const x = (i % c.width) - r.x,
        y = Math.floor(i / c.width) - r.y;
      const a = vertical ? y : x,
        b = vertical ? x : y;
      u += a;
      v += b;
      uu += a * a;
      uv += a * b;
    }
  const slope = (area * uv - u * v) / (area * uu - u * u);
  return { slope, intercept: (v - slope * u) / area, vertical };
}

function supportedLine(
  c: Crop,
  runs: readonly number[],
  r: PixelRect,
  area: number,
) {
  const length = Math.max(r.w, r.h);
  if (length < 12 || area > length * 7) return;
  const { slope, intercept, vertical } = lineFit(c, runs, r, area);
  const thickness = Math.min(4, 1.4 + (0.5 * area) / length);
  let first = 0,
    last = 0,
    matched = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      const x = (i % c.width) - r.x,
        y = Math.floor(i / c.width) - r.y;
      const a = vertical ? y : x,
        b = vertical ? x : y;
      if (Math.abs(b - slope * a - intercept) > thickness) return;
      if (c.original[4 * i + 1] >= 171) continue;
      matched++;
      first += Number(a < length * 0.28);
      last += Number(a >= length * 0.72);
    }
  if (matched < 0.32 * area || Math.min(first, last) < 0.055 * area) return;
  return vertical ? Math.PI / 2 - Math.atan(slope) : Math.atan(slope);
}

/** Only refute the island test. The copy, context and composite
 * verifiers still see the original, unmodified proposal. */
export function continuedCaptionLines(
  c: Crop,
  owner: Uint8Array,
  pixels: Buffer,
) {
  if (owner.length > 1024 ** 2) return false;
  const plane = darkPlane(c, owner, pixels);
  if (!plane) return false;
  let direction: number | undefined;
  let long = 0,
    tiny = 0,
    failed = false;
  consumeMaskRuns(plane, c.width, c.height, 8, 1, (runs, area, r) => {
    if (failed) return;
    if (area < 9) {
      tiny += area;
      return;
    }
    const angle = supportedLine(c, runs, r, area);
    if (angle === undefined) {
      failed = true;
      return;
    }
    direction ??= angle;
    if (Math.abs(Math.sin(angle - direction)) > 0.055) failed = true;
    if (Math.max(r.w, r.h) >= 72) long++;
  });
  return !failed && tiny < 16 && long >= 4;
}
