import type { PixelRect } from "../../shared/region";
import { isRasterRect, rasterStage } from "./nativeRaster";
import type { Image } from "./nativeLettering";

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
  if (!Number.isSafeInteger(span) || span > 131070 || span > queue.length * 4)
    return;
  const table = new Float64Array(2 * span);
  fillWave(table, span, wave);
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
