import {
  trySoundPrint,
  tryLetterInk,
  tryCounterShape,
  tryGuideDots,
  restoreDots,
} from "../runtimeSupport/nativeSoundPaper";
import { tryStrokeHistogram } from "../runtimeSupport/nativeSound";
import {
  trackedSoundCells,
  type SpeechGuards,
} from "./ideogramLetteringTitleEvidence";
import { runBrush, soundPressure } from "./ideogramLetteringSoundPen";
import { interiorScreen } from "./ideogramLetteringScreenPaper";
import { byte } from "./ideogramLetteringColors";
import { PNG } from "pngjs";
import type { TranslationBlock } from "../../shared/textTypes";
import { alpha, border, percentile, type RGB } from "./ideogramLetteringPixels";
import { estimateLetteringStyle } from "./ideogramLetteringStyle";
import { letteringDistances } from "./ideogramLetteringEffects";
import { soundGuideCells } from "./ideogramLetteringSoundPlacement";
import {
  reviewedSoundLayout,
  type SoundComposition,
} from "./ideogramLetteringSoundLayout";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Style = ReturnType<typeof estimateLetteringStyle>["stats"];
type Size = { width: number; height: number };
type Guide = (raw: PNG, style: Style, follow: boolean) => PNG;

function collectWidths(mask: Uint8Array, w: number) {
  const d = letteringDistances(mask, w, undefined, true);
  const widths = new Uint32Array(768);
  for (let i = 0; i < d.length; i++)
    if (mask[i] === 255) widths[Math.min(767, d[i])]++;
  return widths;
}
export function printWidths(mask: Uint8Array, w: number) {
  const widths = tryStrokeHistogram(mask, w) ?? collectWidths(mask, w);
  return (quantile: number) => percentile(widths, quantile) / 6;
}

type PaperStrokes = { count: number; area: number };
function fineOutlines(strokes: PaperStrokes, dark: number, n: number) {
  return (
    dark < n * 0.16 &&
    strokes.count >= 3 &&
    strokes.area > Math.max(n * 0.012, dark * 0.15)
  );
}

