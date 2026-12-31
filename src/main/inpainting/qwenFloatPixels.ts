import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";
import {
  tryPriorTensors,
  tryPriorCrop,
  tryJacketChannels,
  tryJacketLines,
} from "../runtimeSupport/nativeModelFrame";

type Size = { width: number; height: number };
export type ArtworkFrame = Size & { bitmap: Uint8Array };
export const substrateSide = 512;
const side = substrateSide,
  area = side * side;

// The utility process owns all padded tensors. Leave only compact, already
// resized pixels on the wire in either direction.
function reflected(value: number, length: number) {
  if (length === 1) return 0;
  const period = 2 * (length - 1);
  const offset = ((value % period) + period) % period;
  return Math.min(offset, period - offset);
}

function fillTensors(
  frame: ArtworkFrame,
  channels: Float32Array,
  holes: Float32Array,
) {
  const { bitmap, width, height } = frame;
  if (tryPriorTensors(width, bitmap, channels, holes)) return;
  const extendEdge = isWideEdgeMask(bitmap, frame);
  const left = (side - width) >> 1,
    top = (side - height) >> 1;
  for (let y = 0; y < side; y++) {
    // Repeating a masthead across a narrow missing strip confuses the prior.
    const row =
      (extendEdge
        ? Math.max(0, Math.min(height - 1, y - top))
        : reflected(y - top, height)) * width;
    for (let x = 0; x < side; x++) {
      const src = (row + reflected(x - left, width)) * 4;
      const dst = y * side + x;
      channels[dst] = bitmap[src + 2] / 255;
      channels[area + dst] = bitmap[src + 1] / 255;
      channels[2 * area + dst] = bitmap[src] / 255;
      holes[dst] = Number(bitmap[src + 3] > 8);
    }
  }
}

function isWideEdgeMask(
  ink: Uint8Array,
  size: { width: number; height: number },
) {
  if (size.width < 3 * size.height) return false;
  let left = size.width,
    right = -1,
    top = size.height,
    bottom = -1;
  for (let i = 0; i < size.width * size.height; i++) {
    if (ink[i * 4 + 3] <= 8) continue;
    const x = i % size.width,
      y = Math.floor(i / size.width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return (
    right - left > 0.5 * size.width &&
    ((top > size.height * 0.5 && bottom >= 0.88 * size.height) ||
      (top <= size.height * 0.12 && bottom < 0.5 * size.height))
  );
}

export function priorTensors(frame: ArtworkFrame) {
  const channels = new Float32Array(3 * area),
    holes = new Float32Array(area);
  fillTensors(frame, channels, holes);
  return [
    { name: "image", data: channels, dims: [1, 3, side, side] },
    { name: "mask", data: holes, dims: [1, 1, side, side] },
  ];
}

function byte(value: number) {
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

export function priorBitmap(
  data: Float32Array,
  dims: readonly number[],
  { width, height }: Size,
) {
  if (dims.join(",") !== "1,3,512,512" || data.length !== 3 * area)
    throw new Error("Qwen 바탕 복원의 출력 크기가 올바르지 않습니다.");
  const out = new Uint8Array(width * height * 4);
  if (tryPriorCrop(width, data, out)) return out;
  if (!data.every(Number.isFinite))
    throw new Error("Qwen 바탕 복원의 출력값이 올바르지 않습니다.");
  const left = (side - width) >> 1,
    top = (side - height) >> 1;
  for (let y = 0, i = 0; y < height; y++) {
    let at = (y + top) * side + left;
    for (let x = 0; x < width; x++, at++, i += 4) {
      out[i] = byte(data[2 * area + at]);
      out[i + 1] = byte(data[area + at]);
      out[i + 2] = byte(data[at]);
      out[i + 3] = 255;
    }
  }
  return out;
}

export function jacketTensor({
  bitmap: raster,
  width: w,
  height: h,
}: ArtworkFrame) {
  const data = new Float32Array(3 * w * h);
  if (!tryJacketChannels(w, raster, data)) {
    const gray = raster.length === w * h;
    const mean = [0.485, 0.456, 0.406],
      deviation = [0.229, 0.224, 0.225];
    for (let c = 0; c < 3; c++)
      for (let i = 0; i < w * h; i++)
        data[c * w * h + i] =
          (raster[gray ? i : i * 4 + c] / 255 - mean[c]) / deviation[c];
  }
  return [{ data, dims: [1, 3, h, w] }];
}

export function jacketLines(
  data: Float32Array,
  dims: readonly number[],
  target: Size,
) {
  if (
    dims.length !== 4 ||
    dims[0] !== 1 ||
    dims[1] !== 1 ||
    dims[2] * dims[3] !== data.length
  )
    throw new Error("Qwen 표지 잔여 글자 검증 맵을 읽을 수 없습니다.");
  return (
    tryJacketLines(dims[3], data, target) ??
    printedLines(data, dims[3], dims[2], target.width, target.height)
  );
}

function printedLines(
  probabilities: Float32Array,
  w: number,
  h: number,
  width: number,
  height: number,
): PixelRect[] {
  const mask = Uint8Array.from(probabilities, (p) => Number(p > 0.15));
  const out: PixelRect[] = [];
  for (const component of maskComponents(mask, w, h, 12)) {
    const b = component.rect;
    let score = 0;
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++)
        score +=
          Number(Boolean(component.data[y * b.w + x])) *
          probabilities[(b.y + y) * w + b.x + x];
    if (score / component.area < 0.6) continue;
    const margin = (0.7 * component.area) / (b.w + b.h);
    const left = Math.max(0, Math.floor(((b.x - margin) * width) / w)),
      top = Math.max(0, Math.floor(((b.y - margin) * height) / h));
    const right = Math.min(
        width,
        Math.ceil(((b.x + b.w + margin) * width) / w),
      ),
      bottom = Math.min(height, Math.ceil(((b.y + b.h + margin) * height) / h));
    if (Math.min(right - left, bottom - top) >= 3)
      out.push({ x: left, y: top, w: right - left, h: bottom - top });
  }
  return out;
}
