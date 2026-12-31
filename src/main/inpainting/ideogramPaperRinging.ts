import {
  tryPaperMono,
  tryPaperCells,
} from "../runtimeSupport/nativePrintNoise";
import { distances, attenuated } from "./dialogueRingingEvidence";
import {
  rimInk,
  within,
  lone,
  isolatedTrace,
  ringingArea,
  marginCells,
  inset,
  whiteSurround,
} from "./ideogramPaperMargin";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import { registerDialoguePaperInk } from "./qwenDialoguePaperRetry";
import {
  automaticQwenDialogue,
  type Reading,
  type InkSample,
  type PaperSelection as Options,
} from "./qwenAutomaticDialogue";
import { jpegRingingProbe, chromaticReading } from "./jpegDialogueRinging";
import { qwenPaperBanks } from "./qwenPaperBanks";

type Rect = Reading["word"];
type Field = Reading & {
  colors?: ReturnType<typeof chromaticReading>;
} & NonNullable<ReturnType<typeof registerDialoguePaperInk>>;
// Reject even weak colour, alpha or changes in the estimated paper.
// Work only with the original authorised ink, before any new marks are added.
function monochrome(reading: Reading) {
  const native = tryPaperMono(reading);
  if (native !== undefined) return native;
  const { bitmap, width, word: r, sample: s } = reading;
  const b = s.bounds;
  let dark = 0,
    halo = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    let i = (y - b.y) * b.w + r.x - b.x,
      p = 4 * (y * width + r.x);
    for (let x = r.x; x < r.x + r.w; x++, i++, p += 4) {
      const v = graySample(bitmap, p);
      if (v < 0) return false;
      if (
        s.data[i] &&
        Math.min(s.pixels[3 * i], s.pixels[3 * i + 1], s.pixels[3 * i + 2]) <
          253
      )
        return false;
      dark += Number(v < 150 && s.ink[i] === 1);
      halo += Number(!s.data[i] && v < 247);
    }
  }
  return dark >= 100 && halo >= 30;
}

function grouped(s: Reading, i: number, p: number) {
  const { width, bitmap: src, sample } = s;
  const {
    bounds: { w },
    residual: d,
  } = sample;
  const n =
    Number(!!d[i + 1] && src[p + 5] < 239) +
    Number(!!d[i + w] && src[p + 4 * width + 1] < 239) +
    Number(!!d[i + w + 1] && src[p + 4 * width + 5] < 239);
  return n >= 2;
}

// Look for compact marks and unexplained tones even in cells we won't edit.
function consistent(s: Reading, x: number, y: number) {
  const { word: r, sample, bitmap, width } = s;
  const { bounds: b, residual: d } = sample;
  let tail = 0,
    signal = 0;
  for (let v = y; v < y + 8; v++) {
    let i = (v - b.y) * b.w + x - b.x,
      t = 4 * (v * width + x);
    for (let u = x; u < x + 8; u++, i++, t += 4) {
      const c = 255 - bitmap[t + 1];
      if (!d[i]) {
        signal = Math.max(signal, c);
        continue;
      }
      if (Math.min(u - r.x, v - r.y, r.x + r.w - u - 1, r.y + r.h - v - 1) < 11)
        continue;
      tail = Math.max(tail, c);
      if (c > 16 && grouped(s, i, t)) return false;
    }
  }
  return tail <= 3 || tail * tail <= 9 * signal;
}