function counterShape(
  data: PNG["data"],
  queue: Uint32Array,
  size: number,
  w: number,
  strokes: Uint8Array,
) {
  const native = tryCounterShape(data, queue, size, w, strokes);
  if (native) return native;
  let perimeter = 0,
    white = 0,
    x0 = w,
    x1 = 0,
    y0 = data.length,
    y1 = 0;
  for (let i = 0; i < size; i++) {
    const k = queue[i],
      x = k % w,
      y = (k - x) / w;
    if (data[4 * k + 1] > 235) white++;
    perimeter +=
      Number(strokes[k - 1] === 255) +
      Number(strokes[k + 1] === 255) +
      Number(strokes[k - w] === 255) +
      Number(strokes[k + w] === 255);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const compactness = (4 * Math.PI * size) / (perimeter * perimeter);
  return { white, compactness, box: (x1 - x0 + 1) * (y1 - y0 + 1) };
}
function enclosedPaper(
  { white, compactness, box }: ReturnType<typeof counterShape>,
  size: number,
  n: number,
  density: number,
  thin: PaperStrokes,
) {
  // A small outlined effect often has only a narrow strip of white after
  // resampling. Look for repeated long interiors across a light ink layer.
  if (compactness < 0.25 && white > size * 0.25) {
    thin.count++;
    thin.area += size;
  }
  if (size < n * 0.006) return 0;
  // A compact counter in a light face (a voicing mark, kana, etc.) is
  // negative space. Irregular ribbons inside a keyline have long borders
  // even when only the center stays pure white after downsampling.
  if (density < 0.2 && compactness > 0.29 && size < n * 0.1) return 0;
  const ribbon = size < box * 0.46 && compactness < 0.25;
  if (white < size * (ribbon ? 0.385 : 0.75)) return 0;
  return size < box * 0.5 ? size * 1.5 : size;
}

type InteriorSample = (
  strokes: Uint8Array,
  indices: Uint32Array,
  size: number,
) => void | false;
function originalInk(src: PNG, sample?: InteriorSample) {
  const { width: w, height: h, data } = src;
  const n = w * h;
  let color = 0;
  let dark = 0;
  const strokes = new Uint8Array(n);
  const measured = tryLetterInk(w, data, strokes);
  if (measured) [color, dark] = measured;
  else
    for (let i = 0; i < n; i++) {
      const k = i * 4;
      if (
        Math.max(data[k], data[k + 1], data[k + 2]) -
          Math.min(data[k], data[k + 1], data[k + 2]) >
        40
      )
        color++;
      if (data[k + 1] < 125) {
        dark++;
        strokes[i] = 255;
      }
    }
  if (color > n * 0.002 || dark < n * 0.008 || dark > n * 0.46) return;
  // A long white interior bounded by a black stroke, not the small counters
  // of ordinary kana. Reject screened and hatched interiors.
  const screen = interiorScreen(src);
  const thin = { count: 0, area: 0 };
  let paper = 0;
  visitLetteringCounters(strokes, w, (queue, size) => {
    screen.add(queue, size);
    if (sample?.(strokes, queue, size) === false) return;
    if (size < n * 0.0015) return;
    const shape = counterShape(data, queue, size, w, strokes);
    paper += enclosedPaper(shape, size, n, dark / n, thin);
  });
  // The traversal marks the background as 1. The original strokes still have alpha 255.
  const pattern = screen.measure();
  const hollow = !!pattern || paper > n * 0.033 || fineOutlines(thin, dark, n);
  const width = hollow ? Math.min(42.5, printWidths(strokes, w)(0.8)) : 0;
  return { hollow, density: dark / n, width, pattern };
}

function sourceExtent(src: PNG, stats: Style) {
  const { width: w, height: h } = src;
  const area = stats.area;
  // A fine upper stroke often disappears from the thick-stroke fit.
  // A fit confined to just one end of the approved rectangle is unreliable.
  if (area.h < h * 0.5 || area.w < w * 0.42) {
    stats.area = { x: w * 0.1, y: h * 0.1, w: w * 0.8, h: h * 0.8 };
    stats.bw = w * 0.8;
    stats.bh = h * 0.8;
  }
}

function strokeFace(hollow: boolean, density: number, text: string) {
  if (hollow) return "black-han-sans";
  if (text.length === 1 && density >= 0.055) return "dohyeon";
  if (density < 0.11 || /[~〜～…⋯]/u.test(text)) return "nanum-brush-script";
  return "jua";
}

export type SoundInk = {
  stats: Style;
  pattern?: (i: number, distance: number, pen: number) => number;
  hollow: boolean;
  tone: number;
  pen: number;
  rim: number;
  unit: number;
  specimen: TranslationBlock;
};

/** The SFX job saves a text fallback before rendering the image. The fallback
 * face and rim must not become a manual typesetting instruction for the model. */
export function reviewedSoundInk(
  block: TranslationBlock,
  src: PNG,
  target: Size,
  sample?: InteriorSample,
  read?: () => ReturnType<typeof originalInk> | null,
): SoundInk | undefined {
  const layout = reviewedSoundLayout(block, target);
  if (!layout) return;
  const reading = read?.();
  const ink = reading === undefined ? originalInk(src, sample) : reading;
  if (!ink) return;
  const { stats, body } = estimateLetteringStyle(src);
  if (!stats.clear || stats.invert) return;
  const text = block.translatedText.normalize("NFC");
  const tone = Math.min(44, body[1]);
  const face =
    ink.pattern && ink.density < 0.095
      ? "jua"
      : strokeFace(ink.hollow, ink.density, text);
  const specimen: TranslationBlock = {
    ...block,
    renderDirection: layout.vertical ? "vertical" : "horizontal",
    fontFamily: face,
    outlineWidthPx: undefined,
  };
  const count = text.replace(/[^가-힣]/gu, "").length;
  const unit = Math.min(
    src.width / (layout.vertical ? 1 : count),
    src.height / (layout.vertical ? count : 1),
  );
  // Work in positive ink. Apply paper fill only after the generated Hangul
  // passes the same stroke check as a filled glyph.
  sourceExtent(src, stats);
  stats.ink = [[tone, tone, tone] as RGB];
  stats.chroma = false;
  const pen = Math.max(1.5, Math.min(ink.width, unit * 0.038));
  // Leave a readable keyline after shrinking an oversampled small effect.
  const scale = Math.min(src.width / target.width, src.height / target.height);
  const rim = Math.min(10, Math.max(unit * 0.023, scale * 1.65));
  return {
    stats,
    hollow: ink.hollow,
    pattern: ink.pattern,
    pen,
    rim,
    tone,
    unit,
    specimen,
  };
}

function repetition(words: string[]) {
  return (
    words.length >= 2 &&
    words.length <= 5 &&
    /^[가-힣]{1,4}[!?…]?$/u.test(words[0]) &&
    words.every((s) => s === words[0])
  );
}
function markedSound(block: TranslationBlock, text: string, target: Size) {
  return (
    target.height >= target.width * 1.3 &&
    /^[가-힣]{1,3}[!?]$/u.test(text) &&
    /[!?！？]$/u.test(block.sourceText)
  );
}
// Repeated bursts, or a question with a trailing mark on its own row, are
// still effects. A centered one-line caption loses the rhythm of the source.
export function stackedSound(
  block: TranslationBlock,
  text: string,
  local: PNG,
  style: PNG,
  target: Size,
  background?: PNG,
  guards?: SpeechGuards,
): SoundComposition | undefined {
  if (target.height <= target.width || text.length > 24) return;
  const words = text.split(/ +/u);
  const repeated = repetition(words);
  const marked = markedSound(block, text, target);
  const parallel =
    repeated &&
    target.height / target.width <
      Math.min(1.45, words[0].length / words.length);
  const located = trackedSoundCells(local, background, words, parallel, guards);
  if (!repeated && !marked && !located) return;
  const ink = reviewedSoundInk(
    { ...block, translatedText: words[0] },
    style,
    target,
  );
  if (!ink) return;
  const cells = located ?? soundGuideCells(local, words, parallel);
  ink.rim = Math.min(ink.rim, Math.max(2, cells[0].h * 0.047));
  return {
    cells,
    fontFamily: ink.specimen.fontFamily,
    keepText: repeated,
    shape: repeated ? runBrush(style, text) : undefined,
    arrangement: parallel
      ? "columns, top to bottom, right to left"
      : "staggered positions, top to bottom",
    display: (layer, model) =>
      printSoundInk(repeated ? soundPressure(layer, model) : layer, ink),
  };
}

// A paper-colored brush over tone can come from the background even when
// the separated lettering was solid. Only reuse a brush with a dark core.
export function solidBrushInk({ data }: PNG) {
  let core = 0,
    covered = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    covered++;
    if (data[i + 1] < 110) core++;
  }
  return core > covered * 0.3;
}

