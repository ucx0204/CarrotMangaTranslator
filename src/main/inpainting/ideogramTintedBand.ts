import type { PixelRect as Rect } from "./maskGeometry";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { screenLuma } from "./ideogramScreen";
import { nativeInkSampler } from "./ideogramSoundTip";
import {
  separateManualColumn,
  sharesInkBytes,
  type ManualSoundEdit,
} from "./ideogramManualColumn";
import { distinctHistory } from "./ideogramTitleRow";
import { freeTitleArea } from "./ideogramReviewedTitle";
import {
  originalHorizontalSelection,
  hasSoundContext,
  type SoundGeometry,
  type SoundImage as Page,
  type SoundWindows as Selection,
} from "./ideogramSideCaption";
type Frame = { box: Rect; block: ManualSoundEdit["page"]["blocks"][number] };
type Line = { start: number; end: number; white: boolean };
type Band = Page & { strip: Rect };
const channels = [0, 1, 2];

function edge(f: Page, y: number) {
  const {
    source: s,
    box: { x, w },
  } = f;
  let pale = 0,
    white = 0;
  for (let u = 0; u < w; u++) {
    const i = 4 * (y * f.width + x + u);
    if (s[i + 3] !== 255) return;
    pale += Number(screenLuma(s, i) > 212);
    white += Number(Math.min(s[i], s[i + 1], s[i + 2]) > 212);
  }
  return pale > 0.86 * w ? white > 0.79 * w : undefined;
}
function sampleBounds(f: Page) {
  const { x, y, w, h } = f.box;
  const d = Math.ceil(h * 0.64);
  const start = Math.max(0, y - d);
  return { x, y: start, w, h: Math.min(f.height, y + h + d) - start };
}
function borders(f: Page) {
  const { y, h } = sampleBounds(f);
  const list: Line[] = [];
  for (let v = y; v < y + h; v++) {
    const white = edge(f, v);
    if (white === undefined) continue;
    const prev = list.at(-1);
    if (prev && prev.white === white && prev.end === v) prev.end++;
    else list.push({ start: v, end: v + 1, white });
    if (list.length > 4) return;
  }
  return bandRows(list);
}
function bandRows(list: Line[]) {
  if (list.length !== 4) return;
  const [a, b, c, e] = list;
  if (!a.white || b.white || c.white || !e.white) return;
  const size = a.end - a.start,
    spread = b.start - a.end;
  if (
    size < 3 ||
    size > 12 ||
    Math.abs(e.end - e.start - size) > 1 ||
    spread < 2 ||
    Math.abs(spread - (e.start - c.end)) > 2
  )
    return;
  return { y: b.end + Math.ceil(size / 2), end: c.start };
}

function strip(f: Page) {
  const lines = borders(f);
  if (!lines) return;
  const { y, end } = lines,
    h = end - y;
  const { box: b } = f;
  if (h < 24 || h > 86 || y + 2 < b.y || end - 2 > b.y + b.h || h < 0.6 * b.h)
    return;
  return { ...b, y, h };
}

function white(s: Buffer, i: number) {
  return Math.min(s[i], s[i + 1], s[i + 2]) >= 196;
}
// Require detached light print across the full strip and a clean verified
// response. Both sampling bands must contain the original translucent ink.
function edgeTone(s: Buffer, i: number) {
  return (
    Math.max(s[i], s[i + 1], s[i + 2]) - Math.min(s[i], s[i + 1], s[i + 2]) > 48
  );
}
function lettering(f: Band, owner: Mask) {
  const {
    strip: { x, y, w, h },
    source: s,
    result: r,
  } = f;
  const ink = new Uint32Array(8),
    covered = nativeInkSampler(owner);
  let dark = 0,
    color = 0,
    edges = 0;
  for (let j = 0; j < h; j++)
    for (let u = 0; u < w; u++) {
      const k = (y + j) * f.width + x + u,
        i = k * 4;
      if (
        !covered(x + u, y + j) ||
        !f.mask[k] ||
        s[i + 3] !== 255 ||
        r[i + 3] !== 255
      )
        return false;
      const printed = white(s, i);
      if (printed && atEdge(j, h)) return false;
      if (printed) ink[Math.floor((8 * u) / w)]++;
      if (white(r, i)) dark++;
      if (atSample(j, h)) {
        edges++;
        color += Number(edgeTone(s, i));
      }
    }
  return validPrint(ink, w * h, dark, color, edges);
}
function atEdge(j: number, h: number) {
  return j <= 3 || j >= h - 4;
}
function atSample(j: number, h: number) {
  return j <= 3 || j >= h - 5;
}
function validPrint(
  ink: Uint32Array,
  area: number,
  dark: number,
  color: number,
  edges: number,
) {
  return (
    dark < 0.02 * area &&
    color > 0.85 * edges &&
    ink.every((n) => n > area * 0.003 && n < area * 0.06)
  );
}

