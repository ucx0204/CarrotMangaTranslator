import type { PixelRect } from "../../shared/region";

import {
  type Window as MaskWindow,
  isBytePlane,
  pairFrames,
} from "./nativeWindows";
import { nativeBitmapView, isRasterRect, rasterStage } from "./nativeRaster";

export function tryPrintDistances(data: Uint8Array, w: number, d: Uint8Array) {
  return (
    data.length >= 1024 && rasterStage("printDistances")?.(w, data, d) === 1
  );
}

export function tryPrintAttenuation(
  bitmap: Buffer,
  width: number,
  word: PixelRect,
  bounds: PixelRect,
  residual: Uint8Array,
  whiteOnly?: boolean,
) {
  if (
    !isRasterRect(bounds) ||
    word.x < bounds.x ||
    word.y < bounds.y ||
    bounds.w * bounds.h !== residual.length
  )
    return;
  const page = nativeBitmapView(bitmap, width, word);
  if (!page) return;
  const params = Uint32Array.of(
    bounds.w,
    word.x - bounds.x,
    word.y - bounds.y,
    word.w,
    word.h,
    Number(!!whiteOnly),
  );
  const status = rasterStage("printAttenuation")?.(
    width,
    page,
    residual,
    params,
  );
  if (status !== undefined) return status === 0 ? null : status - 1;
}

type Probe = {
  tables: Float64Array;
  measured: Float64Array;
  quant: Uint8Array;
  weight: Float64Array;
  d: Float64Array;
  level: Float64Array;
};

export function tryJpegGrid(
  probe: Probe,
  luminance: Uint8Array,
  cells: Uint32Array,
  read: (at: number) => void,
  refine: boolean,
) {
  const select = rasterStage("jpegSelect");
  if (!select) return;
  const samples = new Float64Array(6 * 64);
  for (let z = 0; z < 6; z++) {
    read(cells[Math.trunc(((z + 0.5) * cells.length) / 6)]);
    samples.set(probe.measured, z * 64);
  }
  return select(
    refine ? 61 : 20,
    probe.tables,
    samples,
    luminance,
    probe.quant,
  );
}

const trials = { normal: 1, refined: 2, edge: 3, plain: 4, luminance: 5 };
export function tryJpegTrial(
  { tables, measured, quant, weight, d, level }: Probe,
  mode: keyof typeof trials,
  fine: boolean,
) {
  const status = rasterStage("jpegRecover")?.(
    trials[mode] + (fine ? 8 : 0),
    tables,
    measured,
    quant,
    weight,
    d,
    level,
  );
  if (status !== undefined) return status === 1;
}

type PaperMark = { bounds: PixelRect; data: Uint8Array };
export function tryPaperStop(
  bitmap: Buffer,
  width: number,
  word: PixelRect,
  owner: PaperMark,
) {
  const r = owner.bounds;
  if (!isRasterRect(r) || !isRasterRect(word)) return;
  const measure = rasterStage("paperStop");
  if (!measure) return;
  const config = Uint32Array.of(
    word.x,
    word.y,
    word.w,
    word.h,
    r.x,
    r.y,
    r.w,
    r.h,
  );
  // At most a 7px dot with a 2px margin and a stem of 4 by 8 dot sizes.
  const info = new Uint32Array(4 + 28 * 56);
  const out = new Uint8Array(4 * 11 * 11);
  const count = measure(width, bitmap, owner.data, config, info, out);
  if (count === 0) return null;
  if (count === undefined || count < 5 || count > info.length) return;
  const [x, y, w, h] = info,
    n = w * h;
  if (!n || n > 121) return;
  return {
    bounds: { x, y, w, h },
    data: out.slice(0, n),
    pixels: out.slice(n, 4 * n),
    stem: Array.from(info.subarray(4, count)),
  };
}

const noOriginal = new Uint8Array(1);
export function tryRestoreMark(
  mark: PaperMark & { spread: number },
  bitmap: Buffer,
  mask: Uint8Array,
  width: number,
  original?: Buffer,
) {
  const b = mark.bounds;
  if (
    !isRasterRect(b) ||
    !Number.isSafeInteger(mark.spread) ||
    original?.length === 1
  )
    return false;
  const params = Uint32Array.of(b.x, b.y, b.w, b.h, mark.spread);
  return (
    rasterStage("restoreMark")?.(
      width,
      mark.data,
      original ?? noOriginal,
      params,
      bitmap,
      mask,
    ) !== undefined
  );
}