type SoundPrint = Pick<SoundInk, "hollow" | "rim" | "tone" | "pen" | "pattern">;
export function printSoundInk(layer: PNG, ink: SoundPrint) {
  if (trySoundPrint(layer, ink)) return layer;
  const { width: w, data } = layer;
  const a = alpha(layer);
  const d = letteringDistances(a, w);
  const { rim } = ink;
  for (let i = 0; i < a.length; i++) {
    const k = i * 4;
    const opacity = Math.max(a[i], byte(255 * (rim + 0.5 - d[i] / 12)));
    if (!opacity) continue;
    const v = byte(255 - ((255 - ink.tone) * a[i]) / opacity);
    data[k] = data[k + 1] = data[k + 2] = v;
    data[k + 3] = opacity;
  }
  if (ink.hollow) fillPaper(layer, ink, a, d);
  return layer;
}

function fillPaper(layer: PNG, ink: SoundPrint, a: Uint8Array, d: Uint16Array) {
  letteringDistances(a, layer.width, d, true);
  // Hangul can fit several more strokes in the same box than the source.
  // Retain the negative space inside those strokes after resizing.
  const widths = new Uint32Array(256);
  for (let i = 0; i < a.length; i++)
    if (a[i] > 128) widths[Math.min(255, d[i])]++;
  const pen = Math.min(ink.pen, Math.max(1.5, percentile(widths, 0.91) / 20));
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    const k = i * 4;
    const inner = ink.pattern?.(i, d[i] / 12, pen) ?? 255;
    const v = Math.max(
      layer.data[k],
      byte(ink.tone + (inner - ink.tone) * Math.min(1, d[i] / 12 - pen + 0.5)),
    );
    layer.data[k] = layer.data[k + 1] = layer.data[k + 2] = v;
  }
}

