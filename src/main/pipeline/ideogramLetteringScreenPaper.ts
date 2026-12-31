import {
  measuredFill,
  tryScreenInterior,
  tryScreenDots,
  tryScreenPaper,
} from "../runtimeSupport/nativeScreenInk";
import type { PNG } from "pngjs";
import { byte } from "./ideogramLetteringColors";
import type { TitleIsland } from "./ideogramLetteringNumeralShape";
import { percentile } from "./ideogramLetteringPixels";
import { screenFrequency } from "./ideogramLetteringScreen";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Print = {
  box: TitleIsland;
  wave: NonNullable<ReturnType<typeof screenFrequency>>;
};

// Only sample closed interiors. Screentone covering the panel itself must
// not become a fill, even where the outside of the lettering touches it.
export function interiorScreen({ width: w, height: h, data }: PNG) {
  const a = new Float64Array(w + h),
    b = new Float64Array(w + h);
  let area = 0,
    strength = 0,
    regions = 0;
  function add(queue: Uint32Array, size: number) {
    if (size < w * h * 0.004) return;
    const measured = tryScreenInterior(w, data, queue, size, a, b);
    let local = measured ?? 0;
    if (measured === undefined)
      for (let j = 0; j < size; j++) {
        const i = queue[j],
          x = i % w,
          y = (i - x) / w,
          k = 4 * i;
        if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) continue;
        const diff =
          data[k] -
          (data[k - 8] + data[k + 8] + data[k - 8 * w] + data[k + 8 * w]) / 4;
        a[x + y] += diff;
        b[x + h - y] += diff;
        local += Math.abs(diff);
      }
    strength += local;
    area += size;
    if (local > size * 17) regions++;
  }
  function measure() {
    return interiorPattern(w, h, { a, b, area, strength, regions });
  }
  return { add, measure };
}

export function interiorPattern(
  w: number,
  h: number,
  {
    a,
    b,
    area,
    strength,
    regions,
  }: {
    a: Float64Array;
    b: Float64Array;
    area: number;
    strength: number;
    regions: number;
  },
) {
  if (regions < 2 || area < 0.065 * w * h || strength < area * 17) return;
  const wave = screenFrequency(a, b, strength * 1.5, 333);
  if (!wave) return;
  const k = Math.PI * 2 * wave.rate,
    contrast = Math.min(1, strength / (area * 55));
  const fill = (i: number, distance: number, pen: number) => {
    const x = i % w,
      y = (i - x) / w,
      u =
        Math.cos((x + y) * k - wave.ph1) + Math.cos((x + h - y) * k - wave.ph2);
    // Preserve a light margin between pale dots and the outside outline.
    const fade = Math.min(
      1,
      Math.max(0, distance - pen * (1.8 - contrast * 0.65)),
    );
    const dark = byte((0.9 * contrast - 1.35 - u) * 240 + 107);
    return 255 - fade * dark * (0.35 + 0.65 * contrast);
  };
  return measuredFill(fill, { width: w, height: h, wave, contrast });
}

function touchesContour(contour: Uint8Array, i: number, w: number) {
  return (
    contour[i - 1] === 255 ||
    contour[i + 1] === 255 ||
    contour[i - w] === 255 ||
    contour[i + w] === 255
  );
}

function paperSample(
  { width: w, height: h, data }: PNG,
  { wave }: Print,
  contour: Uint8Array,
  q: Uint32Array,
  size: number,
) {
  const k = Math.PI * 2 * wave.rate;
  const shades = new Uint32Array(256),
    phases = new Uint32Array(24);
  const native = tryScreenDots(
    w,
    data,
    contour,
    q.subarray(0, size),
    wave,
    shades,
    phases,
  );
  if (native !== undefined) return native ?? undefined;
  let area = 0,
    dark = 0,
    white = 0,
    u = 0,
    v = 0;
  for (let j = 0; j < size; j++) {
    const i = q[j],
      x = i % w,
      y = (i - x) / w;
    if (touchesContour(contour, i, w)) continue;
    const shade = data[i * 4 + 1],
      ink = 255 - shade;
    const a = Math.cos((x + y) * k - wave.ph1),
      b = Math.cos((x + h - y) * k - wave.ph2);
    // Both diagonal components of the measured screen must be present in
    // this closed area. A nearby frame or a single hatch is insufficient.
    u -= ink * a;
    v -= ink * b;
    dark += ink;
    area++;
    if (shade > 233) white++;
    shades[shade]++;
    phases[Math.min(23, Math.floor((a + b + 2) * 6))]++;
  }
  if (area < 64 || dark < 14 * area || Math.min(u, v) < 0.33 * dark) return;
  return {
    shades,
    phases,
    area,
    light: white >= 0.38 * area && dark <= 78 * area,
  };
}

