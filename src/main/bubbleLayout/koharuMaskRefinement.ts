import {
  gridInfo,
  tryInstanceMask,
  tryLayoutRegions,
} from "../runtimeSupport/nativeWindows";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import { trySharedBalloon } from "../runtimeSupport/nativeReadingGeometryBalloons";

import { BUBBLE_OWNERSHIP_POLICY } from "./bubbleRegionPartition";
import type { BBox } from "../../shared/textTypes";
import { erodeBinaryMask } from "./bubbleDistanceTransform";
import {
  extractPromptedMaskRegions,
  fillEnclosedMaskHoles,
} from "./bubbleMaskComponents";
import { maskRow, type KoharuInstanceMask } from "./contracts";
import type {
  BubbleMaskRefinementResult,
  BlockBubbleCandidate,
  BlockBubbleCandidateOwnership,
} from "./bubbleMaskTypes";

/**
 * Converts KoharuLayout's page-aligned instance logits into the fitting
 * region used by the editor. No color flood, ellipse, or legacy detector
 * fallback is permitted: an absent/invalid Koharu mask produces no layout.
 */
export function refineKoharuBubbleMask(input: {
  mask: KoharuInstanceMask;
  imageWidth: number;
  imageHeight: number;
  bubbleBox: BBox;
  promptBoxes: BBox[];
  fontSizePx: number;
  outlineWidthPx: number;
  policy: BubbleLayoutPolicy;
  sourceEraseMask?: boolean;
}): BubbleMaskRefinementResult | null {
  assertMask(input.mask);
  const crop = clampCrop(input.bubbleBox, input.imageWidth, input.imageHeight);
  if (crop.width < 4 || crop.height < 4) return null;
  const fast = tryLayoutRegions(input.mask, crop, input);
  const insetPx = input.sourceEraseMask ? 1 : 0;
  if (fast !== undefined) return fast && result(fast, insetPx);
  const raster = rasterizeMaskLogits(input.mask, crop, input);
  // Tiny holes at source ink otherwise expand under erosion and become
  // entire missing profile bands. Render fitting keeps the original mask.
  const raw = input.sourceEraseMask
    ? fillEnclosedMaskHoles(raster, crop.width, crop.height)
    : raster;
  const rawArea = countMask(raw);
  if (rawArea < 24) return null;
  const promptCoverage = measurePromptCoverage(input.promptBoxes, crop, raw);
  if (promptCoverage < 0.12) return null;

  // Only erasure keeps its existing one-pixel boundary protection.
  // Translated font/outline sizes do not change either region.
  // Visual padding is explicitly chosen by the user, never inferred from glyphs.
  // Erosion has a minimum one-pixel threshold, so bypass it for render geometry.
  const safeMask = input.sourceEraseMask
    ? erodeBinaryMask(raw, crop.width, crop.height, insetPx)
    : raw;
  const regions = extractPromptedMaskRegions({
    mask: safeMask,
    width: crop.width,
    height: crop.height,
    cropX: crop.x,
    cropY: crop.y,
    promptBoxes: input.promptBoxes,
    minimumArea: Math.max(16, Math.floor(rawArea * 0.0125)),
  });
  if (regions.length === 0) return null;
  return result({ regions, promptCoverage }, insetPx);
}
function result(
  {
    regions,
    promptCoverage,
  }: Pick<BubbleMaskRefinementResult, "regions" | "promptCoverage">,
  insetPx: number,
) {
  return {
    regions,
    insetPx,
    promptCoverage,
    confidence: clamp(0.55 + promptCoverage * 0.45, 0, 1),
  };
}

type RefinementPage = {
  imageWidth: number;
  imageHeight: number;
  sourceEraseMask?: boolean;
};

function sharedRefinement(
  mask: KoharuInstanceMask,
  members: readonly BlockBubbleCandidate[],
  options: RefinementPage,
) {
  const { imageWidth: width, imageHeight: height } = options;
  const grid = gridInfo(mask, { width, height });
  if (!grid) return;
  const crop = clampCrop(members[0].bubbleBox, width, height);
  if (crop.width < 4 || crop.height < 4) return;
  for (const member of members) {
    const next = clampCrop(member.bubbleBox, width, height);
    if (
      next.x !== crop.x ||
      next.y !== crop.y ||
      next.width !== crop.width ||
      next.height !== crop.height
    )
      return;
  }
  return trySharedBalloon(
    mask,
    crop,
    grid,
    Boolean(options.sourceEraseMask),
    members,
    BUBBLE_OWNERSHIP_POLICY,
  );
}

/** The resolver is page-local. Process a shared mask at its first use,
 * return private region arrays and release each result as it is consumed. */
export function createSharedBubbleRefiner(
  ownerships: readonly BlockBubbleCandidateOwnership<unknown>[],
  page: RefinementPage,
) {
  const groups = new Map<KoharuInstanceMask, BlockBubbleCandidate[]>();
  const pending = new Map<
    BlockBubbleCandidate,
    BubbleMaskRefinementResult | null
  >();
  for (const { candidates } of ownerships) {
    for (const candidate of candidates) {
      const mask = candidate.bubbleDetection.mask;
      const field = candidate.ownershipPartition?.maskOwnership;
      if (!mask || !field || !("claims" in field)) continue;
      const group = groups.get(mask) ?? [];
      group.push(candidate);
      groups.set(mask, group);
    }
  }
  return (candidate: BlockBubbleCandidate) => {
    const mask = candidate.bubbleDetection.mask;
    if (!mask) return;
    const members = groups.get(mask);
    if (members) {
      groups.delete(mask);
      const selected = sharedRefinement(mask, members, page);
      selected?.forEach((value, index) =>
        pending.set(
          members[index],
          value && result(value, page.sourceEraseMask ? 1 : 0),
        ),
      );
    }
    const refined = pending.get(candidate);
    pending.delete(candidate);
    return refined;
  };
}

