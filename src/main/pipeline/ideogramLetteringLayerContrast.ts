import { nativeImage, type NativeImage } from "electron";
import { PNG } from "pngjs";
import { rasterStage } from "../runtimeSupport/nativeRaster";
import {
  plainCropColors,
  readNativeImagePng,
  usesBgra,
} from "../runtimeSupport/nativeImagePng";
import { border, grow } from "./ideogramLetteringPixels";

type Size = { width: number; height: number };
type Inset = { x: number; y: number; w: number; h: number };
type Decode = (bytes: Buffer) => PNG;
type Resize = NonNullable<ReturnType<typeof rasterStage<"inkResizeLayer">>>;
const verified = new WeakMap<Resize, boolean>();

function bitmap(image: NativeImage) {
  try {
    const scales = image.getScaleFactors?.();
    if (
      scales?.length !== 1 ||
      scales[0] !== 1 ||
      !usesBgra() ||
      !plainCropColors(image)
    )
      return;
    return image.toBitmap();
  } catch (_error) {
    // error-policy-allow: Unknown native formats keep the PNG path.
  }
}

/** Save the original paper even when the erasure changes the measured
 * edge. Only opaque bitmaps can combine the swap and padding directly. */
export function paddedReference(
  image: NativeImage,
  size: Size,
  frame: Inset,
  shared?: Buffer,
) {
  const pad = rasterStage("referencePad");
  const src = pad && bitmap(image);
  const { x, y, w, h } = frame;
  const padded = new PNG(size);
  if (pad && src && src.length === w * h * 4) {
    const layout = Uint32Array.of(x, y, w, h, Number(!!shared));
    const pixel = shared ? Buffer.from(shared) : Buffer.alloc(4);
    if (pad(size.width, src, layout, pixel, padded.data) === 1)
      return { padded, pixel };
  }
  // A rejected alpha bitmap already went through the single-scale opaque
  // check. Decode the PNG once without requesting another full bitmap.
  const pixels = src ? PNG.sync.read(image.toPNG()) : readNativeImagePng(image);
  flattenTransparency(pixels);
  const pixel = shared ?? Buffer.from([...border(pixels).paper, 255]);
  padded.data.fill(pixel);
  PNG.bitblt(pixels, padded, 0, 0, w, h, x, y);
  return { padded, pixel };
}

/** Temporary resize input only. Gamma-tagged layers need the PNG decoder. */
export function tryLayerBitmap({ width, height, data, gamma }: PNG) {
  const convert = rasterStage("layerBitmap");
  if (
    !convert ||
    gamma ||
    data.length !== width * height * 4 ||
    data.length > 64 * 1024 * 1024
  )
    return;
  const bitmap = Buffer.allocUnsafe(data.length);
  if (convert(width, data, bitmap) === 1) return bitmap;
}

// Shrink one axis and enlarge the other to check the host's two filter
// passes and alpha clamp. Probe once per binding.
function matchesHost(resize: Resize) {
  const sample = new PNG({ width: 17, height: 5 });
  for (let i = 0; i < sample.data.length; i++)
    sample.data[i] = (i * 47 + (i >> 3) * 13) & 255;
  const target = { width: 7, height: 7 };
  const out = Buffer.allocUnsafe(target.width * target.height * 4);
  if (
    resize(sample.width, sample.data, Uint32Array.of(target.width), out) !== 1
  )
    return false;
  const pixels = tryLayerBitmap(sample);
  if (!pixels) return false;
  try {
    const host = nativeImage.createFromBitmap(pixels, {
      width: sample.width,
      height: sample.height,
    });
    const scaled = host.resize({ ...target, quality: "best" });
    if (!bitmap(scaled)?.equals(out)) return false;
    // A direct layer also bypasses the PNG input conversion. Verify
    // partially transparent colours against that decoder on this host.
    const decoded = nativeImage.createFromBuffer(PNG.sync.write(sample));
    return bitmap(decoded)?.equals(pixels) === true;
  } catch (_error) {
    // error-policy-allow: Unknown host resize semantics keep nativeImage.
    return false;
  }
}

function surfaceResize() {
  const resize = rasterStage("inkResizeLayer");
  if (!resize) return;
  let ok = verified.get(resize);
  if (ok === undefined) {
    ok = matchesHost(resize);
    verified.set(resize, ok);
  }
  if (ok) return resize;
}

function supported({ width, height }: Size, target: Size) {
  return (
    [width, height, target.width, target.height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 8192,
    ) &&
    width >= 8 &&
    target.width >= 4 &&
    Math.max(width * height, target.width * target.height) <= 16 * 1024 ** 2
  );
}

// Reject unsuitable dimensions before inflation. The shared PNG reader
// still validates the full header, chunk order and CRCs after this check.
export function canResizeReference(bytes: Buffer, target: Size) {
  if (bytes[25] !== 2 || !rasterStage("inkFitReference")) return false;
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  return (
    (width !== target.width || height !== target.height) &&
    supported({ width, height }, target) &&
    width <= 6 * target.width &&
    height <= 6 * target.height &&
    !!surfaceResize()
  );
}

export function fitRgbRows(
  source: { rows: Uint8Array; width: number },
  target: Size,
  { x, y, w, h }: Inset,
  shared?: Buffer,
) {
  const layout = Uint32Array.of(x, y, w, h, target.width, Number(!!shared));
  const pixel = shared ? Buffer.from(shared) : Buffer.alloc(4);
  const padded = new PNG(target);
  const fit = rasterStage("inkFitReference");
  if (fit?.(source.width, source.rows, layout, pixel, padded.data) === 1)
    return { padded, pixel };
}

