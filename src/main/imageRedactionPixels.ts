import { rasterStage } from "./runtimeSupport/nativeRaster";
import { assertSupportedRedactionSize } from "../shared/imageRedactionLimits";
import type { PixelRect, PageSize } from "../shared/region";
import type { ImageRedactionStroke } from "../shared/imageRedaction";
import { rasterizeImageRedaction as rasterizeMask } from "../shared/imageRedactionRaster";

/** Existing native adapter API; the pixel policy is shared with the manual editor. */
export function rasterizeImageRedaction(
  width: number,
  height: number,
  strokes: readonly ImageRedactionStroke[],
): Uint8Array {
  return rasterizeMask(width, height, strokes);
}

function assertRedactionCrop(
  source: PageSize,
  rect: PixelRect,
  size: PageSize,
) {
  assertSupportedRedactionSize(source);
  assertSupportedRedactionSize(size);
  if (
    ![rect.x, rect.y, rect.w, rect.h].every(Number.isSafeInteger) ||
    rect.w < 1 ||
    rect.h < 1 ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.w > source.width ||
    rect.y + rect.h > source.height
  )
    throw new Error("가리기 영역이 원본 이미지 범위를 벗어났습니다.");
}

/**
 * A target pixel samples a floor/ceil source footprint padded by 3px on
 * every side. Inverting that intersection sends a hidden source run [a,b)
 * to [floor((a-3)*scale), ceil((b+3)*scale)) relative to the crop origin.
 * Include hidden pixels just outside the crop as well as those inside it.
 */
export function projectImageRedactionCrop(
  pixels: Uint8Array | null,
  source: PageSize,
  rect: PixelRect,
  size: PageSize,
): Uint8Array | null {
  assertRedactionCrop(source, rect, size);
  if (pixels === null) return null;
  if (pixels.length !== source.width * source.height)
    throw new Error("가리기 이미지 크기가 다릅니다.");
  const projected = projectNative(pixels, source, rect, size);
  if (projected !== undefined) return projected;
  const left = Math.max(0, rect.x - 3),
    right = Math.min(source.width, rect.x + rect.w + 3);
  const top = Math.max(0, rect.y - 3),
    bottom = Math.min(source.height, rect.y + rect.h + 3);
  let mask: Uint8Array | null = null;
  for (let y = top; y < bottom; y++) {
    const row = y * source.width;
    const y0 = Math.max(
      0,
      Math.floor(((y - rect.y - 3) * size.height) / rect.h),
    );
    const y1 = Math.min(
      size.height,
      Math.ceil(((y + 1 - rect.y + 3) * size.height) / rect.h),
    );
    for (let x = left; x < right;) {
      if (!pixels[row + x]) {
        x++;
        continue;
      }
      const first = x;
      while (x < right && pixels[row + x]) x++;
      const from = Math.max(
        0,
        Math.floor(((first - rect.x - 3) * size.width) / rect.w),
      );
      const to = Math.min(
        size.width,
        Math.ceil(((x - rect.x + 3) * size.width) / rect.w),
      );
      mask ??= new Uint8Array(size.width * size.height);
      for (let yy = y0; yy < y1; yy++)
        mask.fill(255, yy * size.width + from, yy * size.width + to);
    }
  }
  return mask;
}

/** Opaque white; clears every color channel as well as alpha. */
export function flattenImageRedaction(
  bitmap: Buffer,
  mask: Uint8Array,
): Buffer {
  if (bitmap.length !== mask.length * 4)
    throw new Error("가리기 이미지 크기가 다릅니다.");
  const render = mask.length >= 4096 ? rasterStage("redactWhite") : undefined;
  if (render) {
    const flattened = Buffer.allocUnsafe(bitmap.length);
    if (render(mask.length, bitmap, mask, flattened) === 1) return flattened;
  }
  const result = Buffer.from(bitmap);
  for (let pixel = 0; pixel < mask.length; pixel++) {
    if (!mask[pixel]) continue;
    const start = pixel;
    while (pixel + 1 < mask.length && mask[pixel + 1]) pixel++;
    result.fill(255, start * 4, (pixel + 1) * 4);
  }
  return result;
}

/** A redaction marks hidden pixels. A reviewed edit marks only editable ones. */
export function restoreHiddenPixels(
  original: Buffer,
  working: Buffer,
  mask?: Uint8Array,
  marked: "hidden" | "editable" = "hidden",
): void {
  if (!mask) return;
  // Preserve the original copy order for overlapping views and partial buffers.
  const combine =
    original.buffer !== working.buffer &&
    mask.buffer !== working.buffer &&
    original.length === 4 * mask.length &&
    working.length === original.length;
  const restoreMarked = marked === "hidden";
  if (
    combine &&
    mask.length >= 4096 &&
    rasterStage(restoreMarked ? "restoreHidden" : "protectCrop")?.(
      mask.length,
      original,
      mask,
      working,
    ) === 1
  )
    return;
  restorePortable(original, working, mask, combine, restoreMarked);
}

function restorePortable(
  original: Buffer,
  working: Buffer,
  mask: Uint8Array,
  combine: boolean,
  restoreMarked: boolean,
) {
  for (let pixel = 0; pixel < mask.length; pixel++) {
    if (Boolean(mask[pixel]) !== restoreMarked) continue;
    const start = pixel * 4;
    if (combine) {
      while (
        pixel + 1 < mask.length &&
        Boolean(mask[pixel + 1]) === restoreMarked
      )
        pixel++;
    }
    original.copy(working, start, start, pixel * 4 + 4);
  }
}

function projectNative(
  mask: Uint8Array,
  source: PageSize,
  rect: PixelRect,
  size: PageSize,
) {
  const project = rasterStage("redactionCrop");
  if (!project || rect.w * rect.h < 1024) return;
  const plan = Uint32Array.of(
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    size.width,
    size.height,
  );
  const n = size.width * size.height;
  if (
    n >= 262144 &&
    rasterStage("redactionStart")?.(source.width, mask, plan) === 0
  )
    return null;
  const output = new Uint8Array(n);
  const status = project(source.width, mask, plan, output);
  if (status === 0) return null;
  if (status === 1) return output;
}
