import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { bboxToPixelRect, expandRect } from "../inpainting/maskGeometry";
import { maskRow, type ComicPageDetection } from "./contracts";

/** A reverse-print caption can carry a text instance but no balloon. Require
 * both the native text mask and the original border before fitting its rows. */
export function plateTextMask(
  { page, detections }: { page: MangaPage; detections: ComicPageDetection[] },
  block: TranslationBlock,
) {
  if (
    block.sourceDirection !== "horizontal" ||
    !/^#(?:[c-f][\da-f]){3}$/i.test(block.textColor)
  )
    return false;
  const rect = bboxToPixelRect(block.bbox, page);
  if (
    rect.w < 36 ||
    rect.h < 20 ||
    rect.h > rect.w * 1.4 ||
    rect.w > rect.h * 3 ||
    Math.max(rect.w, rect.h) > 512
  )
    return false;
  const slack = Math.max(3, Math.min(rect.w, rect.h) * 0.16);
  return detections.some(({ box: [l, t, r, b], label, mask }) => {
    if (
      label !== "text" ||
      !mask ||
      Math.abs(l - rect.x) > slack ||
      Math.abs(t - rect.y) > slack ||
      Math.abs(r - rect.x - rect.w) > slack ||
      Math.abs(b - rect.y - rect.h) > slack
    )
      return false;
    let hits = 0;
    for (let y = 0; y < 16; y++) {
      const row = Math.round(
        maskRow(mask, rect.y + ((y + 0.5) * rect.h) / 16, page.height),
      );
      for (let x = 0; x < 16; x++) {
        const col = Math.floor(
          ((rect.x + ((x + 0.5) * rect.w) / 16) * mask.width) / page.width,
        );
        if (mask.logits[row * mask.width + col] > 0) hits++;
      }
    }
    return hits >= 12;
  });
}

type Field = {
  pixels: Buffer;
  width: number;
  height: number;
  cx: number;
  cy: number;
  reach: number;
};

function shade(f: Field, x: number, y: number) {
  const i = 4 * (y * f.width + x);
  if (f.pixels[i + 3] !== 255) return -1;
  return (f.pixels[i] + 2 * f.pixels[i + 1] + f.pixels[i + 2]) / 4;
}

function darkEdge(f: Field, x: number, y: number, sx: number) {
  const pixel = shade(f, x, y);
  return (
    pixel >= 0 &&
    pixel <= 105 &&
    shade(f, x + sx, y) >= 110 &&
    shade(f, x + 2 * sx, y) >= 145 &&
    shade(f, x - sx, y) <= 65
  );
}

// On a 45-degree printed edge the sum of the signed distances stays
// constant over many scanlines. Text, dots and random ink rarely agree.
function rail(f: Field, sx: number, sy: number) {
  const votes = new Uint16Array(2 * f.reach + 1);
  let best = 0;
  for (let dy = 1; dy < f.reach; dy++) {
    const y = f.cy + sy * dy;
    if (y < 0 || y >= f.height) break;
    for (let dx = 1; dx < f.reach; dx++) {
      const x = f.cx + sx * dx;
      if (x < 2 || x >= f.width - 2) break;
      if (!darkEdge(f, x, y, sx)) continue;
      votes[dx + dy]++;
      if (votes[dx + dy] > votes[best]) best = dx + dy;
    }
  }
  return votes[best] >= Math.max(9, best * 0.35) ? best : 0;
}

function printedInterior(f: Field, x: number, y: number, r: number) {
  let white = 0,
    black = 0,
    count = 0;
  const limit = Math.floor(0.84 * r);
  for (let dy = -limit; dy <= limit; dy++) {
    const w = limit - Math.abs(dy);
    for (let dx = -w; dx <= w; dx++) {
      const tone = shade(f, x + dx, y + dy);
      if (tone < 0) return false;
      if (tone <= 50) black++;
      if (tone >= 205) white++;
      count++;
    }
  }
  return black >= 0.6 * count && white >= 0.018 * count && white < 0.3 * count;
}

function checkSides(f: Field, x: number, y: number, r: number) {
  if (x < r + 3 || x + r + 3 >= f.width || y < r + 3 || y + r + 3 >= f.height)
    return 0;
  let weakest = 1;
  for (const [sx, sy] of [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ]) {
    let good = 0;
    for (let t = 0; t < 32; t++) {
      const run = Math.round((0.12 + (t * 0.76) / 31) * r),
        u = x + sx * run,
        v = y + sy * (r - run);
      const inner = shade(f, u - sx, v - sy);
      if (inner >= 0 && inner < 70 && shade(f, u + sx, v + sy) > 135) good++;
    }
    weakest = Math.min(weakest, good / 32);
  }
  return weakest;
}

function findPlate(f: Field) {
  const { cx, cy, reach } = f;
  const tl = rail(f, -1, -1),
    tr = rail(f, 1, -1),
    bl = rail(f, -1, 1),
    br = rail(f, 1, 1);
  if (!tl || !tr || !bl || !br || Math.abs(tl + br - tr - bl) > 4) return;
  const x = Math.round(cx + (br + tr - bl - tl) / 4),
    y = Math.round(cy + (br + bl - tr - tl) / 4);
  const r = Math.round((tl + br + tr + bl) / 4);
  if (r < reach * 0.48 || r > reach || Math.hypot(cx - x, cy - y) > 0.25 * r)
    return;
  const confidence = checkSides(f, x, y, r);
  if (confidence < 0.78 || !printedInterior(f, x, y, r)) return;

  return { x, y, r, confidence };
}

export function measureCaptionPlate(
  image: Electron.NativeImage,
  page: MangaPage,
  block: TranslationBlock,
) {
  const box = bboxToPixelRect(block.bbox, page);
  const reach = Math.max(box.w, box.h);
  const area = expandRect(
    box,
    page.width,
    page.height,
    Math.ceil(0.68 * reach),
  );
  const { x: left, y: top, w: width, h: height } = area;
  const pixels = image.crop({ x: left, y: top, width, height }).toBitmap();
  if (pixels.length !== 4 * width * height) return;
  const cx = Math.floor(box.x + box.w / 2) - left,
    cy = Math.floor(box.y + box.h / 2) - top;
  const plate = findPlate({ pixels, width, height, cx, cy, reach });
  if (!plate) return;
  const { x, y, r, confidence } = plate;
  const size = 2 * r + 1,
    mask = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) {
    const margin = Math.abs(row - r);
    mask.fill(1, row * size + margin, (row + 1) * size - margin);
  }
  return {
    bounds: { x: x + left - r, y: y + top - r, w: size, h: size },
    mask,
    width: size,
    height: size,
    area: 1 + 2 * r * (r + 1),
    confidence,
  };
}