function resizedBitmap(layer: PNG, target: Size) {
  const resize = surfaceResize();
  const { width, height, data, gamma } = layer;
  if (
    !resize ||
    gamma ||
    data.length !== width * height * 4 ||
    !supported(layer, target) ||
    width > 8 * target.width ||
    height > 8 * target.height
  )
    return;
  const bitmap = Buffer.allocUnsafe(target.width * target.height * 4);
  if (resize(width, data, Uint32Array.of(target.width), bitmap) === 1)
    return bitmap;
}

// The PNG encoder can round a half step in either direction. Query this
// Electron host once for all 1 + ... + 256 valid (alpha, channel) pairs.
// Each channel covers the same set in a different order.
function straightColorProbe(read: Decode) {
  const size = { width: 257, height: 128 };
  const probe = Buffer.allocUnsafe(size.width * size.height * 4);
  let k = 0;
  for (let a = 0; a <= 255; a++) {
    for (let c = 0; c <= a; c++) {
      probe[k++] = c;
      probe[k++] = a - c;
      probe[k++] = c === a ? 0 : c + 1;
      probe[k++] = a;
    }
  }
  const sample = nativeImage.createFromBitmap(probe, size);
  const { data, gamma } = read(sample.toPNG());
  if (!gamma && data.length === probe.length) return data;
}
function straightColors(read: Decode) {
  const data = straightColorProbe(read);
  if (!data) return false;
  const table = new Uint8Array(65536);
  for (let a = 0; a <= 255; a++) {
    const start = 2 * a * (a + 1);
    for (let c = 0; c <= a; c++) {
      const i = start + 4 * c;
      const value = data[i + 2];
      if (
        data[i + 3] !== a ||
        data[i] !== data[start + 4 * (c === a ? 0 : c + 1) + 2] ||
        data[i + 1] !== data[start + 4 * (a - c) + 2] ||
        Math.abs(value * a - 255 * c) > a * 0.5
      )
        return false;
      table[256 * a + c] = value;
    }
  }
  return table[0] ? false : table;
}

export function createLayerReader(read: Decode) {
  let colors: Uint8Array | false | undefined;
  return (...source: [NativeImage] | [PNG, Size]) => {
    const convert = rasterStage("layerStraight");
    if (!convert || colors === false) return;
    const data =
      source.length === 1 ? bitmap(source[0]) : resizedBitmap(...source);
    if (!data) return;
    try {
      colors ??= straightColors(read);
    } catch (_error) {
      // error-policy-allow: Unsupported channel conversion uses the original PNG encoder.
      colors = false;
    }
    const { width, height } =
      source.length === 1 ? source[0].getSize() : source[1];
    if (
      colors &&
      data.length === width * height * 4 &&
      convert(width, colors, data) === 1
    )
      return Object.assign(new PNG(), { width, height, data });
  };
}

export function flattenTransparency(pixels: PNG) {
  if (rasterStage("flattenReference")?.(pixels.width, pixels.data) === 1)
    return;
  for (let i = 0; i < pixels.data.length; i += 4) {
    const a = pixels.data[i + 3];
    if (a === 255) continue;
    for (let j = 0; j < 3; j++)
      pixels.data[i + j] = Math.round(255 - a + (a * pixels.data[i + j]) / 255);
    pixels.data[i + 3] = 255;
  }
}

// The pale join between two strokes must not become the new stroke.
function openPaper(ink: Uint8Array, i: number, w: number) {
  const across = (step: number) =>
    Math.min(ink[i - step] ?? 0, ink[i + step] ?? 0);
  const valley = Math.max(across(1), across(w), across(w - 1), across(w + 1));
  return Math.min(1, Math.max(0, 1 - (valley - ink[i]) / 110));
}

// A white keyline and a black stroke average to opaque gray at page
// resolution. Recover the ink independently of the surrounding white.
export function restoreSmallInk(
  { width: w, height: h, data }: PNG,
  density: number,
) {
  if (
    rasterStage("tinyStrokes")?.(w, new Float64Array([density]), data) !==
    undefined
  )
    return;
  const ink = new Uint8Array(w * h);
  let mass = 0,
    core = 0;
  for (let i = 0; i < ink.length; i++) {
    const k = i * 4;
    if (data[k] !== data[k + 1] || data[k] !== data[k + 2]) return;
    ink[i] = Math.round(((255 - data[k]) * data[k + 3]) / 255);
    mass += ink[i];
    core += ink[i] * ink[i];
  }
  if (!mass) return;
  const strength = core / (255 * mass);
  if (strength >= 0.78) return;
  const ratio = (255 * density * ink.length) / mass;
  const gain =
    Math.min(
      0.85,
      Math.max(0.45, 2.1 * (0.8 - strength) + 0.42 * (ratio - 0.9)),
    ) * Math.min(1, (0.8 - strength) * 10);
  const rim = grow(ink, w, h, 2);
  for (let i = 0; i < ink.length; i++) {
    const k = 4 * i;
    const a = Math.min(255, Math.max(data[k + 3], Math.round(rim[i] * 1.85)));
    if (!a) continue;
    const v = ink[i] && Math.min(a, ink[i] * (1 + gain * openPaper(ink, i, w)));
    data[k] = data[k + 1] = data[k + 2] = Math.round(255 - (255 * v) / a);
    data[k + 3] = a;
  }
}

export function restoreContrast(pixels: PNG) {
  if (rasterStage("letterContrast")?.(pixels.width, pixels.data) === 1) return;
  for (let i = 3; i < pixels.data.length; i += 4) {
    const opacity = Math.round((pixels.data[i] - 127.5) * 1.3 + 127.5);
    pixels.data[i] = Math.min(255, Math.max(0, opacity));
    if (!pixels.data[i]) pixels.data.fill(0, i - 3, i);
  }
}
