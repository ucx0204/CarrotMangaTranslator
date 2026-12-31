import { PNG } from "pngjs";
import type { PixelRect } from "../../shared/region";
import { acquireRaster } from "./nativeRasterBinding";

const minPixels = 1024;
type ColorRows = {
  width: number;
  height: number;
  bpp: 1 | 3 | 4;
  rows: Buffer;
};
export type ErasedPreviewSource = PNG | (ColorRows & { decode: () => PNG });

/** Each crop may need the PNG prefix above it and to its left. Decode the
 * full page once if those prefixes could cost more than a shared page. */
export function prepareErasedSource(
  { width, height }: { width: number; height: number },
  frames: Iterable<PixelRect>,
  decode: () => PNG,
  readRows: () => ColorRows | undefined,
): ErasedPreviewSource {
  let work = 0;
  for (const { x, y, w, h } of frames) {
    if (w * h < minPixels) return decode();
    work += (x + w) * (y + h);
  }
  if (work > 0 && work <= width * height && acquireRaster()?.editorPreview) {
    const plain = readRows();
    if (plain?.width === width && plain.height === height)
      return { ...plain, decode };
  }
  return decode();
}

function layerPlan({ x, y, w, h }: PixelRect, ...flags: number[]) {
  if (w * h < minPixels) return;
  const plan = Uint32Array.of(x, y, w, h, ...flags);
  if (plan[0] === x && plan[1] === y && plan[2] === w && plan[3] === h)
    return plan;
}

export function previewErasedCrop(
  before: PNG,
  after: ErasedPreviewSource,
  mask: Uint8Array,
  rect: PixelRect,
  crop: PNG,
) {
  const packed = "rows" in after;
  const plan = packed ? layerPlan(rect, after.bpp) : layerPlan(rect);
  const status =
    plan &&
    acquireRaster()?.editorPreview?.(
      before.width,
      before.data,
      packed ? after.rows : after.data,
      mask,
      plan,
      crop.data,
    );
  if (status === 0 || status === 1) return status === 1;
  return portablePreview(
    before,
    packed ? after.decode() : after,
    mask,
    rect,
    crop,
  );
}

function portablePreview(
  before: PNG,
  after: PNG,
  mask: Uint8Array,
  rect: PixelRect,
  crop: PNG,
) {
  PNG.bitblt(before, crop, rect.x, rect.y, rect.w, rect.h, 0, 0);
  let changed = false;
  for (let y = 0; y < rect.h; y++) {
    const row = (rect.y + y) * before.width + rect.x;
    for (let x = 0; x < rect.w; x++) {
      if (!mask[row + x]) continue;
      const index = (row + x) * 4;
      const color = after.data.readUInt32LE(index);
      if (before.data.readUInt32LE(index) === color || !after.data[index + 3])
        continue;
      crop.data.writeUInt32LE(color, (y * rect.w + x) * 4);
      changed = true;
    }
  }
  return changed;
}

export function stampErasedCrop(
  image: PNG,
  original: Buffer,
  mask: Uint8Array | undefined,
  rect: PixelRect,
  crop: PNG,
) {
  // The native boundary requires disjoint, nonempty destinations. If
  // the picks are disjoint we can read the original directly from image.
  const snapshot = original !== image.data;
  const plan = layerPlan(rect, Number(snapshot), Number(!!mask));
  if (
    plan &&
    acquireRaster()?.editorStamp?.(
      image.width,
      crop.data,
      snapshot ? original : new Uint8Array(1),
      plan,
      image.data,
      mask ?? new Uint8Array(1),
    ) === 1
  )
    return;
  for (let y = 0; y < rect.h; y++) {
    const row = (rect.y + y) * image.width + rect.x;
    for (let x = 0; x < rect.w; x++) {
      const index = (y * rect.w + x) * 4;
      const color = crop.data.readUInt32LE(index);
      const offset = (row + x) * 4;
      if (!crop.data[index + 3] || color === original.readUInt32LE(offset))
        continue;
      image.data.writeUInt32LE(color, offset);
      if (mask) mask[row + x] = 1;
    }
  }
}
