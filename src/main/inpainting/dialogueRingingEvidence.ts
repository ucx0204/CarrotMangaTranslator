import {
  tryPrintDistances,
  tryPrintAttenuation,
} from "../runtimeSupport/nativePrintNoise";
import { tryGradientInk } from "../runtimeSupport/nativePaper";
import { maskComponents } from "./rasterMasks";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { TranslationBlock } from "../../shared/textTypes";
import type {
  InkSample,
  PaperSelection,
  Reading,
} from "./qwenAutomaticDialogue";
import { paleDialogueOutline } from "./paleDialogueOutline";
import { registerDialoguePaperInk } from "./qwenDialoguePaperRetry";
import { repeatedPaperMarks, reviewPaperRinging } from "./flatDialoguePaper";
import { freshBalloon } from "./sharedBalloonPaper";
import { within, inset } from "./ideogramPaperMargin";
import { readWindowMaskPixel } from "./koharuTypographyMask";
type Rect = Reading["word"];
type Marks = ReturnType<typeof repeatedPaperMarks>;
export type ReviewInk = (sample: InkSample, marks?: Marks) => void;

// Reuse the discarded fit residual for Chebyshev distance through blank paper.
// Saturation at eight keeps the unread frame outside the tested radius.
export function distances({ data, residual: d, bounds: { w } }: InkSample) {
  if (tryPrintDistances(data, w, d)) return;
  for (let i = 0; i < d.length; i++) d[i] = data[i] ? 0 : 8;
  for (let i = w + 1; i < d.length - w - 1; i++)
    if (d[i])
      d[i] = Math.min(
        d[i],
        1 + Math.min(d[i - 1], d[i - w], d[i - w - 1], d[i - w + 1]),
      );
  for (let i = d.length - w - 2; i > w; i--)
    if (d[i])
      d[i] = Math.min(
        d[i],
        1 + Math.min(d[i + 1], d[i + w], d[i + w + 1], d[i + w - 1]),
      );
}

function band(r: Rect, x: number, y: number, distance: number) {
  const part = Math.floor(4 * (r.h > r.w ? y / r.h : x / r.w));
  return 4 * part + (distance > 2 ? 2 : 0);
}
// The rate of pale ringing must fall with distance in separate parts of
// the paragraph. A disconnected or shaded bank vetoes the whole repair.
export function attenuated(raw: Reading, whiteOnly?: boolean) {
  const { width, bitmap, word, sample } = raw;
  const native = tryPrintAttenuation(
    bitmap,
    width,
    word,
    sample.bounds,
    sample.residual,
    whiteOnly,
  );
  if (native !== undefined) return native ?? undefined;
  return attenuation(raw, whiteOnly);
}
function attenuation(
  { bitmap, width, word: r, sample: { bounds: b, residual: d } }: Reading,
  whiteOnly?: boolean,
) {
  let bank = 0,
    noise = 0,
    large = 0,
    small = 0;
  const counts = new Uint32Array(16);
  for (let y = 0; y < r.h; y++) {
    let i = (r.y + y - b.y) * b.w + r.x - b.x,
      p = 4 * ((r.y + y) * width + r.x);
    for (let x = 0; x < r.w; x++, i++, p += 4) {
      if (!d[i]) continue;
      const g = Math.min(bitmap[p], bitmap[p + 1], bitmap[p + 2]);
      if (d[i] >= 7 && Math.min(x, y, r.w - x - 1, r.h - y - 1) >= 11) {
        noise += Number(g !== 255);
        bank++;
      }
      if (whiteOnly && noise) return;
      if (d[i] > 4) continue;
      if (g < 206) return;
      const off = band(r, x, y, d[i]);
      counts[off]++;
      counts[off + 1] += Number(g < 247);
      large += Number(g < 239);
      small += Number(g < 247);
    }
  }
  if (bank > Math.max(300, 0.025 * r.w * r.h) && falls(counts, small, large))
    return noise;
}

function falls(c: Uint32Array, small: number, large: number) {
  if (large * 4 > small) return false;
  let pass = 0;
  for (let i = 0; i < 16; i += 4) {
    const near = c[i + 1] / c[i],
      far = c[i + 3] / c[i + 2];
    if (c[i + 1] >= 8 && near > 0.015 && near >= 1.4 * far) pass++;
  }
  return pass >= 3;
}

