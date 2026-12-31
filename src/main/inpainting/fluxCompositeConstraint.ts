import { tryBlendOwnedCrop } from "../runtimeSupport/nativeComposite";
import { rasterStage } from "../runtimeSupport/nativeRaster";
import type { PixelRect } from "./maskGeometry";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { FluxWindowProcessArgs } from "./fluxEngineRunnerTypes";
import { protectFluxAdjacentInk } from "./fluxAdjacentInk";
import type { FluxCropInput, FluxPreparedCrop } from "./fluxCropTiling";
import { compositeFluxOutput } from "./imageRaster";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  expandWindowMaskToPage,
  validateWindowMask,
  type ExclusiveInpaintingWindowMasks,
} from "./inpaintingWindowMask";

/** The detector supplies ink for conditioning. A separate page mask owns the
 * printed outline too. Project that region into the unscaled Qwen crop. */
export function qwenCompositeOwnership(
  args: FluxWindowProcessArgs,
  crop: FluxCropInput,
): Uint8Array | undefined {
  const owner = args.compositeMasks?.[args.index];
  if (args.cropStrategy !== "worker-resize" || !owner) return;
  const mask = projectWindowMask(owner, crop.paddedBounds);
  const constraint = args.runOptions.compositeConstraints?.[args.index];
  if (constraint) {
    const allowed = projectWindowMask(constraint, crop.paddedBounds);
    // Include the measured glow during decoding. The compositor still
    // fades from the core and never crosses the reserved neighboring ink.
    if (constraint.slantedHalo) return allowed;
    const wider = exceedsStencil(crop, mask, allowed);
    if (wider || framedTitle(args)) return mask;
    return;
  }
  if (exceedsStencil(crop, mask)) return mask;
}
function exceedsStencil(
  crop: FluxCropInput,
  mask: Uint8Array,
  allowed?: Uint8Array,
) {
  const {
    localMask,
    paddedBounds: { w },
  } = crop;
  if (mask.length >= 1024) {
    const result = allowed
      ? rasterStage("restrictOwner")?.(w, localMask, allowed, mask)
      : rasterStage("widerOwner")?.(w, localMask, mask);
    if (result !== undefined) return result === 1;
  }
  if (allowed)
    for (let i = 0; i < mask.length; i++) if (!allowed[i]) mask[i] = 0;
  return mask.some((on, i) => !!on && !localMask[i]);
}

function framedTitle(args: FluxWindowProcessArgs) {
  return (
    args.runOptions.windowMasks?.[args.index]?.ideogramPrint === "framed-title"
  );
}
export function prepareFluxComposite(options: {
  compositeConstraints?: Array<InpaintingWindowMask | null>;
  compositeMasks?: InpaintingWindowMask[];
  coreWindowMasks?: InpaintingWindowMask[];
  effectiveMask: Uint8Array;
  useGeneratedAlpha?: boolean;
  featherPx: number;
  height: number;
  index: number;
  width: number;
  windowMask?: ExclusiveInpaintingWindowMasks;
}) {
  const masks = resolveFluxCompositeMasks(options);
  const selection = isolatedArtwork(options);
  const { width, height, featherPx, useGeneratedAlpha } = options;
  // Older raster builds (and the optional edge repair) may need a full
  // page view. Expand only on first use, sharing it across the two passes.
  let pageCore: Uint8Array | undefined, pageLimit: Uint8Array | undefined;
  const limit = () =>
    masks?.constraint
      ? (pageLimit ??= expandWindowMaskToPage(masks.constraint, width, height))
      : undefined;
  return (
    bitmap: Buffer,
    generated: Buffer,
    crop: FluxPreparedCrop,
    finalSingleCrop = false,
  ) => {
    const write = masks
      ? intersectFeatheredBounds(
          crop.writeBounds,
          masks.core.bounds,
          options.featherPx,
        )
      : crop.writeBounds;
    if (finalSingleCrop && selection)
      protectFluxAdjacentInk({
        bitmap,
        generated,
        crop: crop.paddedBounds,
        write,
        selection,
        width: options.width,
        height: options.height,
        feather: options.featherPx,
        constraint: limit(),
      });
    if (
      masks &&
      tryBlendOwnedCrop(
        { width, height, crop: crop.paddedBounds, write },
        bitmap,
        generated,
        masks.core,
        masks.constraint,
        featherPx,
        useGeneratedAlpha,
      )
    )
      return;
    pageCore ??= masks
      ? expandWindowMaskToPage(masks.core, width, height)
      : options.effectiveMask;
    compositeFluxOutput(
      bitmap,
      generated,
      pageCore,
      width,
      crop.paddedBounds,
      featherPx,
      write,
      limit(),
      useGeneratedAlpha,
    );
  };
}

function isolatedArtwork(
  options: Parameters<typeof prepareFluxComposite>[0],
): PixelRect | undefined {
  const { index, coreWindowMasks } = options;
  if (!options.useGeneratedAlpha || !coreWindowMasks) return;
  const selection = coreWindowMasks[index]?.selectedArtwork;
  if (!selection) return;
  // Touching lines can share a stroke. Leave both owners' feather bands
  // intact when their model regions are within two maximum feather radii.
  const a = coreWindowMasks[index].bounds;
  for (const [i, { bounds: b }] of coreWindowMasks.entries()) {
    if (i === index) continue;
    const gap = Math.max(
      a.x - b.x - b.w,
      b.x - a.x - a.w,
      a.y - b.y - b.h,
      b.y - a.y - a.h,
    );
    if (gap <= 96) return;
  }
  return selection;
}

function intersectFeatheredBounds(
  write: PixelRect,
  core: PixelRect,
  feather: number,
): PixelRect {
  const x = Math.max(write.x, core.x - feather);
  const y = Math.max(write.y, core.y - feather);
  return {
    x,
    y,
    w: Math.max(0, Math.min(write.x + write.w, core.x + core.w + feather) - x),
    h: Math.max(0, Math.min(write.y + write.h, core.y + core.h + feather) - y),
  };
}

function resolveFluxCompositeMasks(
  options: Parameters<typeof prepareFluxComposite>[0],
) {
  if (!options.compositeConstraints && !options.compositeMasks) return;
  const constraint = options.compositeConstraints?.[options.index] ?? undefined;
  const coreWindow =
    options.compositeMasks?.[options.index] ??
    options.windowMask?.core ??
    options.coreWindowMasks?.[options.index];
  if (!coreWindow) {
    throw new Error(
      "Flux composite constraint is missing its owned core mask.",
    );
  }
  validateWindowMask(coreWindow, options.width, options.height);
  if (constraint) validateWindowMask(constraint, options.width, options.height);
  return { core: coreWindow, constraint };
}
