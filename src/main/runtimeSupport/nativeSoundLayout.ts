import { isRasterRect } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";
import { acquireRaster } from "./nativeRasterBinding";

import { matchingLayers } from "./nativePrintWave";
import { isRgba, type Image } from "./nativeLettering";

function crop(src: Image, clean: Image, frame: PixelRect, vertical = false) {
  if (!matchingLayers(src, clean) || !isRasterRect(frame)) return;
  const { x, y, w, h } = frame;
  if (x + w > src.width || y + h > src.height) return;
  return new Uint32Array([x, y, w, h, Number(vertical)]);
}

export function trySoundField(src: Image, clean: Image, frame: PixelRect) {
  const box = crop(src, clean, frame);
  if (!box) return;
  const read = acquireRaster()?.clearedPoints;
  if (!read) return;
  // The sampling grid rejects coverage above 42%. Limit the exchange
  // buffer as elongated selections can otherwise reserve a full page.
  const step = Math.max(2, Math.round(Math.min(src.width, src.height) / 145));
  const capacity = Math.min(
    262144,
    Math.ceil((frame.w * frame.h * 0.42) / (step * step)) + 1,
  );
  const values = new Float64Array(capacity * 2),
    stats = new Float64Array(4);
  const count = read(src.width, src.data, clean.data, box, values, stats);
  if (count === 0) return null;
  if (count === undefined || count > capacity) return;
  const points = Array.from({ length: count }, (_, i) => ({
    x: values[2 * i],
    y: values[2 * i + 1],
  }));
  const [density, pen, uniformity, outlined] = stats;
  return { points, density, pen, uniformity, outlined: !!outlined };
}

export function tryMotionBeats(
  src: Image,
  clean: Image,
  frame: PixelRect,
  text: string,
  vertical: boolean,
) {
  const box = crop(src, clean, frame, vertical);
  if (!box || text.length < 1 || text.length > 5) return;
  const read = acquireRaster()?.motionBeats;
  if (!read) return;
  const params = new Uint32Array([
    ...box,
    text.length,
    Number(/[!?]$/u.test(text)),
  ]);
  const stats = new Float64Array(4);
  const rects = new Float64Array(text.length * 4);
  const status = read(src.width, src.data, clean.data, params, stats, rects);
  if (status === 0) return null;
  if (status !== 1 && status !== text.length + 1) return;
  const [density, pen, uniformity, outlined] = stats;
  const beats =
    status === 1
      ? undefined
      : Array.from({ length: text.length }, (_, i) => ({
          x: rects[4 * i],
          y: rects[4 * i + 1],
          w: rects[4 * i + 2],
          h: rects[4 * i + 3],
        }));
  return { density, pen, uniformity, outlined: !!outlined, beats };
}

export function tryShadowLetters(src: Image) {
  if (!isRgba(src)) return;
  const status = acquireRaster()?.shadowLetters?.(src.width, src.data);
  if (status !== undefined) return status === 1;
}

export function trySoundDivider(src: Image, clean: Image, frame: PixelRect) {
  const box = crop(src, clean, frame);
  if (!box) return;
  const out = new Float64Array(4);
  const status = acquireRaster()?.soundDivider?.(
    src.width,
    src.data,
    clean.data,
    box,
    out,
  );
  if (status === 0) return null;
  if (status === 1) {
    const [vertical, side, edge, restored] = out;
    return { vertical: !!vertical, side, edge, restored };
  }
}

type Lane = { left: number; right: number };

export function trySoundLanes(
  src: Image,
  clean: Image,
  frame: PixelRect,
  vertical: boolean,
) {
  const box = crop(src, clean, frame, vertical);
  if (!box) return;
  const read = acquireRaster()?.soundLanes;
  if (!read) return;
  const length = vertical ? src.height : src.width;
  const out = new Float64Array(2 * length);
  const status = read(src.width, src.data, clean.data, box, out);
  if (status === 0) return null;
  if (status === 1)
    return Array.from({ length }, (_, i) => ({
      left: out[i * 2],
      right: out[i * 2 + 1],
    }));
}