/** Only veto a centre-based claim on positive text evidence. Project both
 * masks at the same page pixels even when their retained strip rows differ. */
export function isTextInkOutsideBalloon(
  text: KoharuInstanceMask,
  balloon: KoharuInstanceMask,
  reading: BBox,
  page: RefinementPage,
): boolean {
  const crop = clampCrop(reading, page.imageWidth, page.imageHeight);
  if (!crop.width || !crop.height) return false;
  const ink = rasterizeMaskLogits(text, crop, page);
  if (!ink.includes(1)) return false;
  const shape = rasterizeMaskLogits(balloon, crop, page);
  return !ink.some((marked, index) => marked && shape[index]);
}

function rasterizeMaskLogits(
  mask: KoharuInstanceMask,
  crop: PixelCrop,
  imageSize: { imageWidth: number; imageHeight: number },
): Uint8Array {
  const output = new Uint8Array(crop.width * crop.height);
  const bounds = { x: crop.x, y: crop.y, w: crop.width, h: crop.height };
  if (
    tryInstanceMask(
      output,
      bounds,
      mask,
      { width: imageSize.imageWidth, height: imageSize.imageHeight },
      bounds,
    ) !== undefined
  )
    return output;
  for (let localY = 0; localY < crop.height; localY += 1) {
    const pageY = crop.y + localY + 0.5;
    const maskY = maskRow(mask, pageY, imageSize.imageHeight);
    if (maskY < -0.5 || maskY >= mask.height - 0.5) continue;
    for (let localX = 0; localX < crop.width; localX += 1) {
      const pageX = crop.x + localX + 0.5;
      const maskX = (pageX / imageSize.imageWidth) * mask.width - 0.5;
      output[localY * crop.width + localX] =
        bilinearSample(mask, maskX, maskY) > 0 ? 1 : 0;
    }
  }
  return output;
}

function bilinearSample(
  mask: KoharuInstanceMask,
  sourceX: number,
  sourceY: number,
): number {
  const left = clampInteger(Math.floor(sourceX), 0, mask.width - 1);
  const top = clampInteger(Math.floor(sourceY), 0, mask.height - 1);
  const right = Math.min(mask.width - 1, left + 1);
  const bottom = Math.min(mask.height - 1, top + 1);
  const fractionX = clamp(sourceX - Math.floor(sourceX), 0, 1);
  const fractionY = clamp(sourceY - Math.floor(sourceY), 0, 1);
  const topValue =
    (mask.logits[top * mask.width + left] ?? 0) * (1 - fractionX) +
    (mask.logits[top * mask.width + right] ?? 0) * fractionX;
  const bottomValue =
    (mask.logits[bottom * mask.width + left] ?? 0) * (1 - fractionX) +
    (mask.logits[bottom * mask.width + right] ?? 0) * fractionX;
  return topValue * (1 - fractionY) + bottomValue * fractionY;
}

function measurePromptCoverage(
  prompts: readonly BBox[],
  crop: PixelCrop,
  mask: Uint8Array,
): number {
  let covered = 0;
  let total = 0;
  for (const prompt of prompts) {
    const area = intersectCrop(prompt, crop);
    if (!area) continue;
    for (let y = area.y; y < area.y + area.height; y += 2) {
      for (let x = area.x; x < area.x + area.width; x += 2) {
        total += 1;
        covered += mask[(y - crop.y) * crop.width + x - crop.x] ?? 0;
      }
    }
  }
  return total > 0 ? covered / total : 0;
}

type PixelCrop = { x: number; y: number; width: number; height: number };

function clampCrop(box: BBox, width: number, height: number): PixelCrop {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const right = Math.min(width, Math.ceil(box.x + box.w));
  const bottom = Math.min(height, Math.ceil(box.y + box.h));
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  };
}

function intersectCrop(box: BBox, crop: PixelCrop): PixelCrop | null {
  const x = Math.max(crop.x, Math.floor(box.x));
  const y = Math.max(crop.y, Math.floor(box.y));
  const right = Math.min(crop.x + crop.width, Math.ceil(box.x + box.w));
  const bottom = Math.min(crop.y + crop.height, Math.ceil(box.y + box.h));
  return right > x && bottom > y
    ? { x, y, width: right - x, height: bottom - y }
    : null;
}

function assertMask(mask: KoharuInstanceMask): void {
  if (
    !Number.isInteger(mask.width) ||
    !Number.isInteger(mask.height) ||
    mask.width <= 0 ||
    mask.height <= 0 ||
    mask.logits.length !== mask.width * mask.height
  ) {
    throw new Error("KoharuLayout instance mask 형식이 올바르지 않습니다.");
  }
}

function countMask(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i++) count += mask[i];
  return count;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function clampInteger(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
