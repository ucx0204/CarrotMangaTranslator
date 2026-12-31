import { tryOpaqueMask } from "../runtimeSupport/nativePrintNoise";
import { tryGradientReading } from "../runtimeSupport/nativePaperGradient";
import {
  tryClipPaper,
  tryPastePaper,
  tryPaperFit,
} from "../runtimeSupport/nativePaper";
import { readWindowMaskPixel } from "./koharuTypographyMask";
import { guardDialogueArt } from "./dialoguePaperArt";
import { dottedColumn } from "./dottedDialoguePaper";
import {
  type ReviewInk,
  cleanPrintDust,
  gradientStrokes,
  insideReading,
} from "./dialogueRingingEvidence";
import { clippedBalloonPrint } from "./clippedBalloonPrint";
import { preserveBalloonAccents } from "./balloonAccents";
import { measureShadedDialogue } from "./shadedDialoguePaper";
import { dialogueStock, dialogueStockMask } from "./dialogueStock";
import type { PixelRect, bboxToPixelRect } from "./maskGeometry";
import { ideogramRinging } from "./ideogramPaperRinging";
import type {
  InpaintingWindowMask,
  MeasuredPaperPatch,
} from "./inpaintingEngine";
import { measureRepeatingDialoguePaper } from "./repeatingDialoguePaper";
import { retryDialoguePaper } from "./qwenDialoguePaperRetry";
import { type PaperSelection, type InkSample } from "./qwenAutomaticDialogue";
import { includePaperRinging, preservePaperMarks } from "./flatDialoguePaper";

type PaperField = Parameters<typeof preservePaperMarks>[1] & {
  word: PixelRect;
};

/** Sample both banks of each scan line. A cross-check on multiple samples in
 * each bank rejects texture. Interpolation preserves pale coloured gradients. */
function paperBanks(field: PaperField, vertical: boolean) {
  const { bounds, original } = field;
  const axis = paperAxis(field, vertical);
  const { length, rows, lo, hi, start, step, rowStep } = axis;
  if (lo < 8 || length - hi < 8) return;
  const banks = new Uint8Array(rows * 6);
  const known: number[] = [];
  for (let row = 0; row < rows; row++) {
    const at = start + row * rowStep;
    const left = sampleBank(original, at, step, 0, lo - 3);
    const right = sampleBank(original, at, step, hi + 3, length);
    if (!left || !right || left.some((v, c) => Math.abs(v - right[c]) > 36))
      continue;
    banks.set(left, row * 6);
    banks.set(right, row * 6 + 3);
    known.push(row);
  }
  if (known.length < rows * 0.65) return;
  return {
    pixels: interpolatePaperRows(bounds, axis, banks, known),
    stability: known.length / rows,
  };
}

function paperAxis(field: PaperField, vertical: boolean) {
  const { bounds, word, stride } = field;
  return {
    length: vertical ? bounds.h : bounds.w,
    rows: vertical ? bounds.w : bounds.h,
    lo: vertical ? word.y : word.x,
    hi: vertical ? word.y + word.h : word.x + word.w,
    start: (bounds.y * stride + bounds.x) * 4,
    step: vertical ? stride * 4 : 4,
    rowStep: vertical ? 4 : stride * 4,
    along: vertical ? bounds.w : 1,
    across: vertical ? 1 : bounds.w,
  };
}

function interpolatePaperRows(
  bounds: PixelRect,
  axis: ReturnType<typeof paperAxis>,
  banks: Uint8Array,
  known: number[],
) {
  const { rows, length, lo, hi, along, across } = axis;
  const pixels = new Uint8Array(bounds.w * bounds.h * 3);
  let next = 0;
  for (let row = 0; row < rows; row++) {
    while (next + 1 < known.length && known[next] < row) next++;
    const a = known[Math.max(0, next - 1)],
      b = known[next];
    const blend = Math.max(0, Math.min(1, (row - a) / Math.max(1, b - a)));
    const left = [],
      right = [];
    for (let c = 0; c < 3; c++) {
      left.push(banks[a * 6 + c] * (1 - blend) + banks[b * 6 + c] * blend);
      right.push(
        banks[a * 6 + 3 + c] * (1 - blend) + banks[b * 6 + 3 + c] * blend,
      );
    }
    for (let x = 0; x < length; x++) {
      const at = 3 * (x * along + row * across);
      const f = Math.max(
        0,
        Math.min(1, (2 * x - lo + 4) / (length + hi - lo + 6)),
      );
      for (let c = 0; c < 3; c++)
        pixels[at + c] = Math.round(left[c] + f * (right[c] - left[c]));
    }
  }
  return pixels;
}

function sampleBank(
  image: Buffer,
  start: number,
  step: number,
  lo: number,
  hi: number,
) {
  const channels: number[][] = [[], [], []];
  for (let i = lo; i < hi; i++) {
    const at = start + i * step;
    if (image[at + 3] !== 255) return;
    for (let c = 0; c < 3; c++) channels[c].push(image[at + c]);
  }
  const median = channels.map((values) => {
    values.sort((a, b) => a - b);
    return values[values.length >> 1];
  });
  let noisy = 0;
  for (let i = lo; i < hi; i++)
    if (median.some((v, c) => Math.abs(v - image[start + i * step + c]) > 7))
      noisy++;
  if (noisy <= 0.21 * (hi - lo)) return median;
}

