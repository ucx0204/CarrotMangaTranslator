import { tryPsdChannel } from "../runtimeSupport/nativePsd";
import zlib from "node:zlib";
import type { Layer, LayerRawDataChannel, PixelData } from "ag-psd";

function prepareRed({ width, data }: PixelData, plane: Uint8Array) {
  const result = tryPsdChannel(width, data, 0, plane);
  if (result !== undefined) return result;
  let gray = true;
  for (let i = 0, at = 0; i < plane.length; i++, at += 4) {
    if (data[at + 3] !== 255) return 0;
    plane[i] = data[at];
    if (data[at] !== data[at + 1] || data[at] !== data[at + 2]) gray = false;
  }
  return gray ? 1 : 3;
}
function encodeRgb(
  { width, data }: PixelData,
  plane: Uint8Array,
  channels: number,
) {
  const red = zlib.deflateSync(plane);
  if (channels === 1) return [red, red, red];
  const encode = (offset: number) => {
    if (tryPsdChannel(width, data, offset, plane) !== 1)
      for (let i = 0, at = offset; i < plane.length; i++, at += 4)
        plane[i] = data[at];
    return zlib.deflateSync(plane);
  };
  return [red, encode(1), encode(2)];
}

/** RGB/8 PSD with no implicit background. Share one scratch plane and the
 * fully opaque alpha channel only within the current page. The writer still
 * owns the merged canvas, layer metadata, alpha trimming and all text. */
export function createPsdBackgroundEncoder() {
  let plane: Uint8Array | undefined;
  let alpha: Uint8Array | undefined;
  return (imageData: PixelData): Layer => {
    const { width, height, data } = imageData;
    const count = width * height;
    if (
      count < 16_384 ||
      data.BYTES_PER_ELEMENT !== 1 ||
      data.length !== count * 4
    )
      return { imageData };

    if (plane?.length !== count) {
      plane = new Uint8Array(count);
      alpha = undefined;
    }
    try {
      const channelsNeeded = prepareRed(imageData, plane);
      if (!channelsNeeded) return { imageData };
      const [red, green, blue] = encodeRgb(imageData, plane, channelsNeeded);
      alpha ??= zlib.deflateSync(plane.fill(255));
      // PSD ZIP without prediction is 2. Transparency (-1) precedes R, G and B.
      const channels: LayerRawDataChannel[] = [
        { id: -1, compression: 2, data: alpha },
        { id: 0, compression: 2, data: red },
        { id: 1, compression: 2, data: green },
        { id: 2, compression: 2, data: blue },
      ];
      return {
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        rawData: { colorMode: 3, bitsPerChannel: 8, large: false, channels },
      };
    } catch (_error) {
      // error-policy-allow: Discard partial ZIP data and let ag-psd encode the original pixels. Writer failures still propagate.
      return { imageData };
    }
  };
}