// Aligned components in a real screen repeat at equal intervals.
// Even a short sequence is enough to keep the previous conservative path.
function regular(marks: NonNullable<Marks>, stride: number) {
  const points = new Set<number>();
  const pitch = 2 * stride;
  for (const { rect: r } of marks) points.add(r.y * pitch + r.x);
  for (const a of points)
    for (const b of points) if (a < b && points.has(2 * b - a)) return true;
  return false;
}
function sparse(raw: Reading, marks: NonNullable<Marks>) {
  const {
    bitmap,
    width,
    sample: { bounds: b },
    word: r,
  } = raw;
  const area = r.w * r.h;
  if (
    Math.min(r.w, r.h) < 48 ||
    area < 12000 ||
    marks.size > Math.min(48, area / 1800)
  )
    return false;
  let pairs = 0;
  for (const m of marks) {
    if (m.area > 2) return false;
    pairs += Number(m.area === 2);
    const x = b.x + m.rect.x,
      y = b.y + m.rect.y;
    for (let j = 0; j < m.data.length; j++) {
      const p =
        4 * ((y + Math.floor(j / m.rect.w)) * width + x + (j % m.rect.w));
      if (bitmap[p + 1] < 216 || bitmap[p + 3] !== 255) return false;
    }
  }
  return pairs * 4 <= marks.size && !regular(marks, b.w);
}
function selected(o: PaperSelection, b: TranslationBlock) {
  return (
    !!o.conditionOnTypography &&
    !!o.workflowDialogueRunId &&
    o.selectedDialogue?.has(b.id) &&
    !o.sourceEraseConstraintsByBlock?.[b.id]?.outlinedReading &&
    !o.typographySegmentation?.contextualText?.has(b.id) &&
    o.page.width === o.width &&
    o.page.height === o.height
  );
}
// On compressed paper an occasional isolated pixel can fall in both a
// repeated row and column. Keep those marks, but do not let them disable
// verified ringing removal throughout otherwise blank dialogue.
export function cleanPrintDust(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  sample: InkSample,
  marks: Marks,
) {
  if (!selected(o, b) || inset(sample.bounds, word) < 14) return;
  const { bitmap, width } = o,
    raw = { bitmap, width, word, sample };
  if (!marks) return paleDialogueOutline(o, b, raw, distances);
  if (!sparse(raw, marks)) return;
  const bubble = freshBalloon(o, b, word);
  if (!bubble) return;
  distances(sample);
  if (attenuated(raw, true) !== 0) return;
  const support = registerDialoguePaperInk(o, b, raw);
  if (!support) return;
  const field = { ...raw, ...support };
  const owners = new Map<number, boolean>();
  function owns(x: number, y: number) {
    const at = y * width + x;
    const cached = owners.get(at);
    if (cached !== undefined) return cached;
    const owned = field.owns(x, y);
    owners.set(at, owned);
    return owned;
  }
  reviewPaperRinging(
    { ...sample, original: bitmap, stride: width },
    word,
    (i, x, y) => {
      const p = 3 * i;
      return (
        sample.pixels[p] === 255 &&
        sample.pixels[p + 1] === 255 &&
        sample.pixels[p + 2] === 255 &&
        !!readWindowMaskPixel(bubble, x, y) &&
        within(field, x, y) &&
        owns(x & ~7, y & ~7) &&
        support.near(x, y)
      );
    },
  );
}

// Keep the review hook's original, ordered components. On ordinary pages
// the native pass can skip the component masks entirely.
export function insideReading(r: Rect, x: number, y: number) {
  return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
}

export const paperBrushes = {
  parts: maskComponents,
  dilate: dilateBinaryMaskDisk,
};

export function gradientStrokes(
  bounds: Rect,
  word: Rect,
  residual: Uint8Array,
  prepared?: NonNullable<ReturnType<typeof tryGradientInk>>,
) {
  const native = prepared ?? tryGradientInk(residual, bounds, word);
  if (native === null) return;
  if (native) {
    const { ink, data, marks } = native;
    const protectedMarks = marks
      ? new Set(paperBrushes.parts(marks, bounds.w, bounds.h, 1))
      : undefined;
    return { ink, data, protectedMarks };
  }
  return detectStrokes(bounds, word, residual);
}

function detectStrokes(bounds: Rect, word: Rect, residual: Uint8Array) {
  const { w, h } = bounds;
  const ink = new Uint8Array(w * h);
  let captured = 0,
    rejected = 0;
  const parts = paperBrushes.parts(
    residual.map((v) => Number(v > 14)),
    w,
    h,
    1,
  );
  const protectedMarks = repeatedPaperMarks(parts);
  for (const part of parts) {
    if (protectedMarks?.has(part)) continue;
    const r = part.rect;
    let inWord = 0,
      dark = 0,
      selectedDark = 0;
    part.data.forEach((on, i) => {
      if (!on) return;
      const x = r.x + (i % r.w),
        y = r.y + Math.floor(i / r.w);
      const bold = Number(residual[y * w + x] > 50);
      dark += bold;
      if (insideReading(word, x, y)) {
        inWord++;
        selectedDark += bold;
      }
    });
    if (!inWord || dark < 2) continue;
    if (
      Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) <= 1 ||
      inWord < 0.72 * part.area
    ) {
      rejected += selectedDark;
      continue;
    }
    captured += dark;
    part.data.forEach((on, i) => {
      if (on) ink[(r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w)] = 1;
    });
  }
  if (captured < 12 || rejected > Math.max(8, 0.045 * captured)) return;
  const data = paperBrushes.dilate(ink, w, h, 3);
  return { ink, data, protectedMarks };
}