// Assign the original tonal distribution to the phases of the new screen.
// Correlation alone blurs tiny black dots after a second resize.
function matchPaperTones(
  shades: Uint32Array,
  phases: Uint32Array,
  area: number,
) {
  let offset = 0;
  return Float64Array.from(phases, (count) => {
    const midpoint = offset + count * 0.5;
    offset += count;
    return percentile(shades, midpoint / area);
  });
}

// Thin outlines that touch a panel edge often merge into one large island.
// Looking at its bounding rectangle includes the black frame and the face
// behind the sound. Only use repeated, enclosed impressions on paper.
export function printedDots(src: PNG, prints: Print[], mask: Uint8Array) {
  const { width: w, height: h } = src;
  const shades = new Uint32Array(256),
    phases = new Uint32Array(24);
  const matched = new Set<Print>();
  mask.fill(0);
  for (const { box } of prints) for (const i of box.indices) mask[i] = 255;
  let count = 0,
    area = 0,
    shadow = 0;
  visitLetteringCounters(mask, w, (q, size) => {
    if (size < Math.max(80, w * h * 0.0015)) return;
    const x = q[0] % w,
      y = (q[0] - x) / w;
    const print = prints.find(
      ({ box: b }) => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h,
    );
    if (!print) return;
    const sample = paperSample(src, print, mask, q, size);
    if (!sample) return;
    if (!sample.light) {
      shadow += sample.area;
      return;
    }
    for (let i = 0; i < 256; i++) shades[i] += sample.shades[i];
    for (let i = 0; i < 24; i++) phases[i] += sample.phases[i];
    count++;
    area += sample.area;
    matched.add(print);
  });
  if (
    count < 2 ||
    matched.size !== prints.length ||
    area < w * h * 0.035 ||
    shadow > area * 0.06 ||
    phases.some((n) => n < 6)
  )
    return;
  const tones = matchPaperTones(shades, phases, area);
  if (tones[0] > 114 || tones[16] < 226) return;
  return tones;
}
// Check the same positions before and after erasure. White-edged brush
// strokes can enclose the dots of the panel. In that case cleaning away
// the brush exposes even more texture in the same part of the picture.
export function screenOnPaper(
  src: PNG,
  clean: PNG | undefined,
  prints: Print[],
) {
  const { width: w, height: h, data } = src;
  if (!clean || w !== clean.width || h !== clean.height) return false;
  const native = tryScreenPaper(src, clean, prints);
  if (native !== undefined) return native;
  const grain = (p: PNG["data"], k: number) =>
    Math.abs(p[k] - 0.25 * (p[k - 8] + p[k + 8] + p[k - 8 * w] + p[k + 8 * w]));
  return prints.every(({ box }) => {
    let before = 0,
      after = 0,
      shared = 0,
      cleared = 0;
    for (let y = box.y + 4; y < box.y + box.h - 4; y++)
      for (let x = box.x + 4; x < box.x + box.w - 4; x++) {
        const k = 4 * (w * y + x) + 1,
          a = grain(data, k),
          b = grain(clean.data, k);
        before += a;
        after += b;
        shared += Math.min(a, b);
        cleared += Number(clean.data[k] - data[k] > 48);
      }
    return (
      after >= before * 0.95 &&
      shared > before * 0.57 &&
      cleared > box.w * box.h * 0.02
    );
  });
}