function sample(f: Band, row: number, k: number) {
  const {
    strip: { x, y, w },
    source: s,
    result: r,
  } = f;
  let a = 0,
    b = 0,
    aa = 0,
    bb = 0,
    ab = 0,
    loss = 0;
  for (let v = row - 1; v <= row + 1; v++)
    for (let u = 0; u < w; u++) {
      const p = 4 * ((v + y) * f.width + x + u) + k;
      const origin = s[p],
        under = r[p];
      a += origin;
      b += under;
      aa += origin * origin;
      bb += under * under;
      ab += origin * under;
      loss += (origin - under) ** 2;
    }
  const n = 3 * w;
  return {
    gain: bb - (b * b) / n,
    cross: ab - (a * b) / n,
    base: aa - (a * a) / n,
    loss,
  };
}
// Measure how much of the underlying scene remains visible in each edge.
// Reject opaque stock, an unrelated drawing or an already matched colour.
function transmission(f: Band) {
  let gain = 0,
    cross = 0,
    base = 0,
    loss = 0;
  const { w, h } = f.strip;
  for (const row of [2, h - 4])
    for (const k of channels) {
      const a = sample(f, row, k);
      gain += a.gain;
      cross += a.cross;
      base += a.base;
      loss += a.loss;
    }
  const weight = cross / gain;
  if (!(
    weight > 0.16 &&
    weight < 0.85 &&
    gain > 18 * w * 64 &&
    cross * weight > 0.25 * base
  ))
    return;
  const mse = (base - weight * cross) / (18 * w);
  if (
    mse < 16 * 16 &&
    loss > 9 * (base - weight * cross) &&
    loss > 18 * w * 24 ** 2
  )
    return weight;
}

function median(f: Band, data: Buffer, row: number, u: number, k: number) {
  const { x, y, w } = f.strip,
    values: number[] = [];
  for (let v = row - 1; v <= row + 1; v++)
    for (let t = Math.max(0, u - 3); t <= Math.min(w - 1, u + 3); t++)
      values.push(data[4 * ((y + v) * f.width + x + t) + k]);
  return values.sort((a, b) => a - b)[values.length >> 1];
}
function tint(f: Band, row: number, k: number, weight: number) {
  const { w, h } = f.strip,
    d = Math.round(0.35 * h);
  const raw = Float32Array.from(
    { length: w },
    (_, u) =>
      median(f, f.source, row, u, k) - weight * median(f, f.result, row, u, k),
  );
  return raw.map((_, x) => {
    let sum = 0,
      n = 0;
    for (let t = Math.max(0, x - d); t <= Math.min(w - 1, x + d); t++) {
      const j = d + 1 - Math.abs(x - t);
      sum += j * raw[t];
      n += j;
    }
    return sum / n;
  });
}

function shade(f: Band, weight: number) {
  const {
    strip: { x, y, w, h },
    source: s,
    result: r,
  } = f;
  const top = channels.map((k) => tint(f, 2, k, weight)),
    bottom = channels.map((k) => tint(f, h - 4, k, weight));
  for (let j = 0; j < f.box.h; j++)
    for (let u = 0; u < w; u++) {
      const a = f.box.y + j,
        v = a - y,
        p = a * f.width + x + u;
      if (!f.mask[p]) continue;
      const t = Math.max(0, Math.min(1, (v - 2) / (h - 6)));
      const amount = Math.max(
        0,
        Math.min(1, (v - 1) / 4, (h - 3 - v) / 4, u / 6, (w - 1 - u) / 6),
      );
      for (let k = 0; k < 3; k++) {
        const i = 4 * p + k;
        const pred = (1 - t) * top[k][u] + t * bottom[k][u] + weight * r[i];
        const color = Math.max(0, Math.min(255, Math.round(pred)));
        r[i] = Math.round((1 - amount) * s[i] + amount * color);
      }
      if (s.readUInt32LE(4 * p) === r.readUInt32LE(4 * p)) f.mask[p] = 0;
    }
}

