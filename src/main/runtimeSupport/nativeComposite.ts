import { isRasterRect } from "./nativeRaster";
import type { NativeRasterExtended } from "./nativeRasterExtended";
import type { PixelRect } from "../../shared/region";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";
import { isBytePlane, isRasterSize, pairFrames } from "./nativeWindows";

type Mask = { data: Uint8Array; bounds: PixelRect };
type Layer = {
  core: Mask;
  bounds: PixelRect;
  constraint: Mask | null;
  featherPx: number;
};

function pair(bitmap: Buffer, generated: Buffer, n: number) {
  return (
    n >= 16384 &&
    n <= 120_000_000 &&
    bitmap.length >= n * 4 &&
    generated.length >= n * 4 &&
    bitmap instanceof Uint8Array &&
    isPrivateView(bitmap) &&
    separate(generated, bitmap)
  );
}

export function tryBinaryBlend(
  bitmap: Buffer,
  generated: Buffer,
  mask: Uint8Array | Float32Array,
  limit?: Uint8Array,
) {
  if (limit || !(mask instanceof Uint8Array)) return false;
  const n = mask.length;
  if (
    !pair(bitmap, generated, n) ||
    !separate(mask, bitmap) ||
    mask.buffer === generated.buffer
  )
    return false;
  const blend = acquireRaster()?.blendBinary;
  if (!blend) return false;
  try {
    return blend(bitmap, generated, n * 4, mask, n) === 1;
  } catch (error) {
    return disableRaster(error);
  }
}

function validLayer({ core, bounds, constraint, featherPx }: Layer) {
  return (
    isBytePlane(core.data, core.bounds) &&
    isRasterRect(bounds) &&
    (!constraint || isBytePlane(constraint.data, bounds)) &&
    Number.isSafeInteger(featherPx) &&
    featherPx >= 0 &&
    featherPx <= 65535
  );
}

function windowInputs(
  bitmap: Buffer,
  generated: Buffer,
  width: number,
  height: number,
  layers: readonly Layer[],
  mask?: Uint8Array,
) {
  const pixels = width * height;
  return (
    isRasterSize(width, height) &&
    pair(bitmap, generated, pixels) &&
    layers.length > 0 &&
    layers.length <= 16384 &&
    (!mask || (mask.length === pixels && separate(mask, bitmap))) &&
    layers.every(validLayer)
  );
}

function fillWeights(
  accumulate: NonNullable<NativeRasterExtended["alphaLayer"]>,
  layers: readonly Layer[],
  width: number,
  rows: Uint32Array,
  alpha: Float32Array,
  mask: Uint8Array | null,
) {
  const info = new Uint32Array(10);
  for (const { core, bounds: b, constraint, featherPx } of layers) {
    const { x, y, w, h } = core.bounds;
    info.set([x, y, w, h, b.x, b.y, b.w, b.h, width, featherPx]);
    const allowed = constraint?.data ?? null;
    if (
      accumulate(
        info,
        info.length,
        rows,
        rows.length,
        alpha,
        alpha.length,
        core.data,
        core.data.length,
        allowed,
        allowed?.length ?? 0,
        mask,
        mask?.length ?? 0,
      ) !== 1
    )
      return false;
  }
  return true;
}

function planWindowRows(
  plan: NonNullable<NativeRasterExtended["alphaPlan"]>,
  layers: readonly { bounds: PixelRect }[],
  width: number,
  height: number,
  rows: Uint32Array,
) {
  const frames = new Uint32Array(layers.length * 4);
  for (const [i, { bounds: b }] of layers.entries())
    frames.set([b.x, b.y, b.w, b.h], 4 * i);
  const slots = plan(width, height, frames, frames.length, rows, rows.length);
  if (Number.isSafeInteger(slots) && slots > 0 && slots <= width * height)
    return slots;
}

function projectOwnedWindows(
  masks: readonly Mask[],
  padded: readonly Mask[],
  project: (mask: Mask, id: number) => Mask | undefined,
) {
  const result = [];
  for (const [i, mask] of masks.entries()) {
    const core = project(mask, i + 1),
      input = project(padded[i], i + 1);
    if (!core || !input) return;
    result.push({ core, input });
  }
  return result;
}

// Call after validating the mask counts and page bounds. Include priority
// windows in the plan because a write core can extend past its model input.
export function tryExclusiveWindows(
  width: number,
  height: number,
  masks: readonly Mask[],
  priority: readonly Mask[],
  padded: readonly Mask[],
  ids: readonly number[],
) {
  if (!isRasterSize(width, height) || width * height < 16384 || !masks.length)
    return;
  const lib = acquireRaster();
  if (!lib?.alphaPlan || !lib.claimWindow || !lib.ownedWindow) return;
  const rows = new Uint32Array(height * 3);
  try {
    const groups = [...new Set([priority, masks, padded])];
    const slots = planWindowRows(
      lib.alphaPlan,
      groups.flat(),
      width,
      height,
      rows,
    );
    if (!slots) return;
    const owners = new Uint16Array(slots);
    const request = ({ bounds: b }: Mask, id: number) =>
      Uint32Array.of(b.x, b.y, b.w, b.h, id);
    const claim = lib.claimWindow;
    const reserved = groups.every((group) =>
      group.every(
        (mask, i) =>
          claim(width, rows, request(mask, ids[i]), mask.data, owners) === 1,
      ),
    );
    if (!reserved) return;
    const keep = lib.ownedWindow;
    const project = (mask: Mask, id: number) => {
      const data = new Uint8Array(mask.data.length);
      if (keep(width, rows, request(mask, id), mask.data, owners, data) === 1)
        return { bounds: { ...mask.bounds }, data };
    };
    return projectOwnedWindows(masks, padded, project);
  } catch (error) {
    disableRaster(error);
  }
}

