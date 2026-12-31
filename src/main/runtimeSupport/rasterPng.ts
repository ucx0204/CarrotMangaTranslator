import { constants, crc32, deflate, deflateSync, inflateSync } from "node:zlib";
import { promisify } from "node:util";
import { PNG, type Metadata, type PNGWithMetadata } from "pngjs";
import {
  rasterStage,
  filterRgbaScanlines,
  transformMaskScanlines,
  unfilterColorScanlines,
} from "./nativeRaster";

// Only untagged 8-bit noninterlaced layouts go through the native filters.
// The exact header includes the first IDAT length and type. Data starts at 41.
const signature = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const end = Buffer.from("0000000049454e44ae426082", "hex");
const fixedBytes = 41 + 4 + end.length;

function header(
  width: number,
  height: number,
  length: number,
  colorType: 0 | 2 | 6 = 0,
) {
  const bytes = Buffer.alloc(41);
  signature.copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = colorType;
  bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
  bytes.writeUInt32BE(length, 33);
  bytes.write("IDAT", 37, "ascii");
  return bytes;
}

export function tryWriteMaskPng(
  mask: Uint8Array,
  width: number,
  height: number,
  level: number,
) {
  if (
    !Number.isSafeInteger(height) ||
    height < 1 ||
    width * height !== mask.length
  )
    return;
  const rows = transformMaskScanlines(mask.length, width, mask, "filter");
  if (!rows) return;
  return encodeRows(rows, width, height, level, 0);
}

// The fast path accepts only the untagged 8-bit straight RGBA layout.
// Keep gAMA metadata and all fallback behavior with the original encoder.
export function writeRgbaPng(image: PNG, level = 9) {
  const { data, width, height } = image;
  if (
    !image.gamma &&
    Number.isSafeInteger(height) &&
    height > 0 &&
    width * height * 4 === data.length
  ) {
    const rows = filterRgbaScanlines(data, width);
    if (rows) return encodeRows(rows, width, height, level, 6);
  }
  return PNG.sync.write(image, { deflateLevel: level });
}

/** Preview-only grayscale PNG. Preserve every gray level, including near-white halftones. */
export function tryWriteGrayPreview(image: PNG) {
  const { width, height, data } = image;
  if (
    image.gamma ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height * 4 !== data.length
  )
    return;
  const rows = grayPreviewRows(width, height, data);
  if (rows) return encodeRows(rows, width, height, 1, 0);
}

function grayPreviewRows(width: number, height: number, data: Buffer) {
  const rows = new Uint8Array((width + 1) * height);
  if (data.length >= 4096) {
    const status = rasterStage("previewGray")?.(width, data, rows);
    if (status === 0) return;
    if (status === 1) return rows;
  }
  let pixel = 0;
  for (let y = 0; y < height; y++) {
    const start = (width + 1) * y + 1;
    for (let x = 0; x < width; x++, pixel += 4) {
      const value = data[pixel];
      if (
        data[pixel + 3] !== 255 ||
        value !== data[pixel + 1] ||
        value !== data[pixel + 2]
      )
        return;
      rows[start + x] = value;
    }
  }
  return rows;
}

// For an opaque white page pngjs chooses Sub for the first row (None
// ties for a single pixel), then Up. Every remaining channel delta is zero.
export function writeWhiteRgbaPng(width: number, height: number) {
  const stride = width * 4 + 1;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    stride * height > 0x7fffffff
  )
    throw new RangeError("Invalid white PNG dimensions");
  const rows = new Uint8Array(stride * height);
  rows[0] = width === 1 ? 0 : 1;
  rows.fill(255, 1, 5);
  for (let offset = stride; offset < rows.length; offset += stride)
    rows[offset] = 2;
  return encodeRows(rows, width, height, 9, 6);
}

export function encodeRows(
  rows: Uint8Array,
  width: number,
  height: number,
  level: number,
  colorType: 0 | 2 | 6,
) {
  const encoded = deflateSync(rows, {
    level,
    strategy: constants.Z_RLE,
    chunkSize: 32 * 1024,
  });
  return wrapData(encoded, width, height, colorType);
}

function wrapData(
  encoded: Buffer,
  width: number,
  height: number,
  colorType: 0 | 2 | 6,
) {
  const out = Buffer.alloc(fixedBytes + encoded.length);
  header(width, height, encoded.length, colorType).copy(out);
  const tail = 41 + encoded.length;
  encoded.copy(out, 41);
  out.writeUInt32BE(crc32(out.subarray(37, tail)), tail);
  end.copy(out, tail + 4);
  return out;
}

