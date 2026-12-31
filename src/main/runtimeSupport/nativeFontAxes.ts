import type { acquireRaster } from "./nativeRasterBinding";

type Runtime = NonNullable<ReturnType<typeof acquireRaster>>;
export type Coefficients = (input: number, output: number) => Float64Array;

// Cache only dimension-dependent weights, never a page or model output.
// Each worker has a fixed byte budget, including the two span headers.
const filters = new Map<number, Float64Array>();
const maxBytes = 2 * 1024 * 1024;
let bytes = 0;
const direct = Float64Array.of(0);

function remember(key: number, values: Float64Array) {
  const size = values.buffer.byteLength;

  for (const [old, axis] of filters) {
    if (bytes + size <= maxBytes) break;
    bytes -= axis.buffer.byteLength;
    filters.delete(old);
  }
  bytes += size;
  filters.set(key, values);
}

function planAxis(
  build: NonNullable<Runtime["fontAxis"]>,
  input: number,
  output: number,
  coefficients: Coefficients,
) {
  const key = input * 256 + output;
  const hit = filters.get(key);
  if (hit) {
    filters.delete(key);
    filters.set(key, hit);
    return hit;
  }
  const taps = coefficients(input, output);
  const storage = new Float64Array(taps.length + 2 * output);
  const count = build(input, Uint32Array.of(output), taps, storage);
  if (!count || count > storage.length) return;
  const axis = storage.subarray(0, count);
  // The long side always maps to 224. Short-side dimensions vary with
  // aspect ratio and would evict the common upscales almost immediately.
  if (output === 224 && input <= output) remember(key, axis);
  return axis;
}

export function sampleAxes(
  lib: Runtime,
  image: { width: number; height: number; data: Uint8Array },
  layout: Uint32Array,
  coefficients: Coefficients,
  out: Float32Array,
) {
  const [w, h] = layout;
  const { width, height, data } = image;
  const identity = width === w && height === h;
  if (lib.fontPlanes && lib.fontAxis && w <= 224 && h <= 224) {
    const x = identity
      ? direct
      : planAxis(lib.fontAxis, width, w, coefficients);
    const y = identity
      ? direct
      : planAxis(lib.fontAxis, height, h, coefficients);
    if (x && y) return lib.fontPlanes(width, data, layout, x, y, out) === 1;
  }
  let packed = direct;
  if (!identity) {
    const x = coefficients(width, w),
      y = coefficients(height, h);
    packed = new Float64Array(x.length + y.length);
    packed.set(x);
    packed.set(y, x.length);
  }
  return lib.fontSamples?.(width, data, layout, packed, out) === 1;
}
