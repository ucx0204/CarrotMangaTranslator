import type {
  ComicDetectionBox as Box,
  ComicPageDetection as Detection,
} from "../bubbleLayout/contracts";
import { overlap } from "../bubbleLayout/outputs";
import type { HayaiRegion, HayaiRegionManifest } from "./hayaiRegionManifest";

type Column = {
  row: Detection[];
  left: number;
  right: number;
  top: number;
  bottom: number;
};
type Located = {
  region: HayaiRegion;
  panel: Detection;
  column: Column;
  bubble?: Detection;
  shared?: boolean;
  paired?: boolean;
};

const MIN_OWNER_SCORE = 0.8;
const GUTTER_TOLERANCE = 0.006;

// Project the panels onto one axis. A small tolerance absorbs jitter at a shared edge.
function bands(panels: Detection[], axis: 0 | 1, extent: number) {
  const sorted = [...panels].sort((a, b) => a.box[axis] - b.box[axis]);
  const groups: Detection[][] = [];
  let end = -Infinity;
  for (const panel of sorted) {
    if (panel.box[axis] >= end - extent * GUTTER_TOLERANCE) groups.push([]);
    groups[groups.length - 1].push(panel);
    end = Math.max(end, panel.box[axis + 2]);
  }
  return groups;
}

function locateColumns(panels: Detection[], width: number, height: number) {
  const columns = new Map<Detection, Column>();
  for (const row of bands(panels, 1, height)) {
    for (const group of bands(row, 0, width)) {
      // A tall panel can face a stack. Nested or overlapping panels are ambiguous.
      if (bands(group, 1, height).length !== group.length) continue;
      const column = {
        row,
        left: Math.min(...group.map((p) => p.box[0])),
        right: Math.max(...group.map((p) => p.box[2])),
        top: Math.min(...group.map((p) => p.box[1])),
        bottom: Math.max(...group.map((p) => p.box[3])),
      };
      for (const panel of group) columns.set(panel, column);
    }
  }
  return columns;
}

function clearOwner(region: Box, candidates: Detection[]) {
  let owner: Detection | undefined;
  for (const d of candidates) {
    const q = d.box;
    const nested = overlap(region, q).nested;
    if (nested <= 0.15) continue;
    // The denominator of nested is the smaller area. Require it to be the lettering.
    if (
      owner ||
      nested < 0.9 ||
      d.score < MIN_OWNER_SCORE ||
      (region[2] - region[0]) * (region[3] - region[1]) >
        (q[2] - q[0]) * (q[3] - q[1])
    )
      return;
    owner = d;
  }
  return owner;
}

function locate(
  region: HayaiRegion,
  panels: Detection[],
  bubbles: Detection[],
  columns: Map<Detection, Column>,
): Located | undefined {
  if (region.recognitionBboxes?.length) return;
  const panel = clearOwner(region.bbox, panels);
  if (!panel) return;
  const column = columns.get(panel);
  if (!column) return;
  const bubble = clearOwner(region.bbox, bubbles);
  if (
    !bubble &&
    bubbles.some(
      (d) =>
        d.score >= MIN_OWNER_SCORE && overlap(region.bbox, d.box).nested > 0.35,
    )
  )
    return;
  if (
    bubble &&
    panels.some((p) => p !== panel && overlap(bubble.box, p.box).nested > 0.25)
  )
    return;
  return { region, panel, column, bubble };
}

// A full-bleed panel can reach the page edge beside a panel with an inset margin.
function aligned(a: number, b: number, height: number) {
  return (
    Math.abs(a - b) <= height * 0.03 ||
    (Math.min(a, b) < height * 0.015 && Math.max(a, b) < height * 0.085)
  );
}

function sameTier(a: Column, b: Column, width: number, height: number) {
  return (
    a.row === b.row &&
    a !== b &&
    a.right <= b.left + width * GUTTER_TOLERANCE &&
    (a.row.length > 2 || b.left - a.right <= width * 0.1) &&
    Math.min(a.bottom - a.top, b.bottom - b.top) > height * 0.12 &&
    aligned(a.top, b.top, height) &&
    aligned(height - a.bottom, height - b.bottom, height)
  );
}

