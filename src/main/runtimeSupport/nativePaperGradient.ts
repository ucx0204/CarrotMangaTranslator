import type { PixelRect } from "../../shared/region";
import { paperRepair } from "./nativePaper";

// Label 2 records repeated dots, never selected ink. Split them back out
// for the existing component review only when such marks were detected.
function separateMarks(ink: Uint8Array) {
  const marks = new Uint8Array(ink.length);
  for (let i = ink.indexOf(2); i >= 0; i = ink.indexOf(2, i + 1)) {
    ink[i] = 0;
    marks[i] = 1;
  }
  return marks;
}

/** Probe one pair of BGR banks per line before allocating pixel planes.
 * The supplied word is relative to the measured rectangle. */
function measuredBanks(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
) {
  const n = bounds.w * bounds.h;
  if (n < 1024 || n > 260_000) return;
  const probe = paperRepair("gradientBanks", bounds, word);
  if (!probe) return;
  const banks = new Uint8Array(7 * (bounds.w + bounds.h));
  const measured = probe.apply(stride, bitmap, probe.layout, banks);
  if (measured === 0) return null;
  if (measured !== 1) return;
  return { layout: probe.layout, banks, n };
}
export function tryGradientReading(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
  review: boolean,
) {
  const model = measuredBanks(bitmap, stride, bounds, word);
  if (!model) return model;
  const { n, banks, layout } = model;
  // Only the original reading is reviewed. A narrower retry can finish
  // the dotted-rule and opacity checks without returning review planes.
  const complete = !review && paperRepair("gradientPatch");
  const pixels = new Uint8Array(n * 3);
  const data = new Uint8Array(n);
  if (complete) {
    const status = complete.apply(stride, bitmap, layout, banks, pixels, data);
    if (status === 0) return null;
    if (status === 1) return { patch: { bounds, pixels, data } };
    return;
  }
  const read = paperRepair("gradientReading");
  if (!read) return;
  const residual = new Uint8Array(n);
  const ink = new Uint8Array(n);
  const stats = new Float64Array(2);
  const status = read.apply(
    stride,
    bitmap,
    layout,
    banks,
    pixels,
    residual,
    ink,
    data,
    stats,
  );
  if (status === 0) return null;
  if (status === 1 || status === 2)
    return {
      fit: { pixels, residual, score: stats[0], saturated: !!stats[1] },
      strokes: {
        ink,
        data,
        marks: status === 2 ? separateMarks(ink) : undefined,
      },
    };
}
