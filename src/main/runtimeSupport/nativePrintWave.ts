import { acquireRaster } from "./nativeRasterBinding";
import { isRgba, type Image } from "./nativeLettering";

export function matchingLayers(a: Image, b: Image) {
  return isRgba(a) && isRgba(b) && a.width === b.width && a.height === b.height;
}

export function tryGeneratedScreen(guide: Image, raw: Image) {
  if (!matchingLayers(guide, raw)) return;
  const status = acquireRaster()?.generatedScreen?.(
    raw.width,
    guide.data,
    raw.data,
  );
  if (status !== undefined) return status === 1;
}

// Generate rotations here to preserve the same sine/cosine rounding on
// Windows, macOS and the portable path. Only one call per frequency sweep.
export function tryHarmonics(
  a: Float64Array,
  b: Float64Array,
  lower: number,
  upper: number,
) {
  const n = upper - lower + 1;
  if (
    a.length < 32 ||
    b.length !== a.length ||
    n < 2 ||
    n > 512 ||
    !Number.isSafeInteger(n) ||
    !Number.isSafeInteger(lower)
  )
    return;
  const project = acquireRaster()?.printHarmonics;
  if (!project) return;
  const rotations = new Float64Array(2 * n),
    out = new Float64Array(4 * n);
  for (let j = 0; j < n; j++) {
    const angle = ((j + lower) / 1000) * (Math.PI * 2);
    rotations[2 * j] = Math.cos(angle);
    rotations[2 * j + 1] = Math.sin(angle);
  }
  if (project(a.length, a, b, rotations, out) === 1)
    return (i: number) => {
      const j = (i - lower) * 4;
      return [polar(out, j), polar(out, j + 2)] as const;
    };
}

function polar(src: Float64Array, j: number) {
  const x = src[j],
    y = src[j + 1];
  return { strong: Math.hypot(x, y), angle: Math.atan2(y, x) };
}

export function tryPrintProjections(src: Image, clean: Image) {
  if (!matchingLayers(src, clean)) return;
  const project = acquireRaster()?.printProjections;
  if (!project) return;
  const { width: w, height: h } = src;
  const mask = new Uint8Array(w * h),
    shell = new Uint8Array(w * h);
  const out = new Float64Array(5 + 2 * (w + h));
  const status = project(w, src.data, clean.data, mask, shell, out);
  if (status === 0) return null;
  if (status === 1) {
    const [x0, y0, x1, y1, light] = out;
    return {
      body: { x0, y0, x1, y1, mask, shell },
      light,
      a: out.subarray(5, 5 + w + h),
      b: out.subarray(5 + w + h),
    };
  }
}

type Wave = { rate: number; ph1: number; ph2: number };
type Bounds = { x0: number; y0: number; x1: number; y1: number };

export function tryPrintBands(
  src: Image,
  clean: Image,
  body: Bounds,
  depth: Uint16Array,
  wave: Wave,
  pen: number,
) {
  if (!matchingLayers(src, clean)) return;
  const levels = new Float64Array(8);
  const { x0, y0, x1, y1 } = body;
  const status = acquireRaster()?.printBands?.(
    src.width,
    src.data,
    clean.data,
    depth,
    new Uint32Array([x0, y0, x1, y1]),
    new Float64Array([wave.rate, wave.ph1, wave.ph2, pen]),
    levels,
  );
  if (status === 0) return null;
  if (status === 1) return levels;
}

type Pattern = {
  wave: Wave;
  levels: Float64Array;
  width: number;
  reference: number;
};

export function tryPrintLattice(
  layer: Image,
  pattern: Pattern,
  model: Image | undefined,
  result: Image,
) {
  if (!matchingLayers(layer, result) || (model && !isRgba(model))) return;
  const { wave, width, reference, levels } = pattern;
  const params = new Float64Array([
    model?.width ?? 0,
    wave.rate,
    wave.ph1,
    wave.ph2,
    width,
    reference,
    ...levels,
  ]);
  return (
    acquireRaster()?.printLattice?.(
      layer.width,
      layer.data,
      model?.data ?? layer.data,
      params,
      result.data,
    ) === 1
  );
}

export function tryScreenMoments(depth: Uint16Array, w: number, count: number) {
  if (count < 1 || count > 5 || !Number.isInteger(count)) return;
  const out = new Float64Array(5 * count);
  if (acquireRaster()?.screenMoments?.(w, depth, out) !== 1) return;
  return Array.from({ length: count }, (_, i) => {
    const [area, x, y, xy, yy] = out.subarray(i * 5);
    return { area, x, y, xy, yy };
  });
}

export function tryPrintPose(local: Image, ground: Image) {
  if (!matchingLayers(local, ground)) return;
  const read = acquireRaster()?.printPose;
  if (!read) return;
  const pose = new Uint16Array(local.width * local.height);
  if (read(local.width, local.data, ground.data, pose) === 1) return pose;
}
