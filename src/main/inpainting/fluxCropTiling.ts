import { tryCropPlanes } from "../runtimeSupport/nativeComposite";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  validateWindowMask,
  type ExclusiveInpaintingWindowMasks,
} from "./inpaintingWindowMask";
import {
  FLUX_INPAINT_MULTIPLE,
  FLUX_LIGHT_MAX_PIXELS,
  FLUX_METAL_TILE_SIZE_PX,
} from "./fluxEngineConstants";
import { buildLocalMask, maskBoundsInRect } from "./imageRaster";
import {
  alignRectToMultiple,
  expandRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  resolveContextTiles,
  resolveFluxProcessSize,
  unionRects,
  type PixelRect,
} from "./maskGeometry";

export type FluxCropStrategy =
  "resize" | "native" | "native-tiled" | "worker-resize";

export type FluxPreparedCrop = {
  localMask: Uint8Array;
  paddedBounds: PixelRect;
  processSize: { width: number; height: number };
  validationMask: Uint8Array;
  writeBounds: PixelRect;
};

export type FluxCropInput = Pick<
  FluxPreparedCrop,
  "localMask" | "paddedBounds" | "processSize"
> & { workerMaxPixels?: number };

export type FluxLightWindow = {
  crop: FluxPreparedCrop;
  model: PixelRect;
  protectedBounds: PixelRect;
  speechBubble: boolean;
};

export function protectedFluxLightBounds(
  modelInput: PixelRect,
  composite: PixelRect,
  constraint: PixelRect | undefined,
  page: { width: number; height: number },
  featherPx: number,
) {
  return unionRects(
    modelInput,
    constraint ?? expandRect(composite, page.width, page.height, featherPx),
  );
}

/** Consecutive owners may share a prediction only if every write area stays independent. */
export function canPackFluxLightWindow(
  peers: FluxLightWindow[],
  next: FluxLightWindow,
  page: { width: number; height: number },
  options: { contextPx: number; maskPaddingPx: number; maxPixels: number },
): boolean {
  if (
    peers.some(
      (peer) =>
        peer.speechBubble !== next.speechBubble ||
        rectsTouchOrOverlap(peer.protectedBounds, next.protectedBounds),
    )
  )
    return false;
  const members = [...peers, next];
  const model = members.map((m) => m.model).reduce(unionRects);
  const margin = 2 * (options.contextPx + options.maskPaddingPx);
  const maxSide = Math.sqrt(FLUX_LIGHT_MAX_PIXELS);
  if (model.w + margin > maxSide || model.h + margin > maxSide) return false;
  const bounds = packedCropBounds(members, page);
  // Background lettering can cross fine screentones. A shared field must
  // retain native detail there, even if the light budget has room to resize.
  const pixels = bounds.w * bounds.h;
  return (
    bounds.w <= maxSide &&
    bounds.h <= maxSide &&
    pixels <= options.maxPixels &&
    (next.speechBubble || pixels <= largestMemberPixels(members))
  );
}

function largestMemberPixels(members: FluxLightWindow[]): number {
  return Math.max(
    ...members.map(
      ({ crop }) => crop.processSize.width * crop.processSize.height,
    ),
  );
}

function packedCropBounds(
  members: FluxLightWindow[],
  page: { width: number; height: number },
) {
  return alignRectToMultiple(
    members.map((m) => m.crop.paddedBounds).reduce(unionRects),
    page.width,
    page.height,
    FLUX_INPAINT_MULTIPLE,
  );
}

export function packFluxLightInputs(
  members: FluxLightWindow[],
  page: { width: number; height: number },
): FluxCropInput {
  const bounds = packedCropBounds(members, page);
  const mask = new Uint8Array(bounds.w * bounds.h);
  for (const { crop } of members) {
    const rect = crop.paddedBounds;
    mergeMaskIntoPage(
      mask,
      bounds.w,
      { ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y },
      crop.localMask,
    );
  }
  return {
    localMask: mask,
    paddedBounds: bounds,
    processSize: { width: bounds.w, height: bounds.h },
    // Share the page-space context without requesting a larger latent image
    // than the biggest single prediction this group replaces.
    workerMaxPixels: largestMemberPixels(members),
  };
}

