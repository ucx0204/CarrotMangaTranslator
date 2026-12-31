import { isRasterRect, rasterStage } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";

import { exactCrop, type Crop } from "./nativeScreen";

type Correction = Crop & {
  decoded: Buffer;
  pixels: Buffer;
  offsets: readonly number[];
  softComposite?: boolean;
};

export function tryInnerRim(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  depth: number,
  minimum: number,
  max: number,
) {
  if (!exactCrop(crop) || max > 48000 || crop.stencil.length > 2_000_000)
    return;
  const plan = rasterStage("edgeRim");
  if (!plan) return;
  const active = new Int32Array(Math.min(crop.stencil.length, max));
  const count = plan(
    crop.width,
    crop.original,
    decoded,
    pixels,
    crop.stencil,
    new Uint32Array([depth, minimum, max]),
    active,
  );
  if (count === 0) return null;
  if (count !== undefined && count <= active.length)
    return active.subarray(0, count);
}

function settings(frame: Correction, limit: number) {
  return new Float64Array([...frame.offsets, frame.softComposite ? 32 : limit]);
}

export function tryEdgeQuality(
  frame: Correction,
  active: Int32Array,
  pixels: Buffer,
  limit: number,
) {
  const q = new Uint32Array(4);
  if (
    rasterStage("edgeQuality")?.(
      frame.width,
      frame.original,
      frame.decoded,
      frame.stencil,
      pixels,
      active,
      settings(frame, limit),
      q,
    ) === 1
  ) {
    const [samples, total, visible, strong] = q;
    return { samples, total, visible, strong };
  }
}

function channels(out: Float32Array, n: number) {
  return (channel: number) => {
    const i = n * 2 * channel;
    return {
      rhs: out.subarray(i, i + n),
      initial: out.subarray(i + n, i + 2 * n),
    };
  };
}

export function tryEdgeChannels(
  frame: Correction,
  active: Int32Array,
  neighbors: Int32Array,
  limit: number,
) {
  const prepare = rasterStage("edgeChannels");
  if (!prepare || active.length > 48000) return;
  const out = new Float32Array(6 * active.length);
  if (
    prepare(
      frame.width,
      frame.original,
      frame.decoded,
      frame.stencil,
      active,
      neighbors,
      settings(frame, limit),
      out,
    ) === 1
  )
    return channels(out, active.length);
}

export function tryEdgeMix(
  frame: Correction,
  active: Int32Array,
  shifts: Float32Array,
  channel: number,
  limit: number,
  out: Buffer,
) {
  return (
    rasterStage("edgeMix")?.(
      frame.width,
      frame.original,
      frame.pixels,
      active,
      shifts,
      new Uint32Array([channel, limit]),
      out,
    ) === 1
  );
}

export function tryHaloChannels(
  crop: Crop,
  base: Buffer,
  active: Int32Array,
  dark: boolean,
) {
  if (!exactCrop(crop) || active.length > 48_000) return;
  const read = rasterStage("haloChannels");
  if (!read) return;
  const out = new Float32Array(8 * active.length);
  const status = read(
    crop.width,
    crop.original,
    base,
    crop.stencil,
    active,
    new Uint32Array([Number(dark)]),
    out,
  );
  if (status === 0) return null;
  if (status === 1) return channels(out, active.length);
}
export function tryHaloSeam(crop: Crop, active: Int32Array, pixels: Buffer) {
  const score = new Uint32Array(2);
  if (
    rasterStage("haloSeam")?.(
      crop.width,
      crop.original,
      crop.stencil,
      pixels,
      active,
      score,
    ) === 1
  )
    return { total: score[0], strong: score[1] };
}
export function tryHaloBlend(
  w: number,
  pixels: Buffer,
  active: Int32Array,
  opacity: Float32Array,
  shifts: Float32Array,
  c: number,
  dark: boolean,
  result: Buffer,
) {
  return (
    rasterStage("haloBlend")?.(
      w,
      pixels,
      active,
      opacity,
      shifts,
      new Uint32Array([c, Number(dark)]),
      result,
    ) === 1
  );
}

export function trySoftenTint(crop: Crop, bounds: PixelRect, pixels: Buffer) {
  if (!exactCrop(crop) || !isRasterRect(bounds)) return;
  const { x, y, w, h } = bounds;
  return (
    rasterStage("softenTint")?.(
      crop.width,
      crop.original,
      crop.stencil,
      new Uint32Array([x, y, w, h]),
      pixels,
    ) === 1
  );
}

export function trySolidStock(crop: Crop) {
  if (!exactCrop(crop)) return;
  const status = rasterStage("solidStock")?.(
    crop.width,
    crop.original,
    crop.stencil,
  );
  if (status === 0) return null;
  if (status === 1)
    return Buffer.alloc(crop.original.length, crop.original.subarray(0, 4));
}

export function tryPaperCalibration(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
) {
  if (!exactCrop(crop)) return;
  const stats = new Int32Array(7);
  if (
    rasterStage("paperCalibration")?.(
      crop.width,
      crop.original,
      crop.stencil,
      decoded,
      stats,
      pixels,
    ) !== 1
  )
    return;
  const [a, b, c, grey, checkScreen, coloured, repeat] = stats;
  return {
    offsets: [a, b, c],
    grey: !!grey,
    checkScreen: !!checkScreen,
    coloured: !!coloured,
    repeat: !!repeat,
  };
}

export function tryPaintPrediction(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  offsets: number[],
  grey: boolean,
) {
  if (!exactCrop(crop)) return;
  return (
    rasterStage("paperPaint")?.(
      crop.width,
      crop.stencil,
      decoded,
      new Int32Array([...offsets, Number(grey)]),
      pixels,
    ) === 1
  );
}

export function tryBalloonOpacity(
  crop: Crop,
  b: PixelRect,
  decoded: Buffer,
  pixels: Buffer,
  core?: Uint8Array,
) {
  if (!exactCrop(crop) || !isRasterRect(b)) return false;
  const stage = rasterStage("balloonOpacity");
  if (!stage) return false;
  // A valid zero means the proposal was rejected. Preserve that decision.
  return (
    stage(
      crop.width,
      crop.original,
      decoded,
      crop.stencil,
      core ?? crop.stencil,
      new Uint32Array([b.x, b.y, b.w, b.h, Number(!!core)]),
      pixels,
    ) !== undefined
  );
}
