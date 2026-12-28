import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { maskComponents } from "./rasterMasks";
export type InkPart = ReturnType<typeof maskComponents>[number];

/** The detector instance and balloon use independent origins. Put both and
 * the connected ink components on the same source grid before counting hits. */
export function measureBalloonStrokes(
  instance: InpaintingWindowMask,
  balloon: InpaintingWindowMask,
  selection: PixelRect,
  tone: Uint8Array,
  threshold: number,
  minimumArea: number,
) {
  const { w, h } = selection;
  return {
    owned: projectWindowMask(instance, selection),
    paper: projectWindowMask(balloon, selection),
    parts: maskComponents(
      tone.map((value) => Number(value < threshold)),
      w,
      h,
      minimumArea,
    ),
    expand: (mask: Uint8Array, radius: number) =>
      dilateBinaryMaskDisk(mask, w, h, radius),
  };
}
