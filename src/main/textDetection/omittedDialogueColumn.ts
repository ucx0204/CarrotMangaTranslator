import { logWarn } from "../logger";
import type {
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import { loadPageImage } from "../inpainting/imageIO";
import type { PixelRect } from "../inpainting/maskGeometry";
import { neutralCrop } from "../inpainting/neutralBitmap";
import type { HayaiRegion, HayaiRegionManifest } from "./hayaiRegionManifest";
import { singleColumnDetection } from "./partialDialogueColumn";

type Row = {
  id: number;
  box: HayaiRegion["bbox"];
  detected: HayaiRegion["bbox"];
  mask: KoharuInstanceMask;
};
type Pair = { upper: number; lower: number; bounds: PixelRect };
export type DialogueColumn = Pair & { gray: Uint8Array };

function reading(
  page: ComicPageDetectionResult,
  row: HayaiRegion,
): Row | undefined {
  if (row.detectorConfidence < 0.7) return;
  const text = singleColumnDetection(page, row, "text");
  if (!text) return;
  const [x, y, r, b] = row.bbox.map(Math.round);
  if (r - x < 18 || b - y < 1.2 * (r - x)) return;
  return { id: row.id, box: [x, y, r, b], detected: text.box, mask: text.mask };
}

function columnShape(w: number, h: number) {
  return w >= 12 && h >= 1.5 * w && h <= 6 * w && w * h <= 16_384;
}

// In a joined balloon the lower reading starts to the left. Neither
// detector box covers the whole column. The upper mask reaches down
// past its box and the lower mask reaches right past its final crop.
function corner(upper: Row, lower: Row) {
  const [x, y, , b] = upper.box;
  const [, v, s, t] = lower.box;
  const span = Math.min(b - y, t - v);
  const gap = upper.detected[0] - lower.detected[2];
  if (
    gap <= 0 ||
    x < s ||
    x - s > 0.25 * span ||
    v - y < 0.25 * span ||
    t - b < 0.25 * span ||
    b - v < 0.12 * span ||
    b - v > 0.73 * span ||
    upper.detected[0] < x ||
    b - upper.detected[3] < 0.06 * span
  )
    return;
  // Look one detector gap into the upper box. A clipped or occupied
  // border will veto this crop before any extra recognition is requested.
  const w = Math.round(upper.detected[0] + gap) - s,
    h = b - v;
  if (columnShape(w, h)) return { x: s, y: v, w, h };
}

type Grid = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  sx: number;
  sy: number;
};
function grid(
  page: ComicPageDetectionResult,
  upper: Row,
  lower: Row,
  box: PixelRect,
) {
  const { width, height } = upper.mask;
  if (lower.mask.width !== width || lower.mask.height !== height) return;
  const sx = width / page.imageWidth,
    sy = height / page.imageHeight;
  if (
    (lower.detected[2] - box.x) * sx < 1 ||
    (box.y + box.h - upper.detected[3]) * sy < 2
  )
    return;
  const left = Math.round(box.x * sx),
    right = Math.round((box.x + box.w) * sx);
  const top = Math.round(box.y * sy),
    bottom = Math.round((box.y + box.h) * sy);
  if (left >= 0 && top >= 0 && right <= width && bottom <= height)
    return { left, right, top, bottom, sx, sy };
}

function fragment(row: Row, g: Grid, upper: boolean) {
  const { width, logits } = row.mask;
  const { left, right, top, bottom } = g;
  const end = upper ? row.detected[3] * g.sy : row.detected[2] * g.sx;
  let found = 0,
    beyond = 0;
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      if (!(logits[y * width + x] > 0)) continue;
      found++;
      if ((upper ? y : x) + 0.5 > end) beyond++;
    }
  return beyond >= 2 && found <= 0.1 * (right - left) * (bottom - top);
}

