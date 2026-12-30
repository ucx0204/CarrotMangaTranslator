import type { contourArc, ContourField as Field } from "./dialogueContourTrace";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  expandRect,
  pointInRect,
  type PixelRect as Rect,
} from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { screenRepeatOffsets, matchingDot } from "./qwenDotPrint";

type Curve = NonNullable<ReturnType<typeof contourArc>>;
type Lane = { word: Rect; peers: Rect[]; print: Mask; sign: number };
type Screen = {
  width: number;
  gray: Uint8Array;
  bank: Uint8Array;
  points: number[];
};

function neutral(pixels: Buffer, i: number) {
  const k = i * 4,
    v = pixels[k + 1];
  return (
    pixels[k + 3] === 255 &&
    Math.abs(pixels[k] - v) <= 4 &&
    Math.abs(pixels[k + 2] - v) <= 4
  );
}

export function admitted(
  f: Field,
  peers: Rect[],
  x: number,
  y: number,
  i: number,
) {
  return (
    !f.protectedMask?.[i] &&
    !peers.some((b) => pointInRect({ x, y }, b)) &&
    neutral(f.original, i) &&
    neutral(f.result, i)
  );
}

function nearby(i: number, w: number, match: (p: number) => boolean) {
  for (let row = -1; row <= 1; row++) {
    const p = i + row * w;
    if (match(p - 1) || match(p) || match(p + 1)) return true;
  }
  return false;
}

// The page mask records actual edits. A white pixel inside the measured
// side glyph's halo stays white. Count it for the contour only when this
// same glyph owns an adjacent change. Do not expand the saved erase mask.
export function coveredPixel(f: Field, i: number) {
  if (f.changed[i]) return true;
  if (
    !f.readingBounds ||
    f.original[4 * i + 1] !== 255 ||
    f.result[4 * i + 1] !== 255
  )
    return false;
  const w = f.page.width;
  const owned = (p: number) => !!read(f.owner, p % w, Math.floor(p / w));
  return owned(i) && nearby(i, w, (p) => !!f.changed[p] && owned(p));
}

export function touchesEdit(f: Field, i: number, corners: boolean) {
  const m = f.changed,
    w = f.page.width;
  // The final antialiased pixel of a verified margin reading can touch
  // the removal mask at just one corner. Never grow the reading bounds.
  if (corners) return nearby(i, w, (p) => coveredPixel(f, p));
  return Boolean(m[i] || m[i - 1] || m[i + 1] || m[i - w] || m[i + w]);
}

function rows(r: Rect, arcs: Curve[], sign: number) {
  const left = new Float64Array(r.h).fill(Infinity),
    right = new Float64Array(r.h).fill(-Infinity);
  for (const p of arcs.flatMap((arc) => arc.points)) {
    for (const y of [Math.floor(p.y) - r.y, Math.ceil(p.y) - r.y]) {
      if (y < 0 || y >= r.h) continue;
      left[y] = Math.min(left[y], p.x);
      right[y] = Math.max(right[y], p.x);
    }
  }
  return (row: number, x: number) => {
    const cap = row + r.y < arcs[0].p.y;
    if (left[row] > right[row]) return false;
    if ((cap || sign < 0) && x < left[row]) return false;
    return !((cap || sign > 0) && x > right[row]);
  };
}

// The rasterizer also has to span a short, originally white knockout at
// the cusp. This authorization is clipped to the selected reading.
function supportsPen(f: Field, upper: Curve, x: number, y: number, i: number) {
  return (
    read(f.owner, x, y) ||
    (f.original[4 * i + 1] >= 207 && f.result[4 * i + 1] >= 207) ||
    Math.hypot(x - upper.p.x, y - upper.p.y) < upper.p.width
  );
}

// Clear only changed pixels on the interior. Do not remove unaffected ink
// spilling into the word from another illustration.
function innerPaper(f: Field, lane: Lane, arcs: Curve[]) {
  const { word: r, peers } = lane,
    inside = rows(r, arcs, lane.sign);
  const data = new Uint8Array(r.w * r.h);
  for (let j = 0; j < data.length; j++) {
    const row = Math.floor(j / r.w),
      y = r.y + row,
      x = r.x + (j % r.w),
      i = y * f.page.width + x;
    if (!admitted(f, peers, x, y, i)) continue;
    if (supportsPen(f, arcs[0], x, y, i)) data[j] = 1;
    if (!f.changed[i] || !inside(row, x)) continue;
    const a = f.original[4 * i + 1],
      b = f.result[4 * i + 1];
    if (a < 205 && Math.abs(a - b) < 2 && !read(lane.print, x, y)) continue;
    f.result.fill(255, 4 * i, 4 * i + 3);
  }
  return { bounds: r, data };
}