function measureFit(
  field: PaperField,
  banks: NonNullable<ReturnType<typeof paperBanks>>,
) {
  const { bounds, word, stride, original } = field;
  const residual = new Uint8Array(bounds.w * bounds.h);
  let matched = 0,
    contrast = 0,
    coloured = 0,
    light = 0,
    darkPaper = 0,
    paleInk = 0;
  for (let y = 0; y < bounds.h; y++)
    for (let x = 0; x < bounds.w; x++) {
      const i = y * bounds.w + x,
        at = ((y + bounds.y) * stride + bounds.x + x) * 4;
      const p = 3 * i,
        B = banks.pixels[p],
        G = banks.pixels[p + 1],
        R = banks.pixels[p + 2];
      residual[i] = Math.max(
        Math.abs(B - original[at]),
        Math.abs(G - original[at + 1]),
        Math.abs(R - original[at + 2]),
      );
      if (!insideReading(word, x, y)) continue;
      matched += Number(residual[i] <= 9);
      contrast += Number(residual[i] > 53);
      coloured += Number(Math.max(B, G, R) - Math.min(B, G, R) > 105);
      light += Number(Math.max(B, G, R) >= 190);
      darkPaper += Number(Math.max(B, G, R) < 108);
      paleInk += Number(
        Math.min(original[at], original[at + 1], original[at + 2]) > 209,
      );
    }
  const area = word.w * word.h;
  const saturated = coloured > 0.98 * area;
  if (
    (!saturated &&
      light < 0.9 * area &&
      !(darkPaper > 0.96 * area && paleInk > 0.035 * area)) ||
    contrast < 0.014 * area ||
    matched < (saturated ? 0.025 : 0.3) * area
  )
    return;
  return {
    pixels: banks.pixels,
    residual,
    score: matched / area + 0.1 * banks.stability,
    saturated,
  };
}

function bestPaperFit(field: PaperField) {
  const { bounds, original, stride, word } = field;
  const native = tryPaperFit(original, stride, bounds, word);
  if (native !== undefined) return native;
  const fits = [false, true].flatMap((vertical) => {
    const banks = paperBanks(field, vertical);
    const fit = banks && measureFit(field, banks);
    return fit ? [fit] : [];
  });
  return fits.sort((a, b) => b.score - a.score)[0];
}

function measureInk(
  field: PaperField,
  fit: Pick<InkSample, "pixels" | "residual">,
  selection: PixelRect | undefined,
  complete: ReviewInk | undefined,
  prepared?: Parameters<typeof gradientStrokes>[3],
) {
  const { bounds, word } = field;
  const strokes = gradientStrokes(bounds, word, fit.residual, prepared);
  if (!strokes) return;
  const { data, ink, protectedMarks } = strokes;
  complete?.({ bounds, ink, data, ...fit }, protectedMarks);
  if (protectedMarks) preservePaperMarks(protectedMarks, field, data);
  else if (selection)
    includePaperRinging({ ...field, data, pixels: fit.pixels, ink }, selection);
  return { bounds, pixels: fit.pixels, data };
}

/** The OCR rectangle is a reading hint. Only disconnected printed components
 * within it are replaced. Original outlines extending out of the word veto
 * the repair, including rules which pass between otherwise valid letters. */
export function measureQwenPaperGradient(
  original: Buffer,
  stride: number,
  bounds: PixelRect,
  selection: PixelRect,
  cleanRinging = false,
  complete?: ReviewInk,
) {
  if (bounds.w * bounds.h > 260_000 || Math.min(selection.w, selection.h) < 8)
    return;
  const word = {
    ...selection,
    x: selection.x - bounds.x,
    y: selection.y - bounds.y,
  };
  const field = { original, stride, bounds, word };
  const review = cleanRinging
    ? tryGradientReading(original, stride, bounds, word, !!complete)
    : undefined;
  if (review === null) return;
  if (review && "patch" in review) return review.patch;
  const { fit, strokes } = review ?? {
    fit: bestPaperFit(field),
    strokes: undefined,
  };
  // Compression noise is never evidence to enlarge a detected balloon.
  const patch =
    fit &&
    measureInk(
      field,
      fit,
      cleanRinging ? selection : undefined,
      complete,
      strokes,
    );
  // A measured BGR colour would exceed the premultiplied limit here.
  if (!patch) return;
  return opaquePatch(original, stride, patch);
}
function opaquePatch(
  original: Buffer,
  stride: number,
  patch: InpaintingWindowMask & { pixels: Uint8Array },
) {
  const { bounds } = patch;
  const opaque = tryOpaqueMask(original, stride, patch);
  if (opaque !== undefined) return opaque ? patch : undefined;
  for (let i = 0; i < patch.data.length; i++)
    if (patch.data[i] && original[pageOffset(bounds, stride, i) + 3] !== 255)
      return;
  return patch;
}

