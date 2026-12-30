import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";

type Size = {
  width: number;
  height: number;
  stride: number;
  lines: number;
  resizedWidth: number;
  resizedHeight: number;
};

// Reuse the caller's tensor even on fallback. The portable conversion
// rewrites every channel, including the white part of the letterbox.
function validTensor(page: Uint8Array, output: Float32Array, size: Size) {
  const { width, height, stride, lines, resizedWidth, resizedHeight } = size;
  return (
    stride * lines >= 4096 &&
    resizedWidth <= stride &&
    resizedHeight <= lines &&
    page.length >= width * height * 4 &&
    output instanceof Float32Array &&
    output.length === stride * lines * 3 &&
    isPrivateView(output) &&
    separate(page, output)
  );
}
export function tryDetectorInput(
  page: Uint8Array,
  output: Float32Array,
  size: Size,
  checkpoint: () => void,
) {
  const { width, height, stride, lines, resizedWidth, resizedHeight } = size;
  const dimensions = [
    width,
    height,
    stride,
    lines,
    resizedWidth,
    resizedHeight,
  ];
  if (
    !dimensions.every((v) => Number.isSafeInteger(v) && v >= 1 && v <= 65535) ||
    !validTensor(page, output, size)
  )
    return false;
  const convert = acquireRaster()?.detectorInput;
  if (!convert) return false;
  const plan = Uint32Array.from(dimensions);
  for (let start = 0; start < lines; start += 128) {
    checkpoint();
    try {
      if (
        convert(
          page,
          width * height * 4,
          output,
          output.length,
          plan,
          plan.length,
          start,
          Math.min(start + 128, lines),
        ) !== 1
      )
        return false;
    } catch (error) {
      return disableRaster(error);
    }
  }
  checkpoint();
  return true;
}
