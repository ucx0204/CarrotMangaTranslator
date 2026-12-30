import { tryBalloonMask } from "../runtimeSupport/nativeBalloon";
import type { BBox } from "../../shared/textTypes";
import { consumeMaskRuns, cropMaskRuns, visitMaskRuns } from "../maskRowRuns";
import type { RefinedBubbleRegion } from "./bubbleMaskTypes";

/** Fill detector holes surrounded by the balloon, never exterior concavities. */
export function fillEnclosedMaskHoles(
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const native = tryBalloonMask(mask, width, height, "fill");
  if (native) return native;
  const filled = new Uint8Array(mask);
  if (width < 3 || height < 3) return filled;
  const empty = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) empty[i] = mask[i] ? 0 : 1;
  consumeMaskRuns(empty, width, height, 4, 1, (runs, _area, rect) => {
    if (
      rect.x === 0 ||
      rect.y === 0 ||
      rect.x + rect.w === width ||
      rect.y + rect.h === height
    )
      return;
    for (let i = 0; i < runs.length; i += 2)
      filled.fill(1, runs[i], runs[i + 1]);
  });
  return filled;
}

export function extractPromptedMaskRegions(options: {
  mask: Uint8Array;
  width: number;
  height: number;
  cropX: number;
  cropY: number;
  promptBoxes: BBox[];
  minimumArea: number;
}): RefinedBubbleRegion[] {
  const { mask, width, height, minimumArea, cropX, cropY, promptBoxes } =
    options;
  const components: Array<{
    runs: number[];
    area: number;
    rect: BBox;
    bounds: BBox;
  }> = [];
  visitMaskRuns(mask, width, height, 4, minimumArea, (runs, area, rect) => {
    const bounds = {
      x: rect.x + cropX,
      y: rect.y + cropY,
      w: rect.w,
      h: rect.h,
    };
    components.push({ runs: runs.slice(), area, rect, bounds });
  });
  return components
    .sort((a, b) => b.area - a.area)
    .filter(
      ({ bounds }, index) =>
        index === 0 || promptBoxes.some((p) => intersectionArea(bounds, p) > 0),
    )
    .slice(0, 4)
    .map(({ bounds, area, rect, runs }) => ({
      bounds,
      mask: cropMaskRuns(runs, width, rect),
      width: rect.w,
      height: rect.h,
      area,
    }));
}

function intersectionArea(left: BBox, right: BBox): number {
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.w, right.x + right.w);
  const y2 = Math.min(left.y + left.h, right.y + right.h);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}
