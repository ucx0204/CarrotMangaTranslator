import type { PixelData } from "ag-psd";
import { rasterStage } from "./nativeRaster";
import { readColorRows } from "./rasterPng";

type Size = { width: number; height: number };

function colorBytes(data: PixelData["data"]) {
  if (data.BYTES_PER_ELEMENT !== 1) return;
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function tryPsdChannel(
  width: number,
  data: PixelData["data"],
  offset: number,
  plane: Uint8Array,
) {
  const bytes = colorBytes(data);
  if (!bytes) return;
  return rasterStage("psdChannel")?.(
    width,
    bytes,
    Uint8Array.of(offset),
    plane,
  );
}

function readFrame(
  width: number,
  data: Uint8Array,
  rows: boolean,
  extent: Uint32Array,
) {
  return rows
    ? rasterStage("psdDecode")?.(width, data, extent)
    : rasterStage("psdFrame")?.(width, data, extent);
}
function crop({ width, height }: Size, data: Uint8Array, rows: boolean) {
  const extent = new Uint32Array(4);
  const code = readFrame(width, data, rows, extent);
  if (code === 0) return null;
  if (code !== 1 && code !== 2) return;
  const [left, top, w, h] = extent;
  if (!w || !h || left + w > width || top + h > height) return;
  const bytes = new Uint8Array(w * h * 4);
  const ok = rows
    ? rasterStage("psdCrop")?.(width, data, extent, bytes)
    : rasterStage("windowCrop")?.(
        width,
        data,
        Uint32Array.of(left, top, w, h, 4),
        bytes,
      );
  if (ok === 1)
    return {
      left,
      top,
      hasTransparentPixel: code === 1,
      imageData: { width: w, height: h, data: bytes },
    };
}

export function tryPsdCrop(image: PixelData) {
  const data = colorBytes(image.data);
  if (
    !data ||
    data.length < 16384 ||
    data.length !== image.width * image.height * 4
  )
    return;
  return crop(image, data, false);
}

export function tryPsdCapture(bytes: Buffer, page: Size) {
  if (
    bytes.length < 33 ||
    bytes[25] !== 6 ||
    page.width * page.height < 4096 ||
    page.width !== bytes.readUInt32BE(16) ||
    page.height !== bytes.readUInt32BE(20) ||
    !rasterStage("psdDecode") ||
    !rasterStage("psdCrop")
  )
    return;
  const decoded = readColorRows(bytes);
  if (decoded?.bpp !== 4) return;
  return crop(page, decoded.rows, true);
}