// A small mean error on almost-white paper does not prove a repeating
// screen. Verify contrast and individual dot positions on withheld pixels.
function heldOut(
  s: Screen,
  held: number[],
  read: (i: number) => number | undefined,
  center: number,
) {
  let xx = 0,
    yy = 0,
    xy = 0,
    error = 0,
    n = 0,
    dots = 0,
    dotError = 0;
  for (const i of held) {
    const j = read(i);
    if (j === undefined) continue;
    const a = s.gray[i] - center,
      b = s.gray[j] - center;
    xx += a * a;
    yy += b * b;
    xy += a * b;
    n++;
    error += Math.abs(a - b);
    if (a < -30) {
      dots++;
      dotError += Math.abs(a - b);
    }
  }
  const correlation = xy / Math.sqrt(Math.max(1, xx * yy));
  return (
    n > 0.94 * held.length &&
    dots >= 30 &&
    dotError < 18 * dots &&
    error < (correlation > 0.9 ? 12 : 10) * n &&
    correlation > 0.84
  );
}

export function measuredDots(s: Screen) {
  const { points, bank, width, gray } = s;
  if (points.length < 1300) return;
  // Withhold small areas instead of every fifth sample, which can put
  // exactly one phase of a regularly printed dot grid in the test set.
  const held: number[] = [],
    train: number[] = [];
  for (const i of points) {
    const tile = Math.floor((i % width) / 7) + 2 * Math.floor(i / width / 9);
    (tile % 5 === 1 ? held : train).push(i);
  }
  for (const i of held) bank[i] = 0;
  const center = train.reduce((acc, i) => acc + gray[i], 0) / train.length;
  if (center < 168 || center > 244) return;
  const shifts = screenRepeatOffsets(
    { width, levels: gray },
    bank,
    train,
    center,
  );
  const a = shifts[0];
  if (
    !a ||
    !shifts.some(
      (b) =>
        Math.abs(a.dx * b.dx + a.dy * b.dy) <
        0.3 * Math.hypot(a.dx, a.dy) * Math.hypot(b.dx, b.dy),
    )
  )
    return;
  const read = (i: number) => matchingDot(s, bank, shifts, i);
  if (!heldOut(s, held, read, center)) return;
  for (const i of held) bank[i] = 1;
  return read;
}

function outsideRoof(arcs: Curve[], r: Rect) {
  const y = new Float64Array(r.w).fill(Infinity);
  for (const p of arcs.flatMap((a) => a.points)) {
    const radius = p.width * 0.5 + 0.3;
    for (let k = Math.ceil(p.x - radius); k <= p.x + radius; k++) {
      const i = k - r.x;
      if (i < 0 || i >= r.w) continue;
      y[i] = Math.min(
        y[i],
        p.y - Math.sqrt(Math.max(0, radius ** 2 - (k - p.x) ** 2)),
      );
    }
  }
  return y;
}

function missingDot(changed: number, near: number, shade: number) {
  return changed || (near && shade >= 222);
}

// The margin above a balloon can give a long sample of the dots. Keep
// the side margin narrow so a neighbouring panel is not part of the bank.
function sampleBank(
  x: number,
  word: Rect,
  pad: number,
  value: number,
  near: number,
  changed: number,
) {
  return (
    x >= word.x - pad &&
    x < word.x + word.w + pad &&
    value >= 69 &&
    !near &&
    !changed
  );
}

function samples(f: Field, lane: Lane, arcs: Curve[]) {
  const { word, sign, peers } = lane;
  const crop = { ...word, h: Math.round(arcs[1].q.y - word.y) };
  const r = expandRect(crop, f.page.width, f.page.height, 24);
  const roof = outsideRoof(arcs, r);
  const gray = new Uint8Array(r.w * r.h),
    bank = new Uint8Array(gray.length);
  const near = dilateBinaryMaskDisk(
    projectWindowMask(lane.print, r),
    r.w,
    r.h,
    Math.ceil(arcs[0].p.width * 1.8),
  );
  const targets = [],
    points = [];
  const pad = Math.ceil(arcs[0].p.width * 1.5);
  for (let j = 0; j < gray.length; j++) {
    const col = j % r.w,
      x = r.x + col,
      y = r.y + Math.floor(j / r.w),
      i = y * f.page.width + x;
    if ((x - arcs[0].p.x) * sign < 0 || y >= roof[col] || y > arcs[1].p.y + 20)
      continue;
    if (!admitted(f, peers, x, y, i)) continue;
    const value = f.original[4 * i + 1];
    gray[j] = value;
    if (sampleBank(x, word, pad, value, near[j], f.changed[i])) {
      bank[j] = 1;
      points.push(j);
    } else if (
      pointInRect({ x, y }, word) &&
      missingDot(f.changed[i], near[j], value)
    ) {
      targets.push({ i, j });
    }
  }
  return { targets, points, width: r.w, gray, bank };
}

function restoreScreen(f: Field, lane: Lane, arcs: Curve[]) {
  const s = samples(f, lane, arcs);
  const match = measuredDots(s);
  if (!match) return;
  for (const { i, j } of s.targets) {
    const sample = match(j);
    if (sample === undefined) continue;
    const level = s.gray[sample];
    if (!f.changed[i] && s.gray[j] - level < 12) continue;
    f.result.fill(level, 4 * i, 4 * i + 3);
    f.changed[i] = 1;
  }
}

export function restoreContourBanks(f: Field, lane: Lane, arcs: Curve[]) {
  const owner = innerPaper(f, lane, arcs);
  restoreScreen(f, lane, arcs);
  return owner;
}
