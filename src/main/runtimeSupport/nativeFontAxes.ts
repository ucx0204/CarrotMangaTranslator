import type { acquireRaster } from "./nativeRasterBinding";

type Runtime = NonNullable<ReturnType<typeof acquireRaster>>;
export type Coefficients = (
  input: number,
  output: number,
  scratch?: Float64Array,
) => Float64Array;

// Cache only dimension-dependent weights, never a page or model output.
// Each worker has a fixed byte budget, including the two span headers.
const filters = new Map<number, Float64Array>();
const direct = Float64Array.of(0);
const capacity = 4096;
const maxBytes = 2 * 1024 * 1024;
// Budget for three 32 KiB work arrays within the same 2 MiB cap.
let bytes =
  direct.byteLength + 4 + 3 * capacity * Float64Array.BYTES_PER_ELEMENT;
let scratch:
  | {
      raw: Float64Array;
      columns: Float64Array;
      rows: Float64Array;
      target: Uint32Array;
    }
  | undefined;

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

// Both callers consume their pair synchronously before another window.
// Cached filters own their storage. Transient plans use separate slots
// so preparing the rows cannot overwrite the current columns.
export function planAxis(
  build: NonNullable<Runtime["fontAxis"]>,
  input: number,
  output: number,
  coefficients: Coefficients,
  slot: "columns" | "rows",
) {
  if (!Number.isSafeInteger(output) || output < 1 || output > 224) return;
  const key = input * 256 + output;
  const hit = filters.get(key);
  if (hit) {
    filters.delete(key);
    filters.set(key, hit);
    return hit;
  }
  scratch ??= {
    raw: new Float64Array(capacity),
    columns: new Float64Array(capacity),
    rows: new Float64Array(capacity),
    target: new Uint32Array(1),
  };
  const taps = coefficients(input, output, scratch.raw);
  const size = taps.length + 2 * output;
  const cache = output === 224 && input <= output;
  const storage =
    cache || size > capacity
      ? new Float64Array(size)
      : scratch[slot].subarray(0, size);
  scratch.target[0] = output;
  const count = build(input, scratch.target, taps, storage);
  if (!count || count > storage.length) return;
  const axis = storage.subarray(0, count);
  // The long side always maps to 224. Short-side dimensions vary with
  // aspect ratio and would evict the common upscales almost immediately.
  if (cache) remember(key, axis);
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
      : planAxis(lib.fontAxis, width, w, coefficients, "columns");
    const y = identity
      ? direct
      : planAxis(lib.fontAxis, height, h, coefficients, "rows");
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
