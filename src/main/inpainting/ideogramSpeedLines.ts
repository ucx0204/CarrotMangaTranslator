import type { MeasuredPaperPatch } from "./inpaintingEngine";
import { trySoundSpeedLines } from "../runtimeSupport/nativeSoundPaper";
import type { BackgroundSound } from "../application/backgroundSoundEvidence";
import type { PixelRect } from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import type { PaperSelection } from "./qwenAutomaticDialogue";

import { neutralCrop } from "./neutralBitmap";

type Scan = Pick<BackgroundSound, "ink" | "open"> & {
  gray: Uint8Array;
  span: Uint8Array;
  stride: number;
};

// A short gap between two brush strokes isn't a reliable endpoint of the
// underlying vertical pen line. Look past it, up to four pixels on each side.
function spans({ ink, open }: BackgroundSound, stride: number) {
  const span = ink.slice();
  for (let i = 0; i < ink.length; i++) {
    if (ink[i] || !open[i]) continue;
    for (let k = 1; k <= 4; k++)
      if (ink[i + k * stride] || ink[i - k * stride]) {
        span[i] = 1;
        break;
      }
  }
  return span;
}

// Estimate each column separately to preserve narrow and sub-pixel lines.
// Reject a high-variance sample crossing the edge of an illustration.
function bank({ span, open, gray }: Scan, start: number, step: number) {
  const values: number[] = [];
  for (let i = start; open[i] && !span[i] && values.length < 9; i += step)
    values.push(gray[i]);
  const n = values.length;
  if (n < 3) return;
  values.sort((a, b) => a - b);
  const v = values[n >> 1];
  if (v > 244) return 255;
  const spread = values[Math.floor(n * 0.8)] - values[Math.floor(n * 0.2)];
  if (spread <= Math.max(25, (255 - v) * 0.6)) return v;
}

function paintGap(scan: Scan, start: number, tone: Uint8Array) {
  const { stride, ink, span, gray } = scan;
  let end = start;
  while (span[end]) end += stride;
  const above = bank(scan, start - stride, -stride),
    below = bank(scan, end, stride);
  const a = above ?? below ?? 255,
    b = below ?? a;
  for (let i = start; i < end; i += stride) {
    if (!ink[i] && gray[i] < 222) continue;
    const t = (i - start + stride) / (end - start + stride);
    tone[i] = Math.round(a + (b - a) * t * t * (3 - 2 * t));
  }
}

// A faint line continuing above or below the mark is part of the artwork.
// Only remove isolated light ringing in the exposed paper next to the type.
function clearFringe(scan: Scan, tone: Uint8Array, height: number) {
  const { ink, open, span, gray, stride } = scan;
  const distance = distanceToMask(ink, stride, height);
  for (let i = 0; i < tone.length; i++) {
    if (
      span[i] ||
      !open[i] ||
      gray[i] < 227 ||
      gray[i] === 255 ||
      distance[i] > 5.25
    )
      continue;
    let isolated = true;
    for (let k = -4; k <= 4; k++) {
      const j = i + k * stride;
      if (open[j] && !ink[j] && gray[j] < 216) isolated = false;
    }
    if (isolated) tone[i] = 255;
  }
}

export function continueSpeedLines(
  o: PaperSelection,
  bounds: PixelRect,
  field: BackgroundSound,
): MeasuredPaperPatch | undefined {
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const measured = trySoundSpeedLines(gray, bounds, field);
  if (measured) return measured;
  const { w: stride, h } = bounds;
  const { ink, open } = field;
  const span = spans(field, stride);
  const scan = { ink, open, gray, stride, span };
  const tone = gray.slice();
  for (let i = 0; i < span.length; i++)
    if (span[i] && !span[i - stride]) paintGap(scan, i, tone);
  clearFringe(scan, tone, h);
  const data = new Uint8Array(gray.length);
  const pixels = new Uint8Array(3 * gray.length);
  for (let i = 0; i < data.length; i++) {
    if (!open[i] || gray[i] === tone[i]) continue;
    data[i] = 1;
    pixels.fill(tone[i], 3 * i, 3 * i + 3);
  }
  return { bounds, data, pixels };
}