function measure(image: Page, owner: Mask) {
  const { w, h } = image.box;
  if (h < 24 || h > 120 || w < 6 * h || w * h > 175000) return;
  const r = strip(image);
  if (!r) return;
  const field = { ...image, strip: r };
  if (!lettering(field, owner)) return;
  const weight = transmission(field);
  if (weight !== undefined) return { field, weight };
}

export function preserveTintedBand(image: Page, owner: Mask) {
  const band = measure(image, owner);
  if (band) shade(band.field, band.weight);
}

export function tintedWindow(c: Selection, i: number) {
  return (
    !c.inpaintWindowGroupIds[i].length &&
    c.inpaintWindowMasks[i] === c.inpaintCompositeMasks[i] &&
    !c.inpaintWindowConstraints[i] &&
    c.inpaintCompositeFeatherPx[i] > 0
  );
}

function separateWindow(c: Selection) {
  const owner = c.inpaintCompositeMasks[0];
  return (
    c.validationBlockIds.length === 1 &&
    c.inpaintCompositeMasks.length === 1 &&
    c.inpaintWindowMasks.length === 1 &&
    c.validationWindowMasks[0] === owner &&
    !c.titleRow &&
    !c.coverChecks &&
    c.reviewedTitle === undefined &&
    c.inpaintSpeechBubbleWindows[0] === false &&
    tintedWindow(c, 0) &&
    c.inpaintWindowConstraints[0] === null
  );
}

// Shading can restore a narrow margin outside the inner strip. Require
// ownership and opacity over that margin too on a previously edited page.
function wholeFrame(f: Page, owner: Mask) {
  const { x, y, w, h } = f.box,
    read = nativeInkSampler(owner);
  if (sharesInkBytes(f.mask, owner.data)) return false;
  for (let v = y; v < y + h; v++)
    for (let u = x; u < x + w; u++) {
      const k = v * f.width + u;
      if (
        !read(u, v) ||
        !f.mask[k] ||
        f.source[4 * k + 3] !== 255 ||
        f.result[4 * k + 3] !== 255
      )
        return false;
    }
  return true;
}

export function separateSelection(
  edit: ManualSoundEdit,
  frame: Frame,
  g: SoundGeometry,
) {
  const { page, options: o } = edit,
    { box, block } = frame;
  const { width, height } = page;
  const seg = o.typographySegmentation;
  return (
    seg &&
    !block.workflowOrigin &&
    !!block.sourceText.trim() &&
    !hasSoundContext(o) &&
    freeTitleArea({ ...o, page, width, height }) &&
    originalHorizontalSelection(page, block, o) &&
    !seg.detections.some(
      ({ label, box: [x, y, r, b] }) =>
        label !== "panel" &&
        x < box.x + box.w &&
        y < box.y + box.h &&
        r > box.x &&
        b > box.y,
    ) &&
    separateManualColumn(page, block, box, g)
  );
}

// Only a band confirmed by the same print and transmission tests as a first
// edit can request the previous mask. Include the sampled rules in the check.
async function confirm(edit: ManualSoundEdit, field: Band, weight: number) {
  const { page, working } = edit;
  const image = page.inpaintedImagePath;
  try {
    if (!(await distinctHistory(edit, sampleBounds(field)))) return;
  } catch (_error) {
    // History is optional evidence for colour recovery.
    return;
  }
  if (
    edit.page === page &&
    page.inpaintedImagePath === image &&
    working.assetPath === image &&
    page.maskProvenance === "actual-mask"
  )
    shade(field, weight);
}

export function finishReviewedBand(
  edit: ManualSoundEdit,
  frames: Frame[],
  result: Buffer,
  c: Selection,
  geometry: SoundGeometry,
) {
  const { page, working } = edit;
  if (
    !page.inpaintedImagePath ||
    page.inpaintedImagePath === page.imagePath ||
    page.maskProvenance !== "actual-mask" ||
    page.width * page.height > 4_000_000 ||
    frames.length !== 1 ||
    !separateWindow(c)
  )
    return;
  const { box } = frames[0];
  const field = {
    box,
    width: page.width,
    height: page.height,
    source: working.bitmap,
    result,
    mask: c.pageMask,
  };
  const owner = c.inpaintCompositeMasks[0],
    band = measure(field, owner);
  if (
    band &&
    separateSelection(edit, frames[0], geometry) &&
    wholeFrame(field, owner)
  )
    return confirm(edit, band.field, band.weight);
}
