import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { readWindowMaskPixel, trimWindowMask } from "./koharuTypographyMask";

type Stock = { o: PaperSelection; model: Mask; reach: number };

// Large, joined colour titles sometimes have no isolated letter components.
// Measure the highlight on the outer edges of the actual text segmentation.
function colourLetters({ o, model }: Stock) {
  const { data, bounds: r } = model;
  let colour = 0,
    light = 0,
    n = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const p = ((r.y + Math.floor(i / r.w)) * o.width + r.x + (i % r.w)) * 4;
    if (o.bitmap[p + 3] !== 255) return false;
    const lo = Math.min(o.bitmap[p], o.bitmap[p + 1], o.bitmap[p + 2]);
    const hi = Math.max(o.bitmap[p], o.bitmap[p + 1], o.bitmap[p + 2]);
    colour += Number(hi - lo >= 55 && hi >= 145);
    light += Number(lo > 239);
    n++;
  }
  return n >= 0.22 * data.length && colour > 0.1 * n && light > 0.36 * n;
}
function outerRow(model: Mask, x: number, sign: 1 | -1) {
  const { bounds: r } = model;
  let j = sign < 0 ? 0 : r.h - 1;
  while (j >= 0 && j < r.h && !model.data[j * r.w + x]) j -= sign;
  if (j < 0 || j >= r.h || (sign < 0 ? j : r.h - 1 - j) > 0.36 * r.h) return;
  return j;
}
function falloff(f: Stock, x: number, sign: 1 | -1) {
  const { model, reach, o } = f,
    { bounds: r } = model;
  const j = outerRow(model, x, sign);
  if (j === undefined) return;
  const start = (r.y + j) * o.width + r.x + x;
  const tone = (d: number) => {
    const p = (start + sign * d * o.width) * 4;
    return Math.min(o.bitmap[p], o.bitmap[p + 1], o.bitmap[p + 2]);
  };
  return glowWidth(tone, reach);
}

function glowWidth(tone: (d: number) => number, reach: number) {
  let far = 0;
  for (let k = reach - 5; k < reach; k++) far += tone(k) / 5;
  if (far > 135) return;
  let near = 0,
    mid = 0,
    last = 0;
  for (let k = 0; k < reach; k++) {
    const c = tone(k);
    if (k <= 8) near = Math.max(near, c);
    if (c > far + 17) last = k;
    if (c >= far + 28 && c < 213) mid++;
  }
  if (near >= 230 && mid >= 5 && last >= 0.27 * reach && last < reach - 3)
    return last;
}