const compress = promisify(deflate);
function pageShape(width: number, height: number, bytes: number) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    bytes >= 65536 &&
    bytes <= 128 * 1024 * 1024 &&
    bytes === width * height * 4
  );
}

// An edited page has no PNG metadata or palette. Keep this encoder separate
// from masks, straight RGBA and the bytes sent as conditioning to a model.
// Deflate runs off the main thread, reading only private scanline data.
export async function tryWritePagePng(
  bitmap: Buffer,
  width: number,
  height: number,
) {
  if (!pageShape(width, height, bitmap.length)) return;
  const channels = rasterStage("pageChannels")?.(width, bitmap);
  if (channels !== 1 && channels !== 3) return;
  const rows = new Uint8Array((width * channels + 1) * height);
  if (rasterStage("pageScanlines")?.(width, bitmap, rows) !== channels) return;
  const mono = channels === 1;
  const encoded = await compress(rows, {
    level: mono ? 1 : 3,
    strategy: mono ? constants.Z_RLE : constants.Z_DEFAULT_STRATEGY,
    chunkSize: 128 * 1024,
  });
  return wrapData(encoded, width, height, mono ? 0 : 2);
}

export function tryReadMaskPng(bytes: Buffer, width: number, height: number) {
  const length = bytes.length - fixedBytes;
  if (
    length < 1 ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 0x7fffffff ||
    height > 0x7fffffff
  )
    return;
  const tail = length + 41;
  if (
    !bytes.subarray(0, 41).equals(header(width, height, length)) ||
    !bytes.subarray(tail + 4).equals(end) ||
    bytes.readUInt32BE(tail) !== crc32(bytes.subarray(37, tail))
  )
    return;
  return transformMaskScanlines(
    width * height,
    width,
    () =>
      inflateSync(bytes.subarray(41, tail), {
        maxOutputLength: (width + 1) * height,
      }),
    "unfilter",
  );
}

function inflateColorRows(bytes: Buffer, maxOutputLength: number) {
  const chunks: Buffer[] = [];
  const last = bytes.length - end.length;
  // Electron splits large RGB images across IDAT chunks. Bound the list
  // and verify each CRC before inflation. Ancillary chunks go to pngjs.
  for (let offset = 33; offset < last;) {
    if (
      offset + 12 > last ||
      bytes.readUInt32BE(offset + 4) !== 0x49444154 ||
      chunks.length >= 4096
    )
      return;
    const start = offset + 8;
    const tail = start + bytes.readUInt32BE(offset);
    if (
      tail + 4 > last ||
      bytes.readUInt32BE(tail) !== crc32(bytes.subarray(offset + 4, tail))
    )
      throw new Error("Invalid PNG image-data chunk or CRC.");
    chunks.push(bytes.subarray(start, tail));
    offset = tail + 4;
  }
  const data = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  // Once IDAT is recognized, corruption is terminal. A permissive fallback
  // may otherwise treat failed or partial inflation as complete pixel rows.
  // Inflation otherwise makes hundreds of small buffers and then copies
  // them into a second full page. A spare byte avoids a new chunk on an
  // exact boundary. Keep the hard size check for malformed streams.
  const chunkSize = Math.max(
    64,
    Math.min(maxOutputLength + 1, 16 * 1024 * 1024, data.length * 1024),
  );
  const rows = inflateSync(data, { maxOutputLength, chunkSize });
  if (rows.length !== maxOutputLength) {
    throw new Error("Incomplete PNG image data.");
  }
  return rows;
}

function predictColorByte(
  filter: number,
  left: number,
  up: number,
  diagonal: number,
) {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  // Paeth predictor. Preserve tie priority of left, then up, then diagonal.
  const a = Math.abs(up - diagonal),
    b = Math.abs(left - diagonal);
  const c = Math.abs(left + up - diagonal * 2);
  return a <= b && a <= c ? left : b <= c ? up : diagonal;
}

