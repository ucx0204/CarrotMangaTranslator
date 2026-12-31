import type { PixelRect } from "../../shared/region";
import { isRasterRect, rasterStage } from "./nativeRaster";
import { isRgba, type Image } from "./nativeLettering";

type Island = PixelRect & { indices: Uint32Array };
type Wave = { rate: number; ph1: number; ph2: number };
type Print = {
  wave: Wave;
  tones: Float64Array;
  pale: boolean;
  dots?: { tones: Float64Array };
};
type Border = {
  width: number;
  margin: number;
  shiftX: number;
  shiftY: number;
  texture?: Image;
};

function words(b: PixelRect) {
  return Uint32Array.of(b.x, b.y, b.w, b.h);
}

function screenRecord(row: Float64Array, pixels: Uint32Array, span: number) {
  const [x, y, w, h, cx, cy, start, size] = row;
  if (start + size > pixels.length) return;
  // Placement can outlive the probe. Retain just the occupied indices
  // and tones instead of pinning both full scratch buffers.
  const indices = pixels.slice(start, start + size);
  return {
    box: { x, y, w, h, cx, cy, indices },
    tones: row.slice(8, 13),
    total: row[13],
    a: row.subarray(14, 14 + span),
    b: row.subarray(14 + span),
  };
}

/** Bound retained sample indices and both diagonal projections. A crowded
 * crop can still use the individual island and screen stages. */
export function tryInkPrints(src: Image) {
  const stage = rasterStage("inkPrints");
  if (!stage || !isRgba(src)) return;
  const { width, height, data } = src;
  const n = width * height,
    span = width + height;
  if (n < 4096) return;
  const stride = 14 + 2 * span;
  const capacity = Math.min(8, Math.floor(n / (4 * stride)));
  if (!capacity) return;
  const records = new Float64Array(stride * capacity);
  const pixels = new Uint32Array(Math.ceil(n / 2));
  const count = stage(width, data, pixels, records);
  if (count === undefined || count > capacity) return;
  const candidates = [];
  for (let i = 0; i < count; i++) {
    const row = records.subarray(i * stride, (i + 1) * stride);
    const sample = screenRecord(row, pixels, span);
    if (!sample) return;
    candidates.push(sample);
  }
  return candidates.sort((a, b) => a.box.x - b.box.x);
}

export function tryScreenSample(
  w: number,
  data: Buffer,
  box: Island,
  a: Float64Array,
  b: Float64Array,
) {
  if (!isRasterRect(box)) return;
  const stage = rasterStage("screenSample");
  if (!stage) return;
  const samples = new Float64Array(6);
  const status = stage(w, data, words(box), box.indices, a, b, samples);
  if (status === 0) return null;
  if (status === 1) return { tones: samples.subarray(0, 5), total: samples[5] };
}

const angles = Float64Array.from(
  { length: 33 },
  (_, j) => ((-32 + 2 * j) * Math.PI) / 180,
);
const rotations = new Float64Array(angles.length * 2);
for (const [i, t] of angles.entries()) {
  rotations[2 * i] = Math.cos(t);
  rotations[2 * i + 1] = Math.sin(t);
}

export function tryScreenTilt(w: number, box: Island) {
  if (!isRasterRect(box)) return;
  const index = rasterStage("screenTilt")?.(
    w,
    words(box),
    box.indices,
    rotations,
  );
  if (index !== undefined) return angles[index];
}

export function tryScreenPaper(
  src: Image,
  clean: Image,
  prints: { box: PixelRect }[],
) {
  const stage = rasterStage("screenPaper");
  if (!stage || !prints.every((p) => isRasterRect(p.box))) return;
  const rects = new Uint32Array(prints.length * 4);
  prints.forEach(({ box }, i) => rects.set(words(box), 4 * i));
  const status = stage(src.width, src.data, clean.data, rects);
  if (status !== undefined) return status === 1;
}

export function tryScreenInterior(
  w: number,
  data: Buffer,
  queue: Uint32Array,
  size: number,
  a: Float64Array,
  b: Float64Array,
) {
  const stage = rasterStage("screenInterior");
  if (!stage || size < 256) return;
  const power = new Float64Array(1);
  if (stage(w, data, queue.subarray(0, size), a, b, power) === 1)
    return power[0];
}

// Precompute each diagonal at the exact phases used by the renderer.
// Different glyphs may intentionally refer to the same measured screen.
function fillWave(table: Float64Array, span: number, { rate, ph1, ph2 }: Wave) {
  const k = Math.PI * 2 * rate;
  for (let i = 0; i < span; i++) {
    table[i] = Math.cos(i * k - ph1);
    table[span + i] = Math.cos(i * k - ph2);
  }
}

