import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { restoreTitleRules } from "./patternMaskContext";
type Row = ReturnType<typeof restoreTitleRules>[number];
function aligned(a: Row, b: Row) {
  const p = a.box,
    q = b.box;
  const short = Math.min(p.h, q.h);
  const gap = Math.max(p.x, q.x) - Math.min(p.x + p.w, q.x + q.w);
  return (
    b.block.sourceDirection === "vertical" &&
    !b.block.rotationDeg &&
    p.h >= 4 * p.w &&
    q.h >= 4 * q.w &&
    Math.abs(p.y - q.y) < 0.1 * short &&
    Math.abs(p.h - q.h) < 0.12 * short &&
    gap < 0.5 * Math.min(p.w, q.w)
  );
}
// Only use free paper in the approved part of one vertical title. Other
// selected readings and detections remain outside the colour extension.
export function columnMargin(
  row: Row,
  boxes: Row[],
  detections: ComicPageDetection[],
  mark: ComicPageDetection,
) {
  if (boxes.length !== 2 || mark.label !== "text") return;
  const peer = boxes[0] === row ? boxes[1] : boxes[0];
  if (!aligned(row, peer)) return;
  const { x, y, w, h } = row.box;
  const occupied = detections.filter((d) => {
    const [l, t, r, b] = d.box;
    return d !== mark && l < x + w && t < y + h && r > x && b > y;
  });
  return (x: number, y: number) => {
    const p = { x, y };
    return (
      row.pointInRect(p, row.box) &&
      !row.pointInRect(p, peer.box) &&
      !occupied.some(
        ({ box: [l, t, r, b] }) => x >= l && x < r && y >= t && y < b,
      )
    );
  };
}