export function prepareFluxWindowCrops(options: {
  contextPx: number;
  featherPx: number;
  height: number;
  owned?: ExclusiveInpaintingWindowMasks;
  inputMask?: Uint8Array;
  inputMaskPaddingPx?: number;
  mask: Uint8Array;
  maskPaddingPx: number;
  maxPixels: number;
  cropStrategy: FluxCropStrategy;
  width: number;
  window: PixelRect;
  isolatedReference?: boolean;
}): FluxPreparedCrop[] {
  const maskBounds = options.owned
    ? ownedBounds(options, options.owned)
    : maskBoundsInRect(options.mask, options.width, options.window);
  if (!maskBounds) {
    return [];
  }
  const paddedBounds = options.isolatedReference
    ? options.window
    : alignRectToMultiple(
        expandRect(
          maskBounds,
          options.width,
          options.height,
          options.contextPx + options.maskPaddingPx,
        ),
        options.width,
        options.height,
        FLUX_INPAINT_MULTIPLE,
      );
  const tiles = resolveCropTiles(options, maskBounds, paddedBounds);
  return tiles.flatMap(({ cropBounds, writeBounds }) => {
    const planes = tileMasks(options, cropBounds, writeBounds);
    if (!planes) return [];
    return [
      {
        ...planes,
        paddedBounds: cropBounds,
        processSize:
          options.cropStrategy !== "resize"
            ? { width: cropBounds.w, height: cropBounds.h }
            : resolveFluxProcessSize(
                cropBounds.w,
                cropBounds.h,
                options.maxPixels,
                FLUX_INPAINT_MULTIPLE,
              ),
        writeBounds,
      },
    ];
  });
}

function resolveCropTiles(
  options: Parameters<typeof prepareFluxWindowCrops>[0],
  maskBounds: PixelRect,
  paddedBounds: PixelRect,
) {
  if (
    options.cropStrategy !== "native-tiled" ||
    (paddedBounds.w <= FLUX_METAL_TILE_SIZE_PX &&
      paddedBounds.h <= FLUX_METAL_TILE_SIZE_PX)
  ) {
    return [{ cropBounds: paddedBounds, writeBounds: paddedBounds }];
  }
  return resolveContextTiles(
    expandRect(maskBounds, options.width, options.height, options.featherPx),
    options.width,
    options.height,
    FLUX_METAL_TILE_SIZE_PX,
    options.contextPx + options.maskPaddingPx,
    FLUX_INPAINT_MULTIPLE,
  );
}

type CropOptions = Parameters<typeof prepareFluxWindowCrops>[0];

function ownedBounds(
  { width, height, window }: CropOptions,
  { core, input }: ExclusiveInpaintingWindowMasks,
) {
  validateWindowMask(core, width, height);
  validateWindowMask(input, width, height);
  const b = core.bounds;
  const x = Math.max(0, window.x - b.x),
    y = Math.max(0, window.y - b.y);
  const w = Math.min(b.w, window.x + window.w - b.x) - x;
  const h = Math.min(b.h, window.y + window.h - b.y) - y;
  if (w <= 0 || h <= 0) return null;
  const found = maskBoundsInRect(core.data, b.w, { x, y, w, h });
  return found && { ...found, x: found.x + b.x, y: found.y + b.y };
}

function tileMasks(options: CropOptions, crop: PixelRect, write: PixelRect) {
  const { owned, mask, width, height } = options;
  if (owned) {
    const localMask = new Uint8Array(crop.w * crop.h);
    const validationMask = new Uint8Array(localMask.length);
    const active = tryCropPlanes(
      { width, height, crop, write },
      owned,
      localMask,
      validationMask,
    );
    if (active === 0) return;
    if (active === 1) return { localMask, validationMask };
    projectWindowMask(owned.input, crop, localMask);
    if (!localMask.includes(1)) return;
    projectWindowMask(owned.core, crop, validationMask);
    clipValidation(validationMask, crop, write);
    return { localMask, validationMask };
  }
  const localMask = buildLocalMask(
    options.inputMask ?? mask,
    width,
    crop,
    options.inputMaskPaddingPx ?? options.maskPaddingPx,
  );
  if (!localMask.includes(1)) return;
  const validationMask = buildLocalMask(mask, width, crop, 0);
  clipValidation(validationMask, crop, write);
  return { localMask, validationMask };
}

function clipValidation(mask: Uint8Array, crop: PixelRect, write: PixelRect) {
  if (crop === write) return;
  const x = Math.max(0, write.x - crop.x),
    y = Math.max(0, write.y - crop.y);
  const end = Math.min(crop.h, y + write.h),
    right = Math.min(crop.w, x + write.w);
  mask.fill(0, 0, y * crop.w);
  for (let i = y * crop.w; i < end * crop.w; i += crop.w) {
    mask.fill(0, i, i + x);
    mask.fill(0, i + right, i + crop.w);
  }
  mask.fill(0, end * crop.w);
}
