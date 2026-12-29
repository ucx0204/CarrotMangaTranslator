import { resolveEditableBlockBbox } from "./geometry";
import { letteringPointToPage } from "./generatedLetteringPartMove";
import type { BBox, Point, TranslationBlock } from "./textTypes";
import type { PageSize } from "./region";

export type EditorLetteringFrame = {
  /** Visible page area, in normalized page coordinates. */
  bbox: BBox;
  /** Ordered outline of an authored transformation in page space. */
  boundary?: Point[];
  /** Portion of the original asset that remains on-screen after transformation. */
  placement?: BBox;
};

function visibleBounds({ x, y, w, h }: BBox) {
  const left = Math.max(0, x),
    top = Math.max(0, y);
  const right = Math.min(1000, x + w),
    bottom = Math.min(1000, y + h);
  if (right <= left || bottom <= top) return;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

function untransformed(box: BBox): EditorLetteringFrame | undefined {
  const bbox = visibleBounds(box);
  if (!bbox) return;
  if (
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.w <= 1000 &&
    box.y + box.h <= 1000
  )
    return { bbox: box };
  return {
    bbox,
    placement: {
      x: (bbox.x - box.x) / box.w,
      y: (bbox.y - box.y) / box.h,
      w: bbox.w / box.w,
      h: bbox.h / box.h,
    },
  };
}

type Project = (x: number, y: number) => Point;
function outline(project: Project, steps: number) {
  const points: Point[] = [];
  for (let i = 0; i < steps; i++) points.push(project(i / steps, 0));
  for (let i = 0; i < steps; i++) points.push(project(1, i / steps));
  for (let i = 0; i < steps; i++) points.push(project(1 - i / steps, 1));
  for (let i = 0; i < steps; i++) points.push(project(0, 1 - i / steps));
  return points;
}

/** Find the largest completely visible rectangle in the unwarped asset.
 * Checking every grid intersection covers curved edges as well as corners.
 * This only runs for transformed blocks that cross a page edge. */
function visibleAsset(project: Project) {
  const steps = 48;
  const rows = Array.from({ length: steps + 1 }, (_, y) => {
    const row = new Uint8Array(steps + 1);
    for (let x = 0; x <= steps; x++) {
      const p = project(x / steps, y / steps);
      if (p.x >= 0 && p.y >= 0 && p.x <= 1000 && p.y <= 1000) row[x] = 1;
    }
    return row;
  });
  return widestVisibleRows(rows, steps);
}

function widestVisibleRows(rows: Uint8Array[], steps: number) {
  let best: BBox | undefined;
  let area = 0;
  for (let top = 0; top < steps; top++) {
    const columns = rows[top].slice();
    for (let bottom = top + 1; bottom <= steps; bottom++) {
      let start = 0;
      for (let end = 0; end <= steps; end++) {
        columns[end] &= rows[bottom][end];
        start = columns[end] ? start : end + 1;
        const score = (end - start) * (bottom - top);
        best =
          score <= area
            ? best
            : {
                x: start / steps,
                y: top / steps,
                w: (end - start) / steps,
                h: (bottom - top) / steps,
              };
        area = Math.max(area, score);
      }
    }
  }
  return best;
}

/** Match the editor's actual rotation in pixels, including non-square pages.
 * Never move or resize the persisted OCR box or the user's transform. */
export function editorLetteringFrame(
  block: TranslationBlock,
  page: PageSize,
): EditorLetteringFrame | undefined {
  const { bbox: box } = resolveEditableBlockBbox(
    block,
    page,
    block.translatedText,
  );
  if (!block.rotationDeg && !block.perspectiveTransform && !block.warpTransform)
    return untransformed(box);
  const layout: TranslationBlock = {
    ...block,
    renderBbox: box,
    renderBboxSpace: "normalized_1000",
  };
  const project: Project = (x, y) =>
    letteringPointToPage({ x: x * 1000, y: y * 1000 }, layout, page);
  const boundary = outline(project, block.warpTransform ? 48 : 1);
  const xs = boundary.map((p) => p.x),
    ys = boundary.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const right = Math.max(...xs),
    bottom = Math.max(...ys);
  const bbox = visibleBounds({ x, y, w: right - x, h: bottom - y });
  if (!bbox) return;
  if (x >= 0 && y >= 0 && right <= 1000 && bottom <= 1000)
    return { bbox, boundary };
  const placement = visibleAsset(project);
  if (placement) return { bbox, boundary, placement };
}
