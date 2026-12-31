import { tryFrameSwap } from "./nativeModelFrame";
import { nativeImage, type NativeImage } from "electron";
import { PNG } from "pngjs";
import {
  tryWritePagePng,
  tryWriteReferencePng,
  writeRgbaPng,
} from "./rasterPng";

let bgra: boolean | undefined;

export function usesBgra() {
  if (bgra !== undefined) return bgra;
  try {
    const probe = new PNG({ width: 1, height: 1 });
    probe.data.set([7, 11, 19, 255]);
    bgra = nativeImage
      .createFromBuffer(PNG.sync.write(probe))
      .toBitmap()
      .equals(Buffer.from([19, 11, 7, 255]));
    return bgra;
  } catch (_error) {
    // error-policy-allow: A failed channel-order probe requires the PNG path.
    return false;
  }
}

/** Electron preserves a source profile on every crop. Using its raw BGRA
 * buffer would drop that profile. Check one pixel once and use the original
 * PNG round trip whenever there is metadata or the probe is inconclusive. */
function plainColorProbe(source: NativeImage) {
  try {
    const png = source.crop({ x: 0, y: 0, width: 1, height: 1 }).toPNG();
    // PNG header, fixed 13-byte IHDR payload and CRC, then first chunk.
    if (
      png.length >= 45 &&
      png.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
      png.readUInt32BE(8) === 13 &&
      png.toString("ascii", 12, 16) === "IHDR" &&
      png.toString("ascii", 37, 41) === "IDAT"
    )
      return png;
  } catch (_error) {
    // error-policy-allow: Treat an unreadable profile as unknown and preserve Electron's PNG color conversion.
  }
}

export function plainCropColors(source: NativeImage) {
  return !!plainColorProbe(source);
}

/** Fresh page and retouch bitmaps are untagged. Arbitrary source images
 * must keep their profile and scale factors through Electron's PNG path. */
export async function encodePageBitmap(
  bitmap: Buffer,
  size: { width: number; height: number },
  failure: () => string,
) {
  const { width, height } = size;
  if (bitmap.length >= 65536 && usesBgra()) {
    const png = await tryWritePagePng(bitmap, width, height);
    if (png) return png;
  }
  const image = nativeImage.createFromBitmap(bitmap, { width, height });
  if (image.isEmpty()) throw new Error(failure());
  return image.toPNG();
}

function convertOpaquePixels(pixels: Buffer, grayOnly: boolean) {
  const native = tryFrameSwap(pixels, grayOnly);
  if (native !== undefined) return native;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] !== 255) return false;
    const blue = pixels[i];
    if (grayOnly && (blue !== pixels[i + 1] || blue !== pixels[i + 2]))
      return false;
    pixels[i] = pixels[i + 2];
    pixels[i + 2] = blue;
  }
  return true;
}

function readOpaquePixels(
  image: NativeImage,
  grayOnly: boolean,
): PNG | undefined {
  const scales = image.getScaleFactors?.();
  if (scales?.length !== 1 || scales[0] !== 1 || !usesBgra()) return;
  const probe = plainColorProbe(image);
  if (!probe) return;
  const { width, height } = image.getSize();
  // toBitmap returns a copy, so both channel swaps and later edits are local.
  const pixels = image.toBitmap();
  if (!pixels.length || pixels.length !== width * height * 4) return;
  if (!convertOpaquePixels(pixels, grayOnly)) return;
  // Keep the same plain PNG metadata without allocating a new PNG encoder.
  const png = PNG.sync.read(probe);
  png.width = width;
  png.height = height;
  png.data = pixels;
  return png;
}

/** Optional shortcut for a single untagged, fully opaque representation. */
export function tryReadOpaqueImagePng(
  image: NativeImage,
  mode: "rgba" | "gray" = "rgba",
): PNG | undefined {
  try {
    return readOpaquePixels(image, mode === "gray");
  } catch (_error) {
    // error-policy-allow: An unsupported bitmap still has the standard PNG path below. Its errors propagate.
  }
}

/** Return editable RGBA pixels, preserving Electron's PNG conversion for
 * premultiplied alpha, alternate representations and unknown bitmap formats. */
export function readNativeImagePng(image: NativeImage): PNG {
  return tryReadOpaqueImagePng(image) ?? PNG.sync.read(image.toPNG());
}

/** Only a fully opaque untagged page can skip Electron's conversion of
 * straight PNG channels to its premultiplied bitmap. Keep input data intact. */
export function nativeBitmapFromPng(
  image: Pick<PNG, "width" | "height" | "data"> & { gamma?: number },
): Buffer {
  const { data, width, height } = image;
  if (
    !image.gamma &&
    data.length &&
    data.length === width * height * 4 &&
    usesBgra()
  ) {
    const pixels = Buffer.from(data);
    if (convertOpaquePixels(pixels, false)) return pixels;
  }
  const png = Object.assign(new PNG(), image);
  return nativeImage.createFromBuffer(writeRgbaPng(png)).toBitmap();
}

// Padding creates a fresh bitmap without the input profile. Never use this
// shortcut for untouched source images or representations with a profile.
export function tryEncodePaddedReference(
  pixels: Buffer,
  size: { width: number; height: number },
  crop: { x: number; y: number; width: number; height: number },
) {
  if (usesBgra()) return tryWriteReferencePng(pixels, size, crop);
}