// The native accumulator owns only scratch weights. The page is never
// exposed for writing until every layer has been accepted.
export function tryCompositeWindows(
  bitmap: Buffer,
  generated: Buffer,
  width: number,
  height: number,
  layers: readonly Layer[],
  pageMask?: Uint8Array,
) {
  if (!windowInputs(bitmap, generated, width, height, layers, pageMask))
    return false;
  const lib = acquireRaster();
  if (!lib?.alphaPlan || !lib.alphaLayer || !lib.blendSparse) return false;
  const rows = new Uint32Array(3 * height);
  const mask = pageMask ?? null;
  try {
    const slots = planWindowRows(lib.alphaPlan, layers, width, height, rows);
    if (!slots) return false;
    const alpha = new Float32Array(slots);
    if (!fillWeights(lib.alphaLayer, layers, width, rows, alpha, mask))
      return false;
    return (
      lib.blendSparse(
        bitmap,
        generated,
        width * height * 4,
        width,
        rows,
        rows.length,
        alpha,
        alpha.length,
        mask,
        mask?.length ?? 0,
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

function patchPlanes(
  bitmap: Buffer,
  generated: Buffer,
  mask: Uint8Array,
  allowed: Uint8Array | undefined,
  rect: PixelRect,
) {
  return (
    bitmap instanceof Uint8Array &&
    isPrivateView(bitmap) &&
    bitmap.length >= mask.length * 4 &&
    generated.length >= rect.w * rect.h * 4 &&
    separate(generated, bitmap) &&
    separate(mask, bitmap) &&
    (!allowed || (allowed.length === mask.length && separate(allowed, bitmap)))
  );
}

function validPatch(
  width: number,
  n: number,
  rect: PixelRect,
  write: PixelRect,
  feather: number,
) {
  return (
    isRasterSize(width, n / width) &&
    isRasterRect(rect) &&
    isRasterRect(write) &&
    write.w * write.h >= 1024 &&
    Number.isSafeInteger(feather) &&
    feather >= 0 &&
    feather <= 255
  );
}

export function tryBlendPatch(
  bitmap: Buffer,
  generated: Buffer,
  mask: Uint8Array,
  width: number,
  rect: PixelRect,
  write: PixelRect,
  feather: number,
  allowed: Uint8Array | undefined,
  generatedAlpha: boolean,
) {
  const n = mask.length;
  if (
    !validPatch(width, n, rect, write, feather) ||
    !patchPlanes(bitmap, generated, mask, allowed, rect)
  )
    return false;
  const blend = acquireRaster()?.blendPatch;
  if (!blend) return false;
  const plan = Uint32Array.of(
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    write.x,
    write.y,
    write.w,
    write.h,
    width,
    feather,
    Number(generatedAlpha),
  );
  try {
    return (
      blend(
        bitmap,
        n * 4,
        generated,
        rect.w * rect.h * 4,
        mask,
        n,
        allowed ?? null,
        allowed?.length ?? 0,
        plan,
        plan.length,
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

type Tile = {
  width: number;
  height: number;
  crop: PixelRect;
  write: PixelRect;
};

function tilePlan(
  { width, height, crop, write }: Tile,
  a: Mask,
  b: Mask,
  ...flags: number[]
) {
  if (
    !isRasterSize(width, height) ||
    ![crop, write, a.bounds, b.bounds].every(isRasterRect)
  )
    return;
  return Uint32Array.of(
    ...pairFrames(crop, write),
    ...pairFrames(a.bounds, b.bounds),
    height,
    ...flags,
  );
}

// These are validated window masks. Keep the unpadded validation ownership
// separate from the padded model input through every tile boundary.
export function tryCropPlanes(
  tile: Tile,
  { input, core }: { input: Mask; core: Mask },
  local: Uint8Array,
  validation: Uint8Array,
) {
  const stage = acquireRaster()?.cropPlanes;
  if (!stage) return;
  const plan = tilePlan(tile, input, core);
  if (plan)
    return stage(tile.width, input.data, core.data, plan, local, validation);
}

export function tryBlendOwnedCrop(
  tile: Tile,
  bitmap: Buffer,
  generated: Buffer,
  core: Mask,
  allowed: Mask | undefined,
  feather: number,
  alpha = false,
) {
  const stage = acquireRaster()?.blendOwnedCrop;
  if (!stage || !Number.isSafeInteger(feather) || feather < 0 || feather > 255)
    return false;
  const limit = allowed ?? core;
  const plan = tilePlan(
    tile,
    core,
    limit,
    feather,
    Number(alpha),
    Number(!!allowed),
  );
  return (
    !!plan &&
    stage(tile.width, generated, core.data, limit.data, plan, bitmap) === 1
  );
}
