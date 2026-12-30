import zlib from "node:zlib";
import type { Layer, LayerRawDataChannel, PixelData } from "ag-psd";

function encodeRgb(data: PixelData["data"], plane: Uint8Array) {
  let gray = true;
  for (let i = 0, at = 0; i < plane.length; i++, at += 4) {
    plane[i] = data[at];
    if (data[at] !== data[at + 1] || data[at] !== data[at + 2]) gray = false;
  }
  const red = zlib.deflateSync(plane);
  if (gray) return [red, red, red];
  const encode = (offset: number) => {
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
    for (let i = 3; i < data.length; i += 4)
      if (data[i] !== 255) return { imageData };

    if (plane?.length !== count) {
      plane = new Uint8Array(count);
      alpha = undefined;
    }
    try {
      const [red, green, blue] = encodeRgb(data, plane);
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
