import { readColorRows, encodeRows } from "./rasterPng";
import { rasterStage, filterRgbaScanlines } from "./nativeRaster";

// Qwen and Ideogram both expect interleaved, straight RGB. Decode directly
// into the native tensor backing store. Unknown PNG layouts stay with pngjs.
export function readReference(bytes: Buffer) {
  const unpack = rasterStage("tensorRgb");
  if (!unpack) return;
  const image = readColorRows(bytes);
  if (!image) return;
  const { width, height, rows, bpp } = image;
  const rgb = Buffer.allocUnsafe(width * height * 3);
  if (unpack(width, rows, Uint8Array.of(bpp), rgb) === 1)
    return { width, height, rgb };
}

export function writeResult(
  data: Buffer,
  width: number,
  height: number,
  channels: number,
) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height * channels !== data.length
  )
    return;
  if (channels === 4) {
    const rows = filterRgbaScanlines(data, width);
    if (rows) return encodeRows(rows, width, height, 9, 6);
    return;
  }
  const filter = rasterStage("rgbScanlines");
  if (channels !== 3 || !filter) return;
  const rows = Buffer.allocUnsafe(data.length + height);
  if (filter(width, data, rows) === 1)
    return encodeRows(rows, width, height, 9, 2);
}

/** The native API can supply an RGBA tensor even for an RGB request.
 * Reject transparency before discarding a channel, just like checkImage. */
export function opaqueRgb(bytes: Buffer, width: number, height: number) {
  const n = width * height;
  if (
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > 1024 ** 2 ||
    bytes.length !== 4 * n
  )
    return;
  const out = Buffer.allocUnsafe(n * 3);
  const status = rasterStage("opaqueTensor")?.(width, bytes, out);
  if (status === 1) return out;
  if (status === 0) return;
  for (let i = 0, j = 0; i < bytes.length; i += 4, j += 3) {
    if (bytes[i + 3] !== 255) return;
    out[j] = bytes[i];
    out[j + 1] = bytes[i + 1];
    out[j + 2] = bytes[i + 2];
  }
  return out;
}

export function tryTensorSwatch(bytes: Buffer, width: number) {
  const swatch = rasterStage("tensorSwatch");
  if (!swatch) return;
  const out = Buffer.allocUnsafe(bytes.length);
  if (swatch(width, bytes, out) === 1) return out;
}

export function readLetterPixels(input: Buffer, width: number, out: Buffer) {
  if (input.length * 4 !== out.length * 3)
    throw new Error("글자 생성 결과의 크기가 다릅니다.");
  if (rasterStage("tensorLetters")?.(width, input, out) === 1) return;
  for (let i = 0, j = 0; i < input.length; i += 3, j += 4) {
    out[j] = input[i];
    out[j + 1] = input[i + 1];
    out[j + 2] = input[i + 2];
    out[j + 3] = 255;
  }
}
