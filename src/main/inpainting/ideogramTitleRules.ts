import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import { nativeInkSampler } from "./ideogramSoundTip";
import { screenLuma } from "./ideogramScreen";

type Page = {
  source: Buffer;
  result: Buffer;
  context: {
    pageMask: Uint8Array;
    inpaintWindowMasks: readonly Mask[];
    inpaintCompositeMasks: readonly Mask[];
    inpaintWindows: readonly PixelRect[];
    inpaintSpeechBubbleWindows: readonly boolean[];
    usesKoharuTypographyComposite: boolean;
    measuredPaper?: readonly unknown[];
    supplementalPaper?: readonly unknown[];
  };
  width: number;
};
type Stripe = { start: number; end: number; row: number; color: number[] };
type Frame = Page & {
  selected: (i: number) => boolean;
  owned: (i: number) => boolean;
  stride: number;
  step: number;
  length: number;
  breadth: number;
  first: number;
};

function profile(src: Buffer, p: number, stride: number) {
  if (src[p + 3] !== 255) return false;
  const luma = screenLuma(src, p);
  if (luma < 70 || luma > 185) return false;
  const rgb = [src[p], src[p + 1], src[p + 2]];
  if (Math.max(...rgb) - Math.min(...rgb) < 12) return false;
  for (const sign of [-1, 1]) {
    const near = p + sign * stride,
      far = near + sign * stride;
    if (src[near + 3] !== 255 || src[far + 3] !== 255) return false;
    const shoulder = screenLuma(src, near),
      bank = screenLuma(src, far);
    if (
      bank < 206 ||
      bank - luma < 52 ||
      shoulder - luma < 12 ||
      shoulder > bank - 4
    )
      return false;
  }
  return true;
}
function stripes(f: Frame) {
  const { first, stride, step, length, breadth, source } = f;
  const min = Math.max(96, Math.ceil(0.42 * length));
  const runs: Stripe[] = [];
  for (let row = 3; row < breadth - 3; row++) {
    if (row > 0.25 * breadth && row < 0.75 * breadth) continue;
    const origin = first + row * stride;
    let start = 0;
    for (let j = 0; j <= length; j++) {
      if (j < length && profile(source, origin + j * step, stride)) continue;
      const rule = j - start >= min && measure(f, start, j, row);
      if (rule) runs.push(rule);
      start = j + 1;
    }
    if (runs.length > 2) break;
  }
  return runs;
}
function measure(f: Frame, start: number, end: number, row: number) {
  const { source, first, stride, step } = f;
  const color = [0, 0, 0];
  for (let j = start; j < end; j++) {
    const p = first + row * stride + j * step;
    for (let k = 0; k < 3; k++) color[k] += source[p + k] / (end - start);
    for (let d = -3; d <= 3; d++) {
      const i = (p + d * stride) / 4;
      if (f.selected(i)) return;
    }
  }
  for (let j = start; j < end; j++) {
    const p = first + row * stride + j * step;
    if (color.some((v, k) => Math.abs(source[p + k] - v) > 32)) return;
  }
  return { start, end, row, color };
}