function support(
  { sample: { bounds: b, data, residual: d }, bitmap, width }: Field,
  x: number,
  y: number,
) {
  let mark = 0,
    hint = 0;
  for (let v = y; v < y + 8; v++) {
    let i = (v - b.y) * b.w + x - b.x,
      t = 4 * (v * width + x);
    for (let u = x; u < x + 8; u++, i++, t += 4) {
      const g = graySample(bitmap, t);
      if (g < 0) return false;
      if (data[i]) {
        mark += Number(g < 247);
        continue;
      }
      if (g < 206) return false;
      hint += Number(d[i] <= 4 && g < 253);
    }
  }
  return hint > 0 && mark > 0;
}
function cells(s: Field) {
  const native = tryPaperCells(s, false);
  if (native !== undefined) return native?.marks;
  const { word: r, width } = s;
  const out = new Uint32Array(
    (Math.ceil(r.w / 8) + 1) * (Math.ceil(r.h / 8) + 1),
  );
  let count = 0;
  for (let y = r.y & ~7; y < r.y + r.h; y += 8)
    for (let x = r.x & ~7; x < r.x + r.w; x += 8) {
      if (!consistent(s, x, y)) return;
      if (support(s, x, y) && s.owns(x, y)) out[count++] = y * width + x;
    }
  return out.subarray(0, count);
}
function complete(
  s: Field,
  codec: ReturnType<typeof jpegRingingProbe>,
  at: number,
  frame = false,
  refine = frame,
) {
  const { sample, width, bitmap } = s;
  const { bounds: b, data, residual: d } = sample;
  const x = at % width,
    y = Math.floor(at / width);
  const pos = (n: number) => (y + (n >> 3) - b.y) * b.w + x + (n & 7) - b.x;
  const clean = codec.test(at, (n) => !!data[pos(n)], refine);
  if (!clean) return;
  for (let n = 0; n < 64; n++) {
    const i = pos(n),
      u = x + (n & 7),
      v = y + (n >> 3);
    if (data[i] || d[i] > 4 || bitmap[4 * (v * width + u) + 1] >= 253) continue;
    if (!clean(n) || !within(s, u, v, frame) || !paperTarget(s, i, u, v, frame))
      continue;
    if (s.near(u, v)) data[i] = 1;
  }
}
function eligible(o: Options, b: Block) {
  return (
    (o.measureIdeogramOutline || automaticQwenDialogue(o, b)) &&
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    o.blockId === undefined &&
    !o.excludedBlockIds?.length &&
    b.bubbleLayout?.origin === "detected" &&
    !b.generatedLettering &&
    o.bubbleLayoutConstraintBlockIds?.includes(b.id)
  );
}
function printTone(raw: Reading, whiteOnly: boolean) {
  const mono = monochrome(raw);
  const colors = mono || whiteOnly ? undefined : chromaticReading(raw);
  if (mono || colors) return { mono, colors };
}
// Test a closed caption on pristine interior paper, but require the original
// detector and neighbouring owners to agree over the complete reading.
function marginSupport(
  o: Options,
  b: Block,
  raw: Reading,
  frame?: Rect,
  noise?: number,
) {
  if (frame) {
    if (noise === 0)
      return registerDialoguePaperInk(o, b, { ...raw, word: frame });
    return;
  }
  const tight = rimInk(raw, attenuated);
  if (tight) return registerDialoguePaperInk(o, b, raw, tight);
}
const paperChecks = { attenuated, finish, frameCell, graySample };

// Only the first, broad paper sample on a fresh full-page job is
// eligible. A narrower retry may sample the text itself or the balloon rim.
export function ideogramRinging(
  o: Options,
  b: Block,
  word: Rect,
  bounds: Rect,
) {
  if (!eligible(o, b)) return;
  if (o.typographySegmentation?.contextualText?.has(b.id)) return;
  const { bitmap, width, height, page } = o;
  if (page.width !== width || page.height !== height) return;
  if (inset(bounds, word) < 14) return;
  const reading = ringingArea(o, b, word);
  if (!reading) return;
  return (sample: InkSample) => {
    if (sample.bounds !== bounds) return;
    const raw = { bitmap, width, word: reading.word, sample };
    // Qwen accepts only neutral print on an unbroken white background.
    const whiteOnly = !o.measureIdeogramOutline;
    const tone = printTone(raw, whiteOnly);
    if (!tone) return;
    const { mono, colors } = tone;
    distances(sample);
    if (whiteOnly) return qwenPaperBanks(o, b, raw, paperChecks);
    const noise = attenuated(raw);
    if (!reading.frame && noise !== undefined) {
      const support = registerDialoguePaperInk(o, b, raw);
      if (support && finish({ ...raw, ...support, colors }, noise, false))
        return;
    }
    if (!mono) return;
    const support = marginSupport(o, b, raw, reading.frame, noise);
    if (!support) return;
    const s = {
        ...raw,
        ...support,
        near: (x: number, y: number) => support.near(x, y) && lone(raw, x, y),
      },
      codec = jpegRingingProbe(bitmap, width);
    const cells = marginCells(s, codec, frameCell);
    if (cells)
      cells.marks.forEach((at) => complete(s, codec, at, true, cells.refine));
  };
}

function canCheckFrame({ word: { w, h }, colors }: Field, whiteOnly: boolean) {
  return !whiteOnly && Math.min(w, h) >= 64 && (!!colors || w * h >= 16384);
}
function finish(field: Field, noise: number, whiteOnly: boolean) {
  const { bitmap, width } = field;
  const grid = !field.colors && !noise && whiteSurround(field) && cells(field);
  const codec = jpegRingingProbe(bitmap, width, field.colors?.read);
  if (grid && codec.select(grid)) {
    for (const at of grid) complete(field, codec, at);
    return { codec, count: grid.length };
  }
  if (!canCheckFrame(field, whiteOnly) || !whiteSurround(field, true)) return;
  const separated = frameCells(field, codec);
  if (!separated) return;
  for (const at of separated) complete(field, codec, at, true);
  return { codec, count: separated.length };
}