function measuredRadius(f: Stock, sign: 1 | -1) {
  const r = f.model.bounds;
  if (sign < 0 ? r.y < f.reach : r.y + r.h + f.reach > f.o.height) return;
  const lengths: number[] = [];
  let left = r.w,
    right = 0;
  for (let x = 0; x < r.w; x++) {
    const d = falloff(f, x, sign);
    if (!d) continue;
    lengths.push(d);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  if (lengths.length < 0.34 * r.w || right - left < 0.65 * r.w) return;
  lengths.sort((a, b) => a - b);
  return lengths[Math.floor(0.9 * lengths.length)] + 3;
}

function strip(o: PaperSelection, r: PixelRect, y: number) {
  let light = 0,
    ink = 0;
  for (let x = r.x; x < r.x + r.w; x++) {
    const p = 4 * (y * o.width + x);
    const lo = Math.min(o.bitmap[p], o.bitmap[p + 1], o.bitmap[p + 2]);
    const hi = Math.max(o.bitmap[p], o.bitmap[p + 1], o.bitmap[p + 2]);
    light += Number(lo > 213);
    ink += Number(hi < 155 && hi - lo >= 34);
  }
  return { light: light / r.w, ink: ink / r.w };
}

// Stop before another coloured printed strip. A dark patch in the
// illustration has no sharp, uninterrupted transition from pale stock.
function nextStrip(f: Stock, radius: number) {
  const {
    o,
    model: { bounds: r },
  } = f;
  const end = r.y + r.h;
  for (let y = end + 2; y < Math.min(o.height - 3, end + radius); y++) {
    if (strip(o, r, y).ink < 0.6) continue;
    if (strip(o, r, y - 2).light > 0.72 && strip(o, r, y + 2).ink > 0.72)
      return y - 2;
    return;
  }
}

function clearOfPeers(
  o: PaperSelection,
  b: TranslationBlock,
  bounds: PixelRect,
) {
  return o.page.blocks.every(
    (peer) =>
      peer.id === b.id ||
      !rectsTouchOrOverlap(bounds, bboxToPixelRect(peer.bbox, o.page)),
  );
}
function titleReading(b: TranslationBlock, { w, h }: PixelRect) {
  const em = b.sourceFontFacePx ?? 0;
  if (
    !b.workflowOrigin ||
    b.sourceDirection !== "horizontal" ||
    em < 35 ||
    em > 135
  )
    return;
  if (w >= 176 && w >= 1.45 * h && h >= 0.85 * em && w * h <= 600000)
    return Math.min(64, Math.round(0.7 * em));
}

function colouredRow(o: PaperSelection, row: PixelRect, y: number) {
  let n = 0,
    left = row.w,
    right = -1;
  for (let x = 0; x < row.w; x++) {
    const i = 4 * (y * o.width + row.x + x);
    const hi = Math.max(o.bitmap[i], o.bitmap[i + 1], o.bitmap[i + 2]);
    const lo = Math.min(o.bitmap[i], o.bitmap[i + 1], o.bitmap[i + 2]);
    if (hi < 140 || hi - lo < 58 || o.bitmap[i + 3] !== 255) continue;
    n++;
    left = Math.min(left, x);
    right = x;
  }
  return { n, left, right };
}

// A small neutral column on a cover can be immediately followed by
// much larger coloured type, without a second OCR box. Only act on a
// sustained new ink run that crosses the outer paste limit.
function startsNewPrint(o: PaperSelection, r: PixelRect, box: PixelRect) {
  const end = r.y + r.h;
  const stop = Math.min(o.height, end + Math.ceil(r.w * 0.8));
  let left = box.w,
    right = -1,
    strong = 0,
    inside = 0,
    beyond = 0;
  for (let y = end - Math.ceil(r.w * 0.45); y < stop; y++) {
    const row = colouredRow(o, box, y);
    if (y < end) {
      if (row.n > 0.04 * r.w) return false;
      continue;
    }
    if (row.n < 0.2 * r.w) continue;
    left = Math.min(left, row.left);
    right = Math.max(right, row.right);
    strong++;
    if (y < box.y + box.h) inside++;
    else beyond++;
  }
  return (
    right - left > r.w &&
    strong > 0.35 * r.w &&
    inside >= 3 &&
    beyond > 0.12 * r.w
  );
}

function uprightColumn(o: PaperSelection, b: TranslationBlock, r: PixelRect) {
  return (
    !!b.workflowOrigin &&
    b.sourceDirection === "vertical" &&
    !o.blockId &&
    !o.excludedBlockIds?.length &&
    r.w >= 18 &&
    r.h >= 3.5 * r.w
  );
}

export function protectFollowingColour(
  o: PaperSelection,
  b: TranslationBlock,
  plan: { modelMask: Mask; compositeMask: Mask; constraint: Mask | null },
) {
  const { modelMask, compositeMask } = plan;
  const r = modelMask.bounds,
    box = compositeMask.bounds;
  const end = r.y + r.h;
  if (
    plan.constraint !== compositeMask ||
    !uprightColumn(o, b, r) ||
    box.y >= end ||
    box.y + box.h <= end ||
    !startsNewPrint(o, r, box)
  )
    return;
  const data = compositeMask.data.slice();
  data.fill(0, (end - box.y) * box.w);
  // Taper only the outer padding. Mask ownership of every detected stroke
  // takes precedence, including an offset or italic last character.
  for (let y = Math.max(box.y, end - r.w); y < end; y++)
    for (let x = box.x; x < box.x + box.w; x++) {
      if (Math.abs(x - r.x - r.w / 2) < (end - y) * 1.5) continue;
      if (!readWindowMaskPixel(modelMask, x, y))
        data[(y - box.y) * box.w + x - box.x] = 0;
    }
  if (data.includes(1))
    plan.constraint = plan.compositeMask = { ...compositeMask, data };
}

export function measuredTitleGlow(
  o: PaperSelection,
  b: TranslationBlock,
  model: Mask,
) {
  const reach = titleReading(b, model.bounds);
  if (!reach || o.blockId || o.excludedBlockIds?.length) return;
  const f = { o, model, reach };
  if (!colourLetters(f)) return;
  const top = measuredRadius(f, -1);
  if (!top) return;
  const stripEdge = nextStrip(f, top);
  const bottom = stripEdge ? top : measuredRadius(f, 1);
  if (!bottom) return;
  const radius = Math.max(top, bottom);
  const bounds = expandRect(model.bounds, o.width, o.height, radius);
  if (stripEdge) bounds.h = Math.min(bounds.h, stripEdge - bounds.y);
  if (
    !clearOfPeers(o, b, bounds) ||
    bounds.y + bounds.h < model.bounds.y + model.bounds.h
  )
    return;
  const data = dilateBinaryMaskDisk(
    projectWindowMask(model, bounds),
    bounds.w,
    bounds.h,
    radius,
  );
  return trimWindowMask({ bounds, data });
}