function pageOffset({ x, y, w }: PixelRect, width: number, i: number) {
  return ((y + Math.floor(i / w)) * width + x + (i % w)) * 4;
}

function paperOffset(
  { bounds, pixels, repeat }: MeasuredPaperPatch,
  i: number,
) {
  if (!repeat) return pixels.length === 3 ? 0 : i * 3;
  const index =
    repeat === "rows"
      ? i
      : (i % bounds.w) * bounds.h + Math.floor(i / bounds.w);
  return (index * 3) % pixels.length;
}

export function pasteQwenPaperGradient(
  patch: MeasuredPaperPatch,
  bitmap: Buffer,
  stride: number,
) {
  if (tryPastePaper(patch, bitmap, stride)) return;
  const { bounds, data, pixels } = patch;
  for (let y = 0, i = 0; y < bounds.h; y++) {
    let at = ((bounds.y + y) * stride + bounds.x) * 4;
    for (let x = 0; x < bounds.w; x++, i++, at += 4) {
      if (!data[i]) continue;
      const offset = paperOffset(patch, i);
      for (let c = 0; c < 3; c++) bitmap[at + c] = pixels[offset + c];
    }
  }
}

type Block = PaperSelection["page"]["blocks"][number];

export function selectedPaperGradient(
  options: PaperSelection,
  block: Block,
  selection: PixelRect,
  bounds: PixelRect,
  project?: typeof bboxToPixelRect,
) {
  const stock = dialogueStock(options, block, selection, bounds, project);
  if (!stock) return;
  if (stock.final) {
    if (stock.patch)
      preserveBalloonAccents(options, block, selection, stock.patch);
    return stock.patch;
  }
  const { bitmap, width, height } = options;
  const finish = ideogramRinging(options, block, selection, bounds);
  let remeasure: ReturnType<NonNullable<typeof finish>>;
  const complete: ReviewInk = (sample, marks) => {
    remeasure ??= finish?.(sample);
    if (!remeasure && sample.bounds === bounds)
      cleanPrintDust(options, block, selection, sample, marks);
  };
  let fresh: MeasuredPaperPatch | undefined;
  const probe = (frame: PixelRect, word = selection) => {
    fresh = measureQwenPaperGradient(
      bitmap,
      width,
      frame,
      word,
      true,
      frame === bounds ? complete : undefined,
    );
    return fresh;
  };
  const repeat = () =>
    options.sharedInpaintGroupIdsByBlock?.[block.id]?.length
      ? undefined
      : measureRepeatingDialoguePaper(bitmap, width, height, selection);
  const retry = () =>
    options.conditionOnTypography
      ? (retryDialoguePaper(probe(bounds), options, block, selection, probe) ??
        measureShadedDialogue(options, block, selection, bounds, measureInk) ??
        clippedBalloonPrint(options, block, selection))
      : undefined;
  const boundary = options.sourceEraseConstraintsByBlock?.[block.id];
  const measured = stock.patch ?? repeat() ?? retry();
  if (!measured) return;
  const patch = dottedColumn(options, block, selection, measured);
  const data = dialogueStockMask(
    options,
    patch,
    boundary,
    patch === fresh && !remeasure,
    (mask) => clipPaperOwnership(patch, mask, boundary, options),
  );
  if (!data) return;
  const clipped: MeasuredPaperPatch = { ...patch, data };
  remeasure?.(clipped);
  preserveBalloonAccents(options, block, selection, clipped);
  return guardDialogueArt(options, block, selection, clipped);
}

function isBoldChange(
  patch: MeasuredPaperPatch,
  bitmap: Buffer,
  width: number,
  i: number,
) {
  const { bounds, pixels } = patch;
  // A repeat stores only confirmed ink, including low-contrast lettering.
  if (patch.repeat) return true;
  const offset = paperOffset(patch, i);
  const at = pageOffset(bounds, width, i);
  return [0, 1, 2].some(
    (c) => Math.abs(pixels[offset + c] - bitmap[at + c]) > 36,
  );
}

function clipPaperOwnership(
  patch: MeasuredPaperPatch,
  data: Uint8Array,
  boundary: InpaintingWindowMask | undefined,
  options: PaperSelection,
) {
  const fast = tryClipPaper(
    patch,
    data,
    boundary,
    options.bitmap,
    options.width,
  );
  if (fast !== undefined) return fast;
  if (boundary && !clipToBoundary(patch, data, boundary, options)) return false;
  // Do not finish a word when peer protection would leave a selected stroke intact.
  return !patch.data.some(
    (on, i) =>
      on && !data[i] && isBoldChange(patch, options.bitmap, options.width, i),
  );
}
function clipToBoundary(
  patch: MeasuredPaperPatch,
  data: Uint8Array,
  boundary: InpaintingWindowMask,
  options: PaperSelection,
) {
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = patch.bounds.x + (i % patch.bounds.w),
      y = patch.bounds.y + Math.floor(i / patch.bounds.w);
    if (readWindowMaskPixel(boundary, x, y)) continue;
    if (isBoldChange(patch, options.bitmap, options.width, i)) return false;
    data[i] = 0;
  }
  return true;
}
