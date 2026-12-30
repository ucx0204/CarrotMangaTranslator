import { readRgbaPng } from "./runtimeSupport/rasterPng";
import type { RegionEditProtection } from "../shared/regionEditProtectionTypes";
import type { CodexPageReading } from "../shared/codexTypesettingTypes";
import {
  normalizedRegionToPixelRect,
  type PageSize,
  type PixelRect,
} from "../shared/region";

type MaskSource = Pick<RegionEditProtection, "maskDataUrl">;

/** One page's reference crops and their cleaned counterparts only.
 * The older shared mask needs one PNG. For region-specific masks retain
 * only requested pixels, bounded to one byte per page pixel in total. */
export class RegionCropMasks {
  private shared?: PageSize & { url: string; pixels: Buffer };
  private readonly regions = new WeakMap<
    MaskSource,
    { url: string; key: string; mask: Uint8Array }
  >();
  private bytes = 0;

  read(source: MaskSource, page: PageSize, crop: PixelRect, shared: boolean) {
    const { width, height } = page;
    const url = source.maskDataUrl;
    if (shared) {
      if (
        this.shared?.url !== url ||
        this.shared.width !== width ||
        this.shared.height !== height
      )
        this.shared = {
          width,
          height,
          url,
          pixels: readMaskPixels(source, page),
        };
      return cropProtectionMask(this.shared.pixels, page, crop);
    }
    const key = [width, height, crop.x, crop.y, crop.w, crop.h].join(",");
    const saved = this.regions.get(source);
    if (saved?.url === url && saved.key === key) return saved.mask.slice();
    const mask = cropProtectionMask(readMaskPixels(source, page), page, crop);
    if (this.bytes + mask.length <= width * height) {
      // The caller overlays kept regions on a fresh copy for each crop.
      this.regions.set(source, { url, key, mask: mask.slice() });
      this.bytes += mask.length;
    }
    return mask;
  }
}

export function readingEditProtection(
  reading: CodexPageReading,
  page: PageSize,
  regionId?: string,
  crop: PixelRect = { x: 0, y: 0, w: page.width, h: page.height },
  masks?: RegionCropMasks,
): Uint8Array | undefined {
  const protection = reading.editProtection;
  const scoped =
    regionId && protection?.regions
      ? protection.regions.find((entry) => entry.regionId === regionId)
      : protection;
  let mask =
    scoped &&
    (masks
      ? masks.read(scoped, page, crop, scoped === protection)
      : decodeRegionEditProtection(
          { strokes: [], maskDataUrl: scoped.maskDataUrl },
          page,
          crop,
        ));
  for (const region of reading.regions) {
    if (region.action !== "keep") continue;
    mask ??= new Uint8Array(crop.w * crop.h);
    const box = normalizedRegionToPixelRect(region.sourceBbox, page);
    const left = Math.max(box.x, crop.x) - crop.x;
    const right = Math.min(box.x + box.w, crop.x + crop.w) - crop.x;
    if (right <= left) continue;
    for (
      let y = Math.max(box.y, crop.y);
      y < Math.min(box.y + box.h, crop.y + crop.h);
      y++
    )
      mask.fill(
        255,
        (y - crop.y) * crop.w + left,
        (y - crop.y) * crop.w + right,
      );
  }
  return mask;
}

/** The preview's white pixels permit edits; every partially covered edge is protected. */
export function decodeRegionEditProtection(
  protection: RegionEditProtection | undefined,
  page: PageSize,
  crop: PixelRect = { x: 0, y: 0, w: page.width, h: page.height },
): Uint8Array | undefined {
  if (!protection) return undefined;
  return cropProtectionMask(readMaskPixels(protection, page), page, crop);
}

function readMaskPixels(protection: MaskSource, page: PageSize) {
  const bytes = Buffer.from(protection.maskDataUrl.split(",")[1], "base64");
  if (
    bytes.length < 24 ||
    bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    bytes.readUInt32BE(16) !== page.width ||
    bytes.readUInt32BE(20) !== page.height
  )
    throw new Error(
      "제외 영역의 이미지 크기가 다릅니다. 영역을 다시 확인해 주세요.",
    );
  return readRgbaPng(bytes).data;
}

function cropProtectionMask(data: Buffer, page: PageSize, crop: PixelRect) {
  const mask = new Uint8Array(crop.w * crop.h);
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const offset =
      ((crop.y + Math.floor(pixel / crop.w)) * page.width +
        crop.x +
        (pixel % crop.w)) *
      4;
    mask[pixel] =
      data[offset] < 255 ||
      data[offset + 1] < 255 ||
      data[offset + 2] < 255 ||
      data[offset + 3] !== 255
        ? 255
        : 0;
  }
  return mask;
}
