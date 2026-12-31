import { bboxOverlapRatio } from "../../shared/geometry";
import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import type { HayaiRegion, HayaiRegionManifest } from "./hayaiRegionManifest";

type Box = HayaiRegion["bbox"];
function rect([x, y, r, b]: Box) {
  return { x, y, w: r - x, h: b - y };
}
export function singleColumnDetection(
  page: ComicPageDetectionResult,
  region: HayaiRegion,
  label: ComicPageDetection["label"],
) {
  if (
    region.recognitionBboxes?.length ||
    region.sourceDetectionIds.length !== 1
  )
    return;
  const id = region.sourceDetectionIds[0];
  if (id[0] !== (label === "text" ? "T" : "F")) return;
  const d = page.detections[Number(id.slice(1)) - 1];
  if (d?.label === label && !d.reviewAsDrawing && d.mask && !d.mask.strip)
    return { box: d.box, mask: d.mask, firstGlyph: d.firstGlyph };
}

// Low-confidence, hand-drawn kana at a corner of a line can get a
// separate effect mask. Require the original text detector to have
// already enclosed both parts. A new text region may never grow from an
// independent effect or borrow an adjacent balloon.
function readingSize(a: ReturnType<typeof rect>) {
  return a.w >= 18 && a.w <= 220 && a.h >= a.w && a.h <= a.w * 5 && a.h <= 420;
}

function supportsColumn(text: Box, body: Box, sound: Box) {
  const a = rect(text),
    b = rect(body),
    f = rect(sound);
  if (
    !readingSize(a) ||
    f.h < 1.25 * f.w ||
    f.w < 0.24 * a.w ||
    f.w > 0.92 * a.w ||
    b.w < 0.55 * a.w ||
    b.h < 0.54 * a.h
  )
    return false;
  if (
    bboxOverlapRatio(a, b) < 0.88 ||
    bboxOverlapRatio(a, f) < 0.88 ||
    bboxOverlapRatio(b, f) < 0.2
  )
    return false;
  const dx = (a.w - b.w) / a.w,
    dy = (a.h - b.h) / a.h;
  return Math.max(dx, dy) >= 0.11 && Math.min(dx, dy) < 0.14;
}

function joins(ink: Float32Array, i: number, w: number) {
  return ink[i - 1] > 0 || ink[i + 1] > 0 || ink[i - w] > 0 || ink[i + w] > 0;
}

function outsideBox(body: Box, x: number, y: number) {
  return x < body[0] || y < body[1] || x > body[2] || y > body[3];
}

// The instance masks are exclusive. A common bounding box alone is not
// evidence of a joined reading. Look for separate points of physical
// contact on the detector grid and for actual ink past the clipped edge.
function attached(
  page: ComicPageDetectionResult,
  body: Box,
  sound: Box,
  text: KoharuInstanceMask,
  effect: KoharuInstanceMask,
) {
  const { width: w, height: h, logits: ink } = text;
  if (w !== effect.width || h !== effect.height) return false;
  const sx = page.imageWidth / w,
    sy = page.imageHeight / h;
  const left = Math.max(1, Math.floor(sound[0] / sx) - 1),
    right = Math.min(w - 1, Math.ceil(sound[2] / sx) + 1);
  const bottom = Math.min(h - 1, Math.ceil(sound[3] / sy) + 1);
  let contacts = 0,
    extra = 0,
    total = 0;
  for (let y = Math.max(1, Math.floor(sound[1] / sy) - 1); y < bottom; y++)
    for (let x = left; x < right; x++) {
      const i = y * w + x;
      if (!(effect.logits[i] > 0)) continue;
      total++;
      if (ink[i] > 0) return false;
      if (joins(ink, i, w)) contacts++;
      const px = (x + 0.5) * sx,
        py = (y + 0.5) * sy;
      if (outsideBox(body, px, py)) extra++;
    }
  return contacts >= 2 && extra >= Math.max(6, total * 0.12);
}
function withinPage(page: ComicPageDetectionResult, box: Box) {
  return (
    box[0] >= 0 &&
    box[1] >= 0 &&
    box[2] <= page.imageWidth &&
    box[3] <= page.imageHeight
  );
}
function completeColumn(
  page: ComicPageDetectionResult,
  row: HayaiRegion,
  fx: HayaiRegion,
  all: HayaiRegion[],
) {
  if (row.detectorConfidence >= 0.7 || fx.detectorConfidence >= 0.6) return;
  const text = singleColumnDetection(page, row, "text");
  if (!text || !supportsColumn(text.box, row.bbox, fx.bbox)) return;
  const effect = singleColumnDetection(page, fx, "onomatopoeia");
  if (!effect || bboxOverlapRatio(rect(effect.box), rect(text.box)) < 0.9)
    return;
  const [x, y, r, b] = text.box;
  const box: Box = [
    Math.min(Math.round(x), row.bbox[0]),
    Math.min(Math.round(y), row.bbox[1]),
    Math.max(Math.round(r), row.bbox[2]),
    Math.max(Math.round(b), row.bbox[3]),
  ];
  if (!withinPage(page, box)) return;
  if (
    all.some(
      (r) =>
        r !== row && r !== fx && bboxOverlapRatio(rect(box), rect(r.bbox)) > 0,
    )
  )
    return;
  if (attached(page, row.bbox, fx.bbox, text.mask, effect.mask)) {
    if (text.firstGlyph !== undefined && text.firstGlyph < fx.bbox[1])
      box[1] = Math.max(box[1], text.firstGlyph);
    return box;
  }
}

/** Only for the initial automatic Hayai pass. The geometry-only manifest
 * remains the authority for existing blocks, crops and manual FX review. */
export function completeDialogueColumns(
  page: ComicPageDetectionResult,
  manifest: HayaiRegionManifest,
) {
  if (!manifest.effectRegions.length) return manifest;
  const all = manifest.dialogueRegions.concat(manifest.effectRegions);
  const restored = new Map<HayaiRegion, Box>();
  const claimed = new Set<HayaiRegion>();
  for (const row of manifest.dialogueRegions)
    for (const fx of manifest.effectRegions) {
      const full = completeColumn(page, row, fx, all);
      if (!full || claimed.has(fx)) continue;
      restored.set(row, full);
      claimed.add(fx);
      break;
    }
  if (!claimed.size) return manifest;
  return {
    ...manifest,
    dialogueRegions: manifest.dialogueRegions.map((r) => ({
      ...r,
      bbox: restored.get(r) ?? r.bbox,
    })),
    effectRegions: manifest.effectRegions
      .filter((r) => !claimed.has(r))
      .map((r, i) => ({ ...r, id: i + 1 })),
  };
}