function unfilterRow(rows: Buffer, start: number, stride: number, bpp: number) {
  const filter = rows[start];
  if (filter === 0) return;
  if (filter > 4) throw new Error("Invalid PNG filter.");
  for (let i = start + 1; i < start + stride; i++) {
    const left = i > start + bpp ? rows[i - bpp] : 0;
    const up = start ? rows[i - stride] : 0;
    const diagonal = start && i > start + bpp ? rows[i - stride - bpp] : 0;
    rows[i] += predictColorByte(filter, left, up, diagonal);
  }
}

// The optional kernel can decline small images or be absent. Reuse the
// already-validated private rows without inflating the original a second time.
function unfilterPortable(rows: Buffer, width: number, bpp: 1 | 3 | 4) {
  const stride = width * bpp + 1;
  const data = Buffer.alloc((rows.length / stride) * width * 4);
  let dest = 0;
  for (let start = 0; start < rows.length; start += stride) {
    unfilterRow(rows, start, stride, bpp);
    if (bpp === 4) {
      rows.copy(data, dest, start + 1, start + stride);
      dest += width * 4;
    } else {
      for (let i = start + 1; i < start + stride; i += bpp) {
        data[dest++] = rows[i];
        data[dest++] = rows[i + (bpp === 1 ? 0 : 1)];
        data[dest++] = rows[i + bpp - 1];
        data[dest++] = 255;
      }
    }
  }
  return data;
}

function colorRowsLength(width: number, height: number, bpp: number) {
  const length = (width * bpp + 1) * height;
  if (!width || !height || Math.max(width * height * 4, length) > 0x7fffffff)
    throw new Error("Invalid PNG dimensions.");
  return length;
}

function channels(type: 0 | 2 | 6) {
  return type === 0 ? 1 : type === 2 ? 3 : 4;
}
function readGrayRows(rows: Buffer, width: number, height: number) {
  const decode = rasterStage("grayRgba");
  if (!decode) return;
  const data = Buffer.alloc(width * height * 4);
  return decode(width, rows, data) === 1 ? data : undefined;
}

export function readColorRows(bytes: Buffer) {
  if (bytes.length <= fixedBytes || !(bytes.buffer instanceof ArrayBuffer))
    return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  if (
    (colorType !== 0 && colorType !== 2 && colorType !== 6) ||
    !bytes
      .subarray(0, 41)
      .equals(header(width, height, bytes.readUInt32BE(33), colorType)) ||
    !bytes.subarray(-end.length).equals(end)
  )
    return;
  const bpp = channels(colorType);
  const rows = inflateColorRows(bytes, colorRowsLength(width, height, bpp));
  if (!rows) return;
  return { width, height, colorType, bpp, rows } as const;
}

/** Preserve the synchronous pngjs result including invisible straight RGB. */
export function readRgbaPng(bytes: Buffer): PNGWithMetadata {
  const parsed = readColorRows(bytes);
  if (!parsed) return PNG.sync.read(bytes);
  const { width, height, colorType, bpp, rows } = parsed;
  const data =
    (bpp === 1
      ? readGrayRows(rows, width, height)
      : unfilterColorScanlines(width, height, bpp, () => rows)) ??
    unfilterPortable(rows, width, bpp);
  // pngjs types include stream methods, but sync.read returns plain metadata.
  const image = {
    width,
    height,
    depth: 8,
    interlace: false,
    palette: false,
    color: bpp !== 1,
    alpha: bpp === 4,
    bpp,
    colorType,
    data,
    gamma: 0,
  } satisfies Metadata & Pick<PNG, "data" | "gamma">;
  return image as PNGWithMetadata;
}

/** Opaque RGB references for the local editor. These are transient files,
 * so favour compression latency over archive size. */
export function tryWriteReferencePng(
  pixels: Buffer,
  size: { width: number; height: number },
  crop: { x: number; y: number; width: number; height: number },
) {
  const { width, height } = size;
  const draw = rasterStage("referenceRows");
  if (
    !draw ||
    !pageShape(width, height, width * height * 4) ||
    width * height > 1024 * 1024
  )
    return;
  const plan = Uint32Array.of(crop.x, crop.y, crop.width, crop.height);
  if (
    plan[0] !== crop.x ||
    plan[1] !== crop.y ||
    plan[2] !== crop.width ||
    plan[3] !== crop.height
  )
    return;
  const rows = Buffer.allocUnsafe((width * 3 + 1) * height);
  if (draw(width, pixels, plan, rows) !== 1) return;
  const data = deflateSync(rows, { level: 1, chunkSize: 64 * 1024 });
  return wrapData(data, width, height, 2);
}