export function tryNormalizedInk(
  mask: Uint8Array,
  w: number,
  h: number,
  grid: Float32Array,
) {
  return (
    mask.length >= 256 &&
    mask.length === w * h &&
    rasterStage("normalizedInk")?.(w, mask, grid) === 1
  );
}

export function tryMarginPrint(
  bitmap: Buffer,
  stride: number,
  frame: PixelRect,
  mask: Uint8Array,
  core: Uint8Array,
  input: { word: PixelRect; em: number; quote: boolean; hook: boolean },
) {
  const measure = rasterStage("marginPrint");
  if (!measure) return;
  const page = nativeBitmapView(bitmap, stride, frame);
  if (!page) return;
  const { word: r, em, quote, hook } = input;
  const config = Float64Array.of(
    frame.w,
    r.x,
    r.y,
    r.w,
    r.h,
    em,
    Number(quote) + 2 * Number(hook),
  );
  const out = new Uint8Array(frame.w * frame.h);
  const status = measure(stride, page, mask, core, config, out);
  if (status === 0) return null;
  if (status === 1) return out;
}
type Reading = {
  width: number;
  bitmap: Buffer;
  word: PixelRect;
  sample: MaskWindow & {
    pixels: Uint8Array;
    ink: Uint8Array;
    residual: Uint8Array;
  };
};

function readPaper({ width, bitmap, word, sample }: Reading) {
  const { bounds, data } = sample;
  if (
    data.length > 4_000_000 ||
    !isBytePlane(data, bounds) ||
    !isRasterRect(word) ||
    !isRasterRect(bounds)
  )
    return;
  const frame = nativeBitmapView(bitmap, width, bounds);
  if (frame) return { frame, plan: pairFrames(bounds, word) };
}
export function tryPaperMono(reading: Reading) {
  const read = rasterStage("paperMono");
  if (!read) return;
  const crop = readPaper(reading);
  if (!crop) return;
  const { ink, data, pixels } = reading.sample;
  const status = read(reading.width, crop.frame, data, ink, pixels, crop.plan);
  if (status !== undefined) return !!status;
}
export function tryPaperSurround(
  bitmap: Buffer,
  stride: number,
  word: PixelRect,
  framed: boolean,
) {
  const read = rasterStage("paperSurround");
  if (!read || !isRasterRect(word)) return;
  const { x, y, w, h } = word;
  const page = nativeBitmapView(bitmap, stride, {
    x: x - 7,
    y: y - 7,
    w: w + 14,
    h: h + 14,
  });
  if (!page) return;
  const status = read(stride, page, Uint32Array.of(w, h, Number(framed)));
  if (status !== undefined) return !!status;
}
export function tryPaperCells(
  reading: Reading & { owns: (x: number, y: number) => boolean },
  framed: boolean,
) {
  const read = rasterStage("paperCells");
  if (!read) return;
  const crop = readPaper(reading);
  if (!crop) return;
  const {
    sample: { ink, data, residual },
    width,
    word: { w, h },
  } = reading;
  if (w * h > data.length) return;
  const slots = (Math.ceil(w / 8) + 1) * (Math.ceil(h / 8) + 1);
  const out = new Uint32Array(2 + slots);
  const plan = Uint32Array.of(Number(framed), ...crop.plan);
  const status = read(width, crop.frame, data, ink, residual, plan, out);
  if (status === 0) return null;
  const [count, from] = out;
  if (status !== 1 || count + 2 > from || from > out.length) return;
  const marks = out.subarray(2, 2 + count);
  let keep = 0;
  for (const at of marks)
    if (reading.owns(at % width, Math.floor(at / width))) marks[keep++] = at;
  return { marks: marks.subarray(0, keep), verify: out.subarray(from) };
}
export function tryOpaqueMask(
  bitmap: Buffer,
  stride: number,
  { bounds, data }: MaskWindow,
) {
  const read = rasterStage("opaqueMask");
  if (!read || !isBytePlane(data, bounds)) return;
  const frame = nativeBitmapView(bitmap, stride, bounds);
  if (!frame) return;
  const status = read(stride, frame, data, Uint32Array.of(bounds.w));
  if (status !== undefined) return !!status;
}
