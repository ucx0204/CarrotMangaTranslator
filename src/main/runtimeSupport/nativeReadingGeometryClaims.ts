import type { BBox } from "../../shared/textTypes";
import type { KoharuInstanceMask } from "../bubbleLayout/contracts";
import { acquireRaster } from "./nativeRasterBinding";
import { prepareOwnerWindow } from "./nativeReadingLayoutOwners";

/** The packed output lives for one page. Native path distances are scratch,
 * so a page with several shared balloons retains just one byte per cell. */
export function tryBubbleClaims(
  mask: KoharuInstanceMask,
  owners: readonly BBox[],
  imageWidth: number,
  imageHeight: number,
  gapPx: number,
) {
  const solve = acquireRaster()?.bubbleClaims;
  if (!solve || !(gapPx > 0)) return;
  const prepared = prepareOwnerWindow(mask, owners);
  if (!prepared) return prepared;
  const { width, height, packed, frame, stats, window, n, boxes } = prepared;
  const scaleX = width / imageWidth;
  const scaleY = height / (mask.strip?.height ?? imageHeight);
  const originY = mask.strip?.y ?? 0;
  const plan = Float64Array.of(gapPx, scaleX, scaleY, originY, ...boxes);
  const claims = new Uint8Array(n);
  const status = solve(width, packed, frame, stats, plan, claims);
  if (status === 0) return null;
  if (status === 1)
    return {
      width,
      height,
      scaleX,
      scaleY,
      originY,
      window,
      claims,
      gapPx,
      owners: owners.length,
    };
}
