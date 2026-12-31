import { tryWindowCrop } from "./runtimeSupport/nativeWindows";
import {
  tryCropMaskRuns,
  tryVisitComponents,
} from "./runtimeSupport/nativeMaskComponents";
import type { PixelRect } from "../shared/region";

/** Read a mask without changing it. The callback borrows its runs for one visit. */
export function visitMaskRuns(
  mask: Uint8Array,
  width: number,
  height: number,
  neighbors: 4 | 8,
  minArea: number,
  visit: Parameters<typeof consumeMaskRuns>[5],
) {
  if (tryVisitComponents(mask, width, height, minArea, visit, neighbors))
    return;
  consumeMaskRuns(
    new Uint8Array(mask),
    width,
    height,
    neighbors,
    minArea,
    visit,
  );
}

/**
 * Consume a private copy of a mask from top to bottom, left to right.
 * Runs are [start, end) offsets on one scanline. The queue is reused after
 * each visit. Only 8-neighbor ink may bridge diagonals.
 */
export function consumeMaskRuns(
  remaining: Uint8Array,
  width: number,
  height: number,
  connectivity: 4 | 8,
  minArea: number,
  visit: (runs: readonly number[], area: number, rect: PixelRect) => void,
) {
  if (!Number.isSafeInteger(width) || width <= 0 || height <= 0) return;
  const reach = connectivity === 8 ? 1 : 0;
  const runs: number[] = [];
  for (let i = 0; i < remaining.length; i++) {
    if (!remaining[i]) continue;
    runs.length = 0;
    collectRowRuns(remaining, width, runs, i, i + 1);
    let x1 = width,
      x2 = 0,
      y2 = 0,
      area = 0;
    const y1 = Math.floor(i / width);
    for (let cursor = 0; cursor < runs.length; cursor += 2) {
      const start = runs[cursor],
        end = runs[cursor + 1];
      const left = start % width,
        right = left + end - start,
        y = Math.floor(start / width);
      x1 = Math.min(x1, left);
      x2 = Math.max(x2, right);
      y2 = Math.max(y2, y + 1);
      area += end - start;
      const row = start - left;
      const from = Math.max(row, start - reach);
      const until = Math.min(row + width, end + reach);
      if (y > 0)
        collectRowRuns(remaining, width, runs, from - width, until - width);
      if (y + 1 < height)
        collectRowRuns(remaining, width, runs, from + width, until + width);
    }
    if (area >= minArea)
      visit(runs, area, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
  }
}

function collectRowRuns(
  remaining: Uint8Array,
  width: number,
  runs: number[],
  from: number,
  until: number,
) {
  const row = from - (from % width);
  let i = from;
  while (i < until) {
    if (!remaining[i]) {
      i++;
      continue;
    }
    let start = i;
    while (start > row && remaining[start - 1]) start--;
    while (i < row + width && remaining[i]) i++;
    remaining.fill(0, start, i);
    runs.push(start, i);
  }
}

export function cropMaskRuns(
  runs: readonly number[],
  width: number,
  rect: PixelRect,
) {
  const native = tryCropMaskRuns(runs, width, rect);
  if (native) return native;
  const data = new Uint8Array(rect.w * rect.h);
  for (let i = 0; i < runs.length; i += 2) {
    const start = runs[i],
      length = runs[i + 1] - start;
    const local =
      (Math.floor(start / width) - rect.y) * rect.w + (start % width) - rect.x;
    data.fill(1, local, local + length);
  }
  return data;
}
export function copyMaskCrop(mask: Uint8Array, width: number, rect: PixelRect) {
  const { x, y, w, h } = rect;
  const out = new Uint8Array(w * h);
  if (tryWindowCrop(mask, width, rect, out, "mask")) return out;
  for (let row = 0; row < h; row++) {
    const start = (y + row) * width + x;
    out.set(mask.subarray(start, start + w), row * w);
  }
  return out;
}