function sameBalloon(page: ComicPageDetectionResult, a: Row, b: Row, g: Grid) {
  const { width, height } = a.mask;
  const center = ({ box: [x, y, r, t] }: Row) =>
    Math.floor(((y + t) * g.sy) / 2) * width + Math.floor(((x + r) * g.sx) / 2);
  const owners = page.detections.filter(
    ({ label, mask, score }) =>
      label === "bubble" &&
      score >= 0.7 &&
      mask &&
      !mask.strip &&
      mask.width === width &&
      mask.height === height &&
      mask.logits[center(a)] > 0 &&
      mask.logits[center(b)] > 0,
  );
  const mask = owners[0]?.mask;
  if (owners.length !== 1 || !mask) return false;
  for (let y = g.top; y < g.bottom; y++)
    for (let x = g.left; x < g.right; x++)
      if (!(mask.logits[y * width + x] > 0)) return false;
  return true;
}

function clear(manifest: HayaiRegionManifest, a: Row, b: Row, box: PixelRect) {
  const overlaps = ({ bbox: [x, y, r, t] }: HayaiRegion) =>
    x < box.x + box.w && y < box.y + box.h && r > box.x && t > box.y;
  return (
    !manifest.effectRegions.some(overlaps) &&
    !manifest.dialogueRegions.some(
      (r) => r.id !== a.id && r.id !== b.id && overlaps(r),
    )
  );
}

function candidate(
  page: ComicPageDetectionResult,
  manifest: HayaiRegionManifest,
  a: Row,
  b: Row,
) {
  const bounds = corner(a, b);
  if (!bounds || !clear(manifest, a, b, bounds)) return;
  const g = grid(page, a, b, bounds);
  if (
    g &&
    fragment(a, g, true) &&
    fragment(b, g, false) &&
    sameBalloon(page, a, b, g)
  )
    return { upper: a.id, lower: b.id, bounds };
}

function singlePair(
  page: ComicPageDetectionResult,
  manifest: HayaiRegionManifest,
) {
  const rows = manifest.dialogueRegions
    .map((r) => reading(page, r))
    .filter((r) => r !== undefined);
  let found: Pair | undefined;
  for (const upper of rows)
    for (const lower of rows) {
      const hit = candidate(page, manifest, upper, lower);
      if (!hit) continue;
      if (found) return;
      found = hit;
    }
  return found;
}

function onBorder(x: number, y: number, w: number, h: number) {
  return x < 2 || x >= w - 2 || y < 2 || y >= h - 2;
}

function isolated(gray: Uint8Array, w: number, h: number) {
  let ink = 0,
    paper = 0,
    left = w,
    right = 0,
    top = h,
    bottom = 0;
  for (let i = 0; i < gray.length; i++) {
    const x = i % w,
      y = Math.floor(i / w),
      shade = gray[i];
    if (shade < 225 && onBorder(x, y, w, h)) return false;
    if (shade >= 244) paper++;
    if (shade >= 140) continue;
    ink++;
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = y + 1;
  }
  return (
    ink >= 0.045 * gray.length &&
    ink <= 0.4 * gray.length &&
    paper >= 0.55 * gray.length &&
    right - left >= 0.35 * w &&
    bottom - top >= 0.65 * h &&
    top <= 0.42 * w &&
    h - bottom <= 0.42 * w
  );
}

/** Only the first, reviewed page can nominate a private reading. Keep
 * detector geometry and the normal OCR batch unchanged. */
export async function omittedDialogueColumn(
  page: ComicPageDetectionResult,
  manifest: HayaiRegionManifest,
  imagePath: string,
  load = loadPageImage,
): Promise<DialogueColumn | undefined> {
  const pair = singlePair(page, manifest);
  if (!pair) return;
  const { x, y, w, h } = pair.bounds;
  const image = await load(imagePath).catch((error: unknown) => {
    logWarn("Could not check a missing dialogue column", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    return undefined;
  });
  if (!image) return;
  const size = image.getSize();
  if (
    size.width !== page.imageWidth ||
    size.height !== page.imageHeight ||
    x + w > size.width ||
    y + h > size.height
  )
    return;
  const bitmap = image.crop({ x, y, width: w, height: h }).toBitmap();
  if (bitmap.length !== w * h * 4) return;
  const gray = neutralCrop({ bitmap, width: w }, { x: 0, y: 0, w, h });
  if (gray && isolated(gray, w, h)) return { ...pair, gray };
}