function pair(f: Frame, lines: Stripe[]) {
  if (lines.length !== 2) return false;
  const [a, b] = lines;
  return (
    b.row - a.row >= 0.5 * f.breadth &&
    Math.abs(a.start + a.end - b.start - b.end) < 0.1 * f.length &&
    Math.min(a.end - a.start, b.end - b.start) >
      0.7 * Math.max(a.end - a.start, b.end - b.start) &&
    a.color.every((v, k) => Math.abs(b.color[k] - v) < 22)
  );
}
function damaged(f: Frame, s: Stripe) {
  const { first, stride, step, result, source, context } = f;
  const origin = first + s.row * stride;
  let changed = 0;
  const missing: number[] = [];
  for (let j = s.start; j < s.end; j++) {
    const p = origin + j * step;
    if (result.readUInt32LE(p) === source.readUInt32LE(p)) continue;
    const level = screenLuma(result, p);
    if (!context.pageMask[p / 4] || result[p + 3] !== 255 || level < 206)
      return;
    changed++;
    if (level - screenLuma(source, p) >= 40) missing.push(j);
  }
  if (changed > 0.22 * (s.end - s.start) || missing.length < 3) return;
  return supportedLoss(f, s, origin, missing);
}
function supportedLoss(f: Frame, s: Stripe, origin: number, missing: number[]) {
  const { step, result, source } = f;
  // Only short interior losses supported by both original shoulders.
  const inner = missing.filter((i) => i - s.start >= 20 && s.end - i > 20);
  if (inner.length < 3) return;
  const from = inner[0] - 3,
    to = inner[inner.length - 1] + 3;
  // A second separated break may be a different erasure touching the margin.
  if (to - from > 58 || inner[inner.length - 1] - inner[0] + 1 !== inner.length)
    return;
  for (let j = from - 12; j <= to + 12; j++) {
    const p = origin + j * step;
    if (
      (j < from || j > to) &&
      result.readUInt32LE(p) !== source.readUInt32LE(p)
    )
      return;
  }
  return { from, to, origin };
}

function preserve(f: Frame, s: Stripe) {
  const loss = damaged(f, s);
  if (!loss) return;
  const { source, result, context, stride, step } = f;
  for (let j = loss.from; j <= loss.to; j++) {
    for (let d = -2; d <= 2; d++) {
      const p = loss.origin + j * step + d * stride;
      if (!context.pageMask[p / 4] || result[p + 3] !== 255) continue;
      if (!f.owned(p / 4)) continue;
      if (screenLuma(result, p) < 192) continue;
      result.writeUInt32LE(source.readUInt32LE(p), p);
      context.pageMask[p / 4] = 0;
    }
  }
}

function panel(f: Page, r: PixelRect) {
  const vertical = r.w < r.h,
    length = Math.max(r.w, r.h),
    breadth = Math.min(r.w, r.h);
  if (length < 2.25 * breadth || breadth < 36 || breadth * length > 460000)
    return;
  const at = (masks: readonly Mask[]) => {
    const readers = masks.map(nativeInkSampler);
    return (i: number) =>
      readers.some((read) => read(i % f.width, Math.floor(i / f.width)));
  };
  const frame = {
    ...f,
    selected: at(f.context.inpaintWindowMasks),
    owned: at(f.context.inpaintCompositeMasks),
    stride: 4 * (vertical ? 1 : f.width),
    step: 4 * (vertical ? f.width : 1),
    first: 4 * (r.y * f.width + r.x),
    length,
    breadth,
  };
  const lines = stripes(frame);
  if (pair(frame, lines) && surroundsType(frame, lines))
    for (const s of lines) preserve(frame, s);
}

function surroundsType(frame: Frame, [a, b]: Stripe[]) {
  const { first, stride, step } = frame;
  const from = Math.max(a.start, b.start),
    to = Math.min(a.end, b.end);
  let total = 0,
    runs = 0;
  for (let y = a.row + 5; y < b.row - 4; y += 3) {
    let row = 0;
    for (let x = from; x < to; x += 3) {
      const i = (first + y * stride + x * step) / 4;
      if (frame.selected(i)) row++;
    }
    total += row;
    if (row > 0.03 * (to - from)) runs++;
  }
  return (
    total > 0.009 * (to - from) * (b.row - a.row) &&
    runs > 0.12 * (b.row - a.row)
  );
}

/** Preserve a matching pair of original title rules. A line must run unbroken
 * across the selected margin, clear of the measured text in every window. */
export function preserveIdeogramRules(f: Page, r: PixelRect) {
  const { context } = f;
  if (
    !context.usesKoharuTypographyComposite ||
    context.inpaintWindows.length > 6 ||
    context.measuredPaper?.length ||
    context.supplementalPaper?.length ||
    context.inpaintSpeechBubbleWindows.some(Boolean)
  )
    return;
  panel(f, r);
}