function graySample(bitmap: Buffer, p: number) {
  const g = bitmap[p + 1];
  return g === bitmap[p] && g === bitmap[p + 2] && bitmap[p + 3] === 255
    ? g
    : -1;
}
// A frame entering a corner can share a JPEG cell with the nominal paper
// bank. Count only whole interior cells completely separated from the ink.
// For tinted print the margin must still be pure white, with no frame.
function surveyCell(
  { colors, bitmap, width, sample: { bounds: b, residual: d, ink } }: Field,
  x: number,
  y: number,
) {
  let min = 8,
    low = 255,
    letter = 255,
    peak = 0,
    near = 255,
    far = 255,
    other = 255;
  for (let v = y; v < y + 8; v++) {
    let i = (v - b.y) * b.w + x - b.x,
      p = 4 * (v * width + x);
    for (let u = x; u < x + 8; u++, i++, p += 4) {
      const g = colors ? colors.read(p) : graySample(bitmap, p);
      if (g < 0) return;
      low = Math.min(low, bitmap[p], bitmap[p + 1], bitmap[p + 2]);
      min = Math.min(min, d[i]);
      peak = Math.max(peak, 255 - g);
      if (ink[i]) letter = Math.min(letter, g);
      if (!d[i]) continue;
      other = Math.min(other, g);
      if (d[i] <= 4) near = Math.min(near, g);
      if (d[i] >= 7) far = Math.min(far, g);
    }
  }
  return { min, letter, peak, near, far, other, low };
}

function marginCell(
  s: Field,
  x: number,
  y: number,
  peak: number,
  other: number,
  low: number,
) {
  if (s.colors) return low === 255 ? "bank" : undefined;
  const distance = inset(s.word, { x, y, w: 8, h: 8 });
  if (distance >= 8) return peak ? undefined : "bank";
  return other < 206 ? "frame" : "skip";
}

function tintedBank(s: Field, peak: number, low: number) {
  return s.colors && peak <= 1 && low >= 251 && low < 255;
}
function frameCell(s: Field, x: number, y: number) {
  const cell = surveyCell(s, x, y);
  if (!cell) return;
  const { min, letter, peak, near, far, other } = cell;
  if (tintedBank(s, peak, cell.low)) return "verify";
  if (min >= 7) return marginCell(s, x, y, peak, other, cell.low);
  if (other < 206) return;
  if (far < 255 || !consistent(s, x, y))
    return peak <= 12 && min <= 2 ? "verify" : undefined;
  return letter < 205 && near < 253 && s.owns(x, y) ? "print" : "skip";
}

function frameCells(s: Field, codec: ReturnType<typeof jpegRingingProbe>) {
  const native = s.colors ? undefined : tryPaperCells(s, true);
  if (native !== undefined) {
    if (
      native &&
      codec.select(native.marks, true) &&
      native.verify.every(codec.edge)
    )
      return native.marks;
    return;
  }
  return readFrameCells(s, codec);
}

function readFrameCells(s: Field, codec: ReturnType<typeof jpegRingingProbe>) {
  const { word: r, width } = s;
  const out = new Uint32Array(
    (Math.ceil(r.w / 8) + 1) * (Math.ceil(r.h / 8) + 1),
  );
  let count = 0,
    banks = 0,
    verify = out.length,
    enabled = !!s.colors;
  for (let y = r.y & ~7; y < r.y + r.h; y += 8)
    for (let x = r.x & ~7; x < r.x + r.w; x += 8) {
      const type = frameCell(s, x, y);
      if (!type) return;
      if (type === "bank") banks++;
      if (type === "frame") enabled = true;
      if (type === "verify") out[--verify] = y * width + x;
      if (type === "print") out[count++] = y * width + x;
    }
  if (!enabled || banks < Math.max(16, (0.025 * r.w * r.h) / 64)) return;
  const marks = out.subarray(0, count);
  // Low-energy cells next to the print must also match the same codec.
  // They never authorize a write.
  if (codec.select(marks, true) && out.subarray(verify).every(codec.edge))
    return marks;
}

function paperTarget(
  s: Field,
  index: number,
  x: number,
  y: number,
  frame: boolean,
) {
  const i = 3 * index,
    pixels = s.sample.pixels;
  const value = pixels[i];
  if (s.colors && (value !== 255 || !s.colors.candidate(4 * (y * s.width + x))))
    return false;
  if (frame && !isolatedTrace(s, index, x, y)) return false;
  return (
    value === pixels[i + 1] &&
    value === pixels[i + 2] &&
    (value === 255 || (frame && value === 254))
  );
}