function phaseTable(span: number, wave: Wave) {
  if (!Number.isSafeInteger(span) || span <= 0 || span > 131070) return;
  const table = new Float64Array(2 * span);
  fillWave(table, span, wave);
  return table;
}

type PaperFill =
  | { width: number; height: number; wave: Wave; contrast: number }
  | {
      width: number;
      step: number;
      half: number;
      vertical: boolean;
      checker?: boolean;
      dots?: { angle: number; radius: number };
    };

// A custom callback must still be evaluated by the portable renderer.
// Retain a measured pattern only for the lifetime of its original function.
const paperFills = new WeakMap<object, PaperFill>();
export function measuredFill<T extends (...args: number[]) => number>(
  fill: T,
  settings: PaperFill,
) {
  paperFills.set(fill, settings);
  return fill;
}

type PatternInk = {
  rim: number;
  tone: number;
  pen: number;
  pattern?: unknown;
};

export function tryHollowPrint(layer: Image, ink: PatternInk) {
  if (ink.pattern) return renderPattern(layer, ink, "hollowPrint");
  return (
    rasterStage("hollowPrint")?.(
      layer.width,
      Float64Array.of(ink.rim, ink.tone, ink.pen),
      unused.waves,
      layer.data,
    ) === 1
  );
}

export function trySoundPattern(layer: Image, ink: PatternInk) {
  return renderPattern(layer, ink, "soundPattern");
}

function renderPattern(
  layer: Image,
  { rim, tone, pen, pattern }: PatternInk,
  stage: "soundPattern" | "hollowPrint",
) {
  const paint = rasterStage(stage);
  if (!paint || typeof pattern !== "function") return false;
  const fill = paperFills.get(pattern);
  if (!fill || fill.width !== layer.width) return false;
  const args = [rim, tone, pen];
  let table = unused.waves;
  if ("wave" in fill) {
    if (fill.height !== layer.height) return false;
    const wave = phaseTable(layer.width + layer.height, fill.wave);
    if (!wave) return false;
    args.push(0, fill.contrast);
    table = wave;
  } else if (fill.dots) {
    const { angle, radius } = fill.dots;
    args.push(4, fill.step, radius, Math.cos(angle), Math.sin(angle));
  } else if (fill.checker) args.push(3, fill.step);
  else args.push(fill.vertical ? 2 : 1, fill.step, fill.half);
  return paint(layer.width, Float64Array.from(args), table, layer.data) === 1;
}

export function tryScreenDots(
  w: number,
  data: Buffer,
  contour: Uint8Array,
  queue: Uint32Array,
  wave: Wave,
  shades: Uint32Array,
  phases: Uint32Array,
) {
  const stage = rasterStage("screenDotSample");
  if (!stage) return;
  const span = w + contour.length / w;
  if (span > queue.length * 4) return;
  const table = phaseTable(span, wave);
  if (!table) return;
  const status = stage(w, data, contour, queue, table, shades, phases);
  if (status === 0) return null;
  if (status !== undefined)
    return {
      shades,
      phases,
      area: Math.floor(status / 2),
      light: status % 2 === 1,
    };
}

function screenCells(
  span: number,
  prints: Print[],
  cells: { y: number; h: number }[],
) {
  const references = new Map<Wave, number>();
  if (!cells.length || prints.length !== cells.length || cells.length > 256)
    return;
  const layout = new Float64Array(34 * cells.length);
  for (let i = 0; i < cells.length; i++) {
    const { wave, pale, dots, tones } = prints[i];
    if (tones.length !== 5 || (dots && dots.tones.length !== 24)) return;
    const index = references.get(wave) ?? references.size;
    references.set(wave, index);
    const k = i * 34;
    layout.set(
      [cells[i].y, cells[i].h, Number(pale), Number(!!dots), index],
      k,
    );
    layout.set(tones, k + 5);
    if (dots) layout.set(dots.tones, k + 10);
  }
  if (span * references.size > 262144) return;
  const waves = new Float64Array(2 * span * references.size);
  for (const [wave, i] of references)
    fillWave(waves.subarray(2 * span * i), span, wave);
  return { layout, waves };
}

const unused = { layout: new Float64Array(1), waves: new Float64Array(1) };
const plain = Uint8Array.of(0);

export function tryPrintScreen(
  layer: Image,
  prints: Print[],
  cells: { y: number; h: number }[],
  border: Border,
  pen: number,
) {
  const stage = rasterStage("screenImprint");
  if (!stage) return false;
  const { width, margin, shiftX, shiftY, texture } = border;
  const args = texture
    ? unused
    : screenCells(layer.width + layer.height, prints, cells);
  if (!args) return false;
  return (
    stage(
      layer.width,
      Float64Array.of(width, pen, margin, shiftX, shiftY),
      args.layout,
      args.waves,
      texture?.data ?? plain,
      layer.data,
    ) === 1
  );
}