export function trySoundShift(
  layer: Image,
  lanes: Lane[],
  vertical: boolean,
  span: number,
) {
  if (!isRgba(layer) || !lanes.length) return;
  const move = acquireRaster()?.soundShift;
  if (!move) return;
  const edges = new Float64Array(lanes.length * 2);
  for (const [i, lane] of lanes.entries()) {
    edges[2 * i] = lane.left;
    edges[2 * i + 1] = lane.right;
  }
  return (
    move(
      layer.width,
      new Float64Array([Number(vertical), span]),
      edges,
      layer.data,
    ) === 1
  );
}

export function trySoundEvidence(src: Image, clean: Image, mask: Uint8Array) {
  if (!matchingLayers(src, clean)) return;
  const stats = new Uint32Array(3);
  const status = acquireRaster()?.soundEvidence?.(
    src.width,
    src.data,
    clean.data,
    mask,
    stats,
  );
  if (status === 0) return null;
  if (status === 1) {
    const [dark, changed, reverse] = stats;
    return { dark, changed, reverse };
  }
}
export function trySoundSelect(src: Image, clean: Image, mask: Uint8Array) {
  if (!matchingLayers(src, clean)) return;
  const stats = new Uint32Array(2);
  if (
    acquireRaster()?.soundSelect?.(
      src.width,
      src.data,
      clean.data,
      mask,
      stats,
    ) === 1
  ) {
    return { covered: stats[0], votes: stats[1] };
  }
}
export function tryKeepInterior(src: Image, mask: Uint8Array, result: Image) {
  if (!matchingLayers(src, result)) return;
  return (
    acquireRaster()?.soundPreserve?.(src.width, src.data, mask, result.data) ===
    1
  );
}

type Grain = { vertical: boolean; strip: Float32Array; length: number };
export function tryDryGrain(src: Image) {
  if (!isRgba(src)) return;
  const read = acquireRaster()?.dryGrain;
  if (!read) return;
  const buffer = new Float32Array(24 * Math.max(src.width, src.height));
  const status = read(src.width, src.data, buffer);
  if (status === 0) return null;
  if (status === 1 || status === 2) {
    const vertical = status === 1,
      length = vertical ? src.width : src.height;
    return { vertical, length, strip: buffer.subarray(0, length * 24) };
  }
}
export function tryGrainPrint(
  layer: Image,
  mask: Image,
  grain: Grain,
  model?: Image,
) {
  if (!matchingLayers(layer, mask) || (model && !isRgba(model))) return;
  const params = new Uint32Array([
    Number(grain.vertical),
    grain.length,
    model?.width ?? 0,
  ]);
  return (
    acquireRaster()?.grainPrint?.(
      layer.width,
      mask.data,
      model?.data ?? mask.data,
      params,
      grain.strip,
      layer.data,
    ) === 1
  );
}

export function tryNibDirections(
  src: Image,
  clean: Image,
  r: number,
  soft: boolean,
) {
  if (!matchingLayers(src, clean) || !Number.isInteger(r)) return;
  const measure = acquireRaster()?.nibDirections;
  if (!measure) return;
  // 7 x 7 local direction triples, 36 global bins, two signed
  // angle distributions (-45 through +45 degrees), steep-edge mass.
  const out = new Float64Array(366);
  if (
    measure(
      src.width,
      src.data,
      clean.data,
      new Uint32Array([r, Number(soft)]),
      out,
    ) !== 1
  )
    return;
  return {
    tiles: out.subarray(0, 147),
    hist: out.subarray(147, 183),
    cross: out.subarray(183, 274),
    stem: out.subarray(274, 365),
    steep: out[365],
  };
}
export function tryNibOutline(src: Image, r: number) {
  if (!isRgba(src) || !Number.isInteger(r)) return;
  const hist = new Float64Array(36);
  if (
    acquireRaster()?.nibOutline?.(
      src.width,
      src.data,
      new Uint32Array([r]),
      hist,
    ) === 1
  )
    return hist;
}
