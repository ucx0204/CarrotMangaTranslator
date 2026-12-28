import { hasPrintStrokes } from "./ideogramAdjacentColumn";
import { captionParts } from "./ideogramSoundTip";
import { freeTitleArea, unmodifiedTitleBlock } from "./ideogramReviewedTitle";
import {
  linkedManualColumn,
  type ManualSoundEdit as SoundEdit,
  readManualColumn,
  type PrintedPart,
  type ColumnInk,
} from "./ideogramManualColumn";

import type { SoundGeometry, SoundWindows } from "./ideogramSideCaption";
type Rect = PrintedPart["rect"];
type Frame = { block: SoundEdit["page"]["blocks"][number]; box: Rect };
type Patch = { pixels: number[]; shade: number };
type Reader = NonNullable<SoundEdit["loadMaskArtifact"]>;

function previous(edit: SoundEdit) {
  const { page, options, working } = edit;
  const { width, height, inpaintedImagePath: path } = page;
  return (
    page.maskProvenance === "actual-mask" &&
    !!path &&
    working.assetPath === path &&
    path !== page.imagePath &&
    width * height <= 4_000_000 &&
    !options.typographySegmentation?.contextualText?.size &&
    freeTitleArea({ ...options, page, width, height })
  );
}
function isolated({ options }: SoundEdit, r: Rect) {
  return !options.typographySegmentation?.detections.some(
    ({ label, box: [x, y, b, t] }) =>
      label !== "panel" && x < r.x + r.w && y < r.y + r.h && b > r.x && t > r.y,
  );
}
function sibling(edit: SoundEdit, f: Frame, c: SoundWindows, g: SoundGeometry) {
  const p = edit.page,
    review = p.soundEffectReview;
  if (
    !review ||
    review.manualRegions.length !== 2 ||
    review.resolvedRegions.length !== 2
  )
    return;
  const peers = p.blocks.filter((v) => v !== f.block && v.textRole === "sound");
  if (
    peers.length !== 1 ||
    !linkedManualColumn(p, peers[0]) ||
    !unmodifiedTitleBlock(peers[0])
  )
    return;
  const prior = g.bboxToPixelRect(peers[0].bbox, p, "center");
  const bounds = [
    f.box,
    c.inpaintCompositeMasks[0].bounds,
    c.inpaintWindowMasks[0].bounds,
  ];
  if (!bounds.some((r) => g.rectsTouchOrOverlap(prior, r))) return prior;
}
// The actual earlier mask must fit the other reviewed word in full.
// Checking just the two block rectangles would miss old touch-ups.
function separate(mask: Uint8Array, m: ColumnInk, r: Rect) {
  const { width, mask: current } = m.image;
  if (mask.length !== current.length) return false;
  let count = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      const x = i % width,
        y = Math.floor(i / width);
      if (current[i] || x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h)
        return false;
      count++;
    }
  return count >= r.w * r.h * 0.5;
}
function character({ rect: r, data, area }: PrintedPart, m: ColumnInk) {
  const { w, pitch: d } = m;
  if (
    r.x < 3 ||
    r.x + r.w > w - 3 ||
    r.y < Math.max(3, 0.2 * d) ||
    r.y > d ||
    Math.min(r.w, r.h) < 0.9 * d ||
    Math.max(r.w, r.h) > 1.6 * d ||
    area < 0.4 * d * d
  )
    return false;
  let gone = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i])
      gone += m.erased[(r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w)];
  return gone >= 0.84 * area;
}
function contained(r: Rect, a: Rect) {
  return (
    a.x >= r.x && a.x + a.w <= r.x + r.w && a.y >= r.y && a.y + a.h <= r.y + r.h
  );
}
function inside(m: ColumnInk, r: Rect) {
  const {
    w,
    h,
    at,
    image: { result },
  } = m;
  const bits = m.raw.map((_, i) =>
    Number(result[4 * at(i % w, Math.floor(i / w)) + 1] < 205),
  );
  const pieces = captionParts(bits, w, h).filter((q) => contained(r, q.rect));
  if (pieces.length === 1) return pieces[0];
}
function sized(m: ColumnInk, r: Rect, { rect: a, area }: PrintedPart) {
  const d = m.pitch;
  return (
    a.y <= r.y + 0.1 * d &&
    a.x + a.w > r.x + 0.7 * r.w &&
    a.h > 0.35 * d &&
    a.h < 0.8 * d &&
    a.w > 0.35 * d &&
    a.w < 0.8 * d &&
    area > 0.04 * d * d &&
    area < 0.12 * d * d &&
    area < 0.4 * a.w * a.h
  );
}
// A single tapering diagonal must start on the original upper stroke,
// remain unbranched, and end inside the former character.
function diagonal(m: ColumnInk, top: PrintedPart, q: PrintedPart) {
  const { rect: r } = top,
    { rect: a, data, area } = q;
  const rows = Array.from({ length: a.h }, () => ({ sum: 0, count: 0 }));
  let matched = 0,
    dark = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const u = i % a.w,
        v = Math.floor(i / a.w),
        x = a.x + u,
        y = a.y + v;
      if (rows[v].count && !data[i - 1]) return false;
      rows[v].count++;
      rows[v].sum += u;
      if (top.data[(y - r.y) * r.w + x - r.x]) {
        matched++;
        dark += Number(m.image.result[m.at(x, y) * 4 + 1] < 140);
      }
    }
  const centers = rows.map((t) => t.sum / t.count);
  return (
    rows
      .slice(1, -1)
      .every(
        (r, i) => r.count <= Math.max(rows[i].count, rows[i + 2].count) + 1,
      ) &&
    centers[0] > 0.7 * a.w &&
    centers[a.h - 1] < 0.3 * a.w &&
    centers.every((x, i) => !i || x <= centers[i - 1] + 1) &&
    matched >= area * 0.45 &&
    matched <= area * 0.85 &&
    dark >= area * 0.35
  );
}
function ring(m: ColumnInk, q: PrintedPart) {
  const { at } = m,
    { data, rect: r } = q;
  const line = new Set<number>();
  for (let i = 0; i < data.length; i++)
    if (data[i]) line.add(at(r.x + (i % r.w), r.y + Math.floor(i / r.w)));
  const pixels = new Set<number>(line),
    paper = new Set<number>();
  for (const i of line)
    for (let y = -2; y <= 2; y++)
      for (let x = -2; x <= 2; x++) {
        const k = i + m.image.width * y + x;
        const destination =
          Math.max(Math.abs(y), Math.abs(x)) <= 1 ? pixels : paper;
        destination.add(k);
      }
  return { pixels, paper };
}
function shade(m: ColumnInk, q: PrintedPart) {
  const { pixels, paper } = ring(m, q);
  let faint = 0,
    n = 0,
    total = 0;
  for (const k of paper)
    if (!pixels.has(k)) {
      const v = m.image.result[k * 4 + 1];
      // Isolated antialiasing on otherwise blank paper is permissible.
      // A nearby original mark or a chain of faint pixels is not.
      if (
        v < 230 &&
        (v < 220 || m.image.source[k * 4 + 1] < 245 || ++faint > 1)
      )
        return;
      total += v;
      n++;
    }
  if (total >= 246 * n && n > 0)
    return { pixels: [...pixels], shade: Math.round(total / n) };
}
function runningText(m: ColumnInk) {
  const { w, pitch } = m;
  const slots = Array.from(m.text, () => 0);
  for (let i = 0; i < m.erased.length; i++) {
    const x = i % w;
    if (m.erased[i] && x > w * 0.15 && x < w * 0.85)
      slots[Math.floor(Math.floor(i / w) / pitch)]++;
  }
  return slots.every((n) => n >= pitch * pitch * 0.04);
}
function remnant(m: ColumnInk) {
  const tops = m.parts.filter((part) => character(part, m));
  if (tops.length !== 1 || !hasPrintStrokes(tops[0]) || !runningText(m)) return;
  const top = tops[0];
  const stroke = inside(m, top.rect);
  if (stroke && sized(m, top.rect, stroke) && diagonal(m, top, stroke))
    return shade(m, stroke);
}
async function confirm(
  edit: SoundEdit,
  m: ColumnInk,
  peer: Rect,
  patch: Patch,
  file: string,
  read: Reader,
) {
  const { page } = edit,
    { width, height } = m.image;
  const stamp = page.updatedAt;
  let mask: Uint8Array;
  try {
    mask = await read(file, width, height);
  } catch (_error) {
    // A missing optional proof leaves the existing edit intact.
    return;
  }
  if (
    edit.page !== page ||
    page.updatedAt !== stamp ||
    page.inpaintMaskPath !== file ||
    !previous(edit) ||
    !separate(mask, m, peer)
  )
    return;
  for (const k of patch.pixels)
    m.image.result.fill(patch.shade, 4 * k, 4 * k + 3);
}
export function finishPartialColumn(
  edit: SoundEdit,
  frames: Frame[],
  result: Buffer,
  c: SoundWindows,
  g: SoundGeometry,
) {
  const { page, options, working, loadMaskArtifact } = edit;
  const file = page.inpaintMaskPath;
  if (!file || !loadMaskArtifact || frames.length !== 1 || !previous(edit))
    return;
  const frame = frames[0],
    { box, block } = frame;
  if (!/^\p{Script=Han}/u.test(block.sourceText) || !isolated(edit, box))
    return;
  const image = {
    width: working.width,
    height: working.height,
    box,
    source: working.bitmap,
    result,
    mask: c.pageMask,
  };
  const m = readManualColumn(image, c, page, block, options, g);
  if (!m) return;
  const peer = sibling(edit, frame, c, g);
  const patch = peer && remnant(m);
  if (peer && patch)
    return confirm(edit, m, peer, patch, file, loadMaskArtifact);
}