function sameLine(a: Located, b: Located) {
  if (a.paired && b.paired && !a.bubble && !b.bubble) return true;
  if (
    Math.min(a.region.detectorConfidence, b.region.detectorConfidence) < 0.7 ||
    !a.bubble ||
    !b.bubble
  )
    return false;
  const left = a.region.bbox,
    right = b.region.bbox;
  const line = Math.min(left[3], right[3]) - Math.max(left[1], right[1]);
  const first = left[3] - left[1],
    second = right[3] - right[1];
  return (
    line >=
      Math.max(0.65 * Math.min(first, second), 0.4 * Math.max(first, second)) &&
    overlap(a.bubble.box, b.bubble.box).nested < 0.2
  );
}

function shouldSwap(
  a: Located | undefined,
  b: Located | undefined,
  width: number,
  height: number,
) {
  if (!a || !b || a.region.bbox[2] >= b.region.bbox[0]) return false;
  if (a.bubble && a.bubble === b.bubble) return false;
  if (a.panel === b.panel) return !a.shared && !b.shared && sameLine(a, b);
  return sameTier(a.column, b.column, width, height);
}

function independentStrips(panels: Detection[], width: number) {
  return (
    panels.length >= 6 &&
    bands(panels, 0, width).filter((col) => col.length >= 3).length >= 2
  );
}

function markPairedColumns(
  placed: (Located | undefined)[],
  detections: Detection[],
) {
  if (!detections.some((d) => d.verifiedColumn === "pair")) return;
  // Only the original two source-verified captions may use the panel's
  // right-to-left order without balloon ownership. Keep other slots fixed.
  for (const slot of placed) {
    if (!slot || slot.region.sourceDetectionIds.length !== 1) continue;
    const id = slot.region.sourceDetectionIds[0];
    slot.paired =
      id.startsWith("T") &&
      detections[Number(id.slice(1)) - 1]?.verifiedColumn === "pair";
  }
}

function markSharedBubbles(
  placed: (Located | undefined)[],
  dialogueRegions: HayaiRegion[],
) {
  for (const slot of placed) {
    const balloon = slot?.bubble;
    if (
      slot &&
      balloon &&
      dialogueRegions.some(
        (other) =>
          other !== slot.region &&
          overlap(other.bbox, balloon.box).nested >= 0.55,
      )
    )
      slot.shared = true;
  }
}

/** Return existing region IDs. Keep detector geometry, OCR batch order and FX untouched. */
export function panelReadingOrder(
  manifest: HayaiRegionManifest,
  detections: Detection[],
) {
  const { width, height, dialogueRegions } = manifest;
  if (width * 1.1 >= height || height > 2 * width || dialogueRegions.length < 2)
    return;
  const panels = detections.filter((d) => d.label === "panel");
  const trusted = panels.filter((d) => d.score >= MIN_OWNER_SCORE);
  if (!trusted.length || independentStrips(trusted, width)) return;
  const bubbles = detections.filter(
    (d) => d.label === "bubble" && d.score >= 0.5,
  );
  const columns = locateColumns(trusted, width, height);
  const placed = dialogueRegions.map((region) =>
    locate(region, panels, bubbles, columns),
  );
  const ids = dialogueRegions.map((r) => r.id);
  markPairedColumns(placed, detections);
  markSharedBubbles(placed, dialogueRegions);
  let changed = false;
  // Adjacent swaps keep uncertain pairs in their original relative order.
  for (let i = 1; i < placed.length; i++) {
    for (
      let j = i;
      j > 0 && shouldSwap(placed[j - 1], placed[j], width, height);
      j--
    ) {
      [placed[j - 1], placed[j]] = [placed[j], placed[j - 1]];
      [ids[j - 1], ids[j]] = [ids[j], ids[j - 1]];
      changed = true;
    }
  }
  return changed ? ids : undefined;
}
