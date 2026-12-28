import { verticalStripRevision } from "../shared/verticalStrip";
import {
  probeImageBuffer,
  probeImageFile,
  type ImageHeaderMetadata,
} from "./libraryStore/imageHeaderProbe";

/** Electron decodes the JPEG storage axes. The page record and the OCR
 * reader use EXIF display axes. Never change the original file or snapshot. */
export async function orientStripImage(
  image: Electron.NativeImage,
  path: string,
  nativeImage: typeof Electron.nativeImage,
  bytes?: Buffer,
  signal?: AbortSignal,
) {
  if (!/\.jpe?g$/i.test(path) || image.isEmpty()) return image;
  const { width, height } = image.getSize();
  if (!verticalStripRevision(Math.min(width, height), Math.max(width, height)))
    return image;
  const info = bytes
    ? probeImageBuffer(bytes, path)
    : await probeImageFile(path, path, undefined, signal);
  const { orientation } = info;
  if (orientation === 1 || !verticalStripRevision(info.width, info.height))
    return image;
  if (info.encodedWidth !== width || info.encodedHeight !== height)
    return image;
  signal?.throwIfAborted();
  return nativeImage.createFromBitmap(orientBitmap(image, info, signal), {
    width: info.width,
    height: info.height,
  });
}

function orientBitmap(
  image: Electron.NativeImage,
  info: ImageHeaderMetadata,
  signal?: AbortSignal,
) {
  const { encodedWidth: width, encodedHeight: height, orientation } = info;
  const output = Buffer.alloc(info.pixelCount * 4);
  const dest = new Uint32Array(
    output.buffer,
    output.byteOffset,
    info.pixelCount,
  );
  const rows = Math.max(1, Math.floor((1024 * 1024) / width));
  const swap = orientation >= 5;
  const flipX = [2, 3, 6, 7].includes(orientation);
  const flipY = [3, 4, 7, 8].includes(orientation);
  for (let start = 0; start < height; start += rows) {
    signal?.throwIfAborted();
    const count = Math.min(rows, height - start);
    const pixels = image
      .crop({ x: 0, y: start, width, height: count })
      .toBitmap();
    const src = new Uint32Array(
      pixels.buffer,
      pixels.byteOffset,
      count * width,
    );
    for (let row = 0; row < count; row++) {
      const y = start + row;
      for (let x = 0; x < width; x++) {
        const u = swap ? y : x;
        const v = swap ? x : y;
        const dx = flipX ? info.width - 1 - u : u;
        const dy = flipY ? info.height - 1 - v : v;
        dest[dy * info.width + dx] = src[row * width + x];
      }
    }
  }
  return output;
}
