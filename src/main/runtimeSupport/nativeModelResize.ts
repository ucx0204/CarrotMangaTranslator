import { nativeImage, type NativeImage, type Size } from "electron";
import { acquireRaster } from "./nativeRasterBinding";
import { rgbLayout, type TensorWindow } from "./nativeModelFrame";

export function fullTensor(frame: Size): TensorWindow {
  return {
    frame,
    crop: { width: frame.width, height: frame.height, x: 0, y: 0 },
  };
}

type Resize = NonNullable<
  NonNullable<ReturnType<typeof acquireRaster>>["resizeModelFrame"]
>;
const verified = new WeakMap<Resize, boolean>();

// A different host can use another filter or byte order. Check odd
// dimensions, a downscale and an upscale before the first frame.
function matchesHost(apply: Resize) {
  const w = 8,
    h = 2,
    width = 7,
    height = 3;
  const rgb = Buffer.allocUnsafe(w * h * 3),
    bgra = Buffer.alloc(w * h * 4, 255);
  for (let i = 0; i < rgb.length; i++) {
    const value = (i * 47 + (i >> 2) * 13) & 255;
    rgb[i] = value;
    bgra[Math.floor(i / 3) * 4 + 2 - (i % 3)] = value;
  }
  const out = Buffer.allocUnsafe(width * height * 4);
  if (apply(w, rgb, Uint32Array.of(0, 0, w, h, width, 4), out) !== 1)
    return false;
  try {
    const host = nativeImage.createFromBitmap(bgra, { width: w, height: h });
    return out.equals(
      host.resize({ width, height, quality: "best" }).toBitmap(),
    );
  } catch (_error) {
    // error-policy-allow: A missing image codec keeps the normal host path.
    return false;
  }
}

function resizer() {
  if (process.platform !== "win32" || process.arch !== "x64") return;
  const apply = acquireRaster()?.resizeModelFrame;
  if (!apply) return;
  let ok = verified.get(apply);
  if (ok === undefined) {
    ok = matchesHost(apply);
    verified.set(apply, ok);
  }
  if (ok) return apply;
}
function supported(s: Size, t: Size) {
  if (s.width === t.width && s.height === t.height) return false;
  return (
    [s.width, s.height, t.width, t.height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 8192,
    ) &&
    s.width >= 8 &&
    s.width * 3 <= 4 * t.width &&
    s.height <= t.height * 6 &&
    Math.max(s.width * s.height, t.width * t.height) <= 16 * 1024 ** 2
  );
}

// The control worker accepts a single plane only for exact grayscale.
// Declined colours use the normal path, which inspects the resized pixels.
export function tryScaledReference(
  image: NativeImage,
  geometry: TensorWindow,
  channels: 1 | 3,
) {
  const apply = resizer();
  if (!apply || typeof image.getSize !== "function") return;
  const size = image.getSize(),
    { frame, crop } = geometry;
  if (!supported(size, crop)) return;
  const layout = rgbLayout(geometry);
  if (!layout) return;
  const factors = image.getScaleFactors?.();
  if (factors?.length !== 1 || factors[0] !== 1) return;
  const input = image.toBitmap();
  if (input.length !== 4 * size.width * size.height) return;
  const plan = Uint32Array.of(...layout, frame.width, channels);
  const out = Buffer.allocUnsafe(frame.width * frame.height * channels);
  if (apply(size.width, input, plan, out) === 1) return out;
}

export function tryScaledOutput(
  input: Buffer,
  geometry: TensorWindow,
  target: Size,
) {
  const apply = resizer();
  const { frame, crop } = geometry;
  if (!apply || !supported(crop, target)) return;
  const layout = rgbLayout(geometry);
  if (!layout || input.length !== 3 * frame.width * frame.height) return;
  const plan = Uint32Array.of(...layout, target.width, 4);
  const out = Buffer.allocUnsafe(target.width * target.height * 4);
  if (apply(frame.width, input, plan, out) === 1) return out;
}
