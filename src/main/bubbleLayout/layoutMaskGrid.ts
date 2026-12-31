import {
  tryLayoutMask,
  tryClipLogits,
} from "../runtimeSupport/nativeLayoutMask";
import { KOHARU_LAYOUT_MASK_SIZE } from "./constants";
import type { KoharuInstanceMask, ComicDetectionBox } from "./contracts";
export type KoharuTensorLike = {
  data: ArrayLike<number | bigint>;
  dims?: readonly number[];
  type?: string;
};

export function clipLetteringMask(
  mask: KoharuInstanceMask,
  box: ComicDetectionBox,
  page: { width: number; height: number },
) {
  const width = box[2] - box[0],
    height = box[3] - box[1];
  const reach = Math.max(
    1,
    Math.min(127, Math.round((6 * Math.max(page.width, page.height)) / 1024)),
  );
  const across = height >= width ? reach : height;
  const down = height >= width ? width : reach;
  const x1 = ((box[0] - across) * mask.width) / page.width;
  const x2 = ((box[2] + across) * mask.width) / page.width;
  const y1 = ((box[1] - down) * mask.height) / page.height;
  const y2 = ((box[3] + down) * mask.height) / page.height;
  // Only these half-open rows can retain a positive logit. Keep the
  // negative halo everywhere else for later mask interpolation.
  const offset = (y: number) =>
    Math.min(mask.height, Math.max(0, Math.ceil(y - 0.5))) * mask.width;
  const span = { first: offset(y1), end: offset(y2) };
  if (tryClipLogits(mask, [x1, y1, x2, y2])) return span;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (y + 0.5 < y1 || y + 0.5 >= y2 || x + 0.5 < x1 || x + 0.5 >= x2) {
        const i = y * mask.width + x;
        mask.logits[i] = Math.min(mask.logits[i], -1);
      }
    }
  }
  return span;
}

export function copyInstanceMask(
  masks: KoharuTensorLike,
  index: number,
  imageSize: { width: number; height: number },
): KoharuInstanceMask {
  const size = KOHARU_LAYOUT_MASK_SIZE;
  const scale = size / Math.max(imageSize.width, imageSize.height);
  const extentX = imageSize.width * scale,
    extentY = imageSize.height * scale;
  const width = Math.max(1, Math.round(extentX)),
    height = Math.max(1, Math.round(extentY));
  const offset = index * size * size;
  const logits = new Float32Array(width * height);
  if (tryLayoutMask(masks.data, offset, size, extentX, extentY, logits))
    return { logits, width, height };
  // Consumers work in a page-normalized grid. Remove letterbox padding and
  // align cell centres when the page ends between two native mask columns.
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, ((y + 0.5) * extentY) / height - 0.5);
    const top = Math.floor(sy),
      bottom = Math.min(size - 1, top + 1);
    const fy = sy - top;
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, ((x + 0.5) * extentX) / width - 0.5);
      const left = Math.floor(sx),
        right = Math.min(size - 1, left + 1);
      const fx = sx - left;
      const row = offset + top * size,
        next = offset + bottom * size;
      const value =
        (Number(masks.data[row + left]) * (1 - fx) +
          Number(masks.data[row + right]) * fx) *
          (1 - fy) +
        (Number(masks.data[next + left]) * (1 - fx) +
          Number(masks.data[next + right]) * fx) *
          fy;
      if (!Number.isFinite(value))
        throw new Error(
          "KoharuLayout masks 출력에 유한하지 않은 값이 있습니다.",
        );
      logits[y * width + x] = value;
    }
  }
  return { logits, width, height };
}
