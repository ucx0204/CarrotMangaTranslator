import { drawDryInk, type InkWorkspace } from "./ideogramLetteringDryInk";
import type { dryInkProfile } from "./ideogramLetteringDryInkRun";
import type { PNG } from "pngjs";
import { difference, fraction, toneAt } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { letteringDistances } from "./ideogramLetteringEffects";
import { percentile } from "./ideogramLetteringPixels";

import type { penWorkspace } from "./ideogramLetteringPenCheck";
// White inset lines and teeth increase edge length even if the total ink
// area hardly changes. Keep one scalar to avoid adding them twice.
export function contourLength(mask: Uint8Array, w: number) {
  let n = 0;
  for (let i = w; i < mask.length; i++) {
    const active = mask[i] >= 128;
    n +=
      Number(active !== mask[i - 1] >= 128) +
      Number(active !== mask[i - w] >= 128);
  }
  return n;
}
export type Engraving = {
  kind: "hollow" | "hatch";
  period: number;
  contour?: number;
  dry?: ReturnType<typeof dryInkProfile>;
};
export function inspectEngraving(
  source: PNG,
  p: LetteringPalette,
  scratch: ReturnType<typeof penWorkspace>,
): Engraving | undefined {
  const { data, width: w } = source,
    {
      frame: f,
      inks: [ink],
    } = p;
  if (ink.hue !== -2) return;
  const { marked: mask, local: support } = scratch;
  for (let y = f.y + 1; y < f.y + f.h - 1; y++)
    for (let x = f.x + 1; x < f.x + f.w - 1; x++) {
      const i = y * w + x;
      mask[i] = difference(toneAt(data, i), ink.color) < 105 ? 1 : 0;
    }
  for (const ray of p.samples) {
    const i = ray.y * w + ray.x;
    const d = (Math.floor(ray.width / 2) + 2) * ray.step;
    support[i + d] = 1;
    support[i - d] = 1;
  }
  let hatched = 0,
    hollow = 0,
    coverage = 0;
  visitLetteringCounters(
    mask,
    w,
    (q, n) => {
      if (n < ink.width * ink.width * 0.7 || n < 210) return;
      let unpainted = 0,
        edges = 0,
        teeth = 0,
        mass = 0;
      for (let j = 0; j < n; j++) {
        const i = q[j];
        mass += support[i];
        if (difference(toneAt(data, i), ink.surround) < 49) unpainted++;
        if (difference(toneAt(data, i + 1), ink.color) < 105) teeth++;
        if (difference(toneAt(data, i + w), ink.color) < 105) edges++;
      }
      if (mass < 42) return;
      if (teeth > edges * 3.4 && unpainted > n * 0.78) hatched += mass;
      if (unpainted < n * 0.79 && unpainted > n * 0.25) {
        hollow++;
        coverage += mass;
      }
    },
    scratch.queue,
  );
  if (hatched > p.samples.length * 0.17)
    return { kind: "hatch", period: ink.width };
  if (hollow >= 2 && coverage > p.samples.length * 0.18)
    return { kind: "hollow", period: ink.width };
}

function hollow(mask: Uint8Array, w: number, scratch?: Uint16Array) {
  const distance = letteringDistances(mask, w, scratch, true),
    hist = new Uint32Array(1024);
  for (const d of distance) if (d > 0) hist[Math.min(d, 1023)]++;
  const edge = Math.max(39, percentile(hist, 0.79));
  for (let i = 0; i < mask.length; i++) {
    const a = fraction(0.5 + (edge - distance[i]) / 12);
    mask[i] = Math.round(mask[i] * a);
  }
}

function hatch(mask: Uint8Array, w: number, period: number) {
  const ridge = Math.max(2, period * 0.39);
  for (let x = 1; x < w - 1; x++) {
    const t = x / Math.max(4, period * 0.97);
    const offset = Math.abs(t - Math.round(t)) * 2;
    const wave =
      0.17 + offset * (0.58 + 0.16 * Math.sin(19.13 * Math.round(t)));
    let i = x;
    while (i < mask.length) {
      if (mask[i] < 160) {
        i += w;
        continue;
      }
      const start = i;
      while (mask[i] >= 160) i += w;
      const length = (i - start) / w;
      if (length < ridge * 3) continue;
      for (let d = 0; d < length; d++) {
        const alpha = fraction(
          0.5 + Math.max(ridge - d, d - ridge - (length - ridge * 2) * wave),
        );
        const k = start + d * w;
        mask[k] = Math.round(mask[k] * alpha);
      }
    }
  }
}
export function engraveInk(
  mask: Uint8Array,
  w: number,
  finish?: Engraving,
  work?: InkWorkspace,
) {
  if (!finish) return;
  const ratio = finish.contour ? contourLength(mask, w) / finish.contour : 1;
  if (finish.dry && work && ratio > 0.75) {
    const locate = drawDryInk(mask, w, finish.dry, work, ratio > 1.32);
    if (locate) return locate;
  }
  if (ratio > 1.32) return;
  if (finish.kind === "hollow")
    hollow(
      mask,
      w,
      work?.distances.length === mask.length ? work.distances : undefined,
    );
  else hatch(mask, w, finish.period);
}