/** Keep the generated silhouette. Only the ink and the outside keyline are
 * restored here. The page background is never included in the letter layer. */
export function drawSoundInk(template: PNG, ink: SoundInk, place: Guide) {
  const guide = place(template, ink.stats, true);
  const { width, height } = guide;
  const layer = new PNG({ width, height });
  for (let k = 0; k < guide.data.length; k += 4)
    layer.data[k + 3] = 255 - guide.data[k];
  const display = (candidate: PNG) => printSoundInk(candidate, ink);
  return { guide, stats: ink.stats, layer: display(layer), display };
}

/** Only the generated black contour defines the boundary. White areas that the
 * reference identifies as actual counters must remain transparent. */
export function restoreSoundInk(guide: PNG, raw: PNG) {
  const native = tryGuideDots(guide, raw);
  if (native !== undefined) return native ? restoreDots(native) : undefined;
  return separateDots(guide, raw);
}
function separateDots(guide: PNG, raw: PNG) {
  const { data, width, height } = raw;
  const { paper, noise } = border(raw);
  const white = Math.min(...paper);
  if (white < 232 || noise > 10) return;
  const strokes = new Uint8Array(width * height);
  for (let i = 0; i < strokes.length; i++) {
    const k = i * 4;
    if (
      Math.max(data[k], data[k + 1], data[k + 2]) -
        Math.min(data[k], data[k + 1], data[k + 2]) >
      36
    )
      return;
    if (data[k + 1] < 154) strokes[i] = 1;
  }

  // Some edits add a pale frame around otherwise white paper. Remove that
  // low contrast step before the normal edge and area checks.
  if (white < 248)
    for (let k = 0; k < data.length; k += 4)
      for (let c = 0; c < 3; c++)
        data[k + c] = byte((data[k + c] * 255) / (white - 3));

  const tones = new Uint8Array(strokes.length);
  let lights = 0,
    shaded = 0,
    dotArea = 0,
    dots = 0;
  visitLetteringCounters(strokes, width, (queue, size) => {
    let overlap = 0;
    for (let i = 0; i < size; i++)
      if (guide.data[queue[i] * 4 + 1] < 128) overlap++;
    if (overlap < size * 0.76) return;
    lights += size;
    const dot = size >= 2 && size <= Math.max(20, strokes.length * 0.0005);
    if (dot) {
      dotArea += size;
      dots++;
    }
    for (let i = 0; i < size; i++) {
      const k = 4 * queue[i];
      if (dot) {
        tones[queue[i]] = data[k + 1];
        if (data[k + 1] < 234) shaded++;
      }
      data[k] = data[k + 1] = data[k + 2] = 0;
    }
  });
  // Keep printed tones separate from the solid silhouette used by the
  // spelling check. A plain hole or a few dust pixels are not a screen.
  if (
    dotArea < Math.max(strokes.length * 0.004, lights * 0.35) ||
    dots < 12 ||
    shaded < dotArea * 0.055
  )
    return;
  return restoreDots(tones);
}
