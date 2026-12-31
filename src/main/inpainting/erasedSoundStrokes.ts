import { savedEvidence } from "../runtimeSupport/nativeSoundPaper";
import { erasedPrintedField } from "./erasedPrintedField";
import { erasedScreenPrint, type SavedSoundFrame } from "./screenedSoundCells";
import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";

type Mark = { rect: PixelRect; area: number };

type Piece = ReturnType<typeof maskComponents>[number];

// A tight selection can put the tip of a bent brush stroke exactly on
// its first or last pixel. A rule usually runs along the border or exits
// elsewhere. Only accept a short interior contact with both arms turning
// back into the selection. This is a retry signal, never a writable mask.
export function retainedSoundMark(
  { rect: r, area, data }: Piece,
  box: PixelRect,
) {
  const left = r.x === 0,
    top = r.y === 0;
  const right = r.x + r.w === box.w,
    bottom = r.y + r.h === box.h;
  const edges = Number(left) + Number(right) + Number(top) + Number(bottom);
  if (!edges) return true;
  if (edges !== 1 || area < r.w * r.h * 0.09 || area > r.w * r.h * 0.6)
    return false;
  const vertical = left || right;
  const span = vertical ? r.h : r.w;
  const depth = vertical ? r.w : r.h;
  if (span < 12 || depth < Math.max(6, span * 0.24)) return false;
  const at = (along: number, into: number) => {
    const d = left || top ? into : depth - 1 - into;
    return data[vertical ? along * r.w + d : d * r.w + along];
  };
  return grazeAtBend(span, depth, at);
}

function grazeAtBend(
  span: number,
  depth: number,
  at: (along: number, into: number) => number,
) {
  let first = 0,
    last = span - 1;
  while (first < span && !at(first, 0)) first++;
  while (last > first && !at(last, 0)) last--;
  if (
    first < span * 0.18 ||
    last >= span * 0.82 ||
    last - first + 1 > span * 0.14
  )
    return false;
  for (let i = 0; i < depth * 0.28; i++)
    if (at(0, i) || at(span - 1, i)) return false;
  return true;
}

function darkPixels(data: Buffer, n: number, level: number) {
  const selected = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (data[4 * i + 1] < level) selected[i] = 1;
  return selected;
}

function near(a: Mark, b: Mark) {
  const u = a.rect,
    v = b.rect;
  const gap = Math.max(
    u.x - v.x - v.w,
    v.x - u.x - u.w,
    u.y - v.y - v.h,
    v.y - u.y - u.h,
  );
  return gap < Math.max(v.w, v.h) && a.area >= 0.15 * b.area;
}

function coverage(
  part: Piece,
  { x, y, w }: PixelRect,
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  width: number,
) {
  const r = part.rect;
  let changed = 0,
    intact = 0;
  for (let i = 0; i < part.data.length; i++) {
    if (!part.data[i]) continue;
    const cx = r.x + (i % r.w),
      cy = r.y + Math.floor(i / r.w);
    const j = (cy * w + cx) * 4 + 1;
    const diff = Math.abs(before[j] - after[j]);
    if (diff > 28 && mask[(y + cy) * width + x + cx]) changed++;
    if (diff < 10) intact++;
  }
  return { changed: changed / part.area, intact: intact / part.area };
}

// A masked change to one patch of background cannot establish that the
// source is gone. Require several original strokes to have disappeared
// inside the saved mask. A comparable intact stroke next to them vetoes
// reuse, even if the rest of the frame is blank or an old receipt exists.
export function erasedSoundStrokes(
  box: PixelRect,
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  width: number,
) {
  const snapshot = { box, before, after, mask, width };
  return (
    (box.w * box.h <= 500_000 && erasedDarkStrokes(snapshot)) ||
    erasedPrintedField(snapshot)
  );
}

function erasedDarkStrokes(snapshot: SavedSoundFrame) {
  const status = savedEvidence("savedDarkStrokes", snapshot);
  if (status !== undefined)
    return status === 1 || (status === 2 && erasedScreenPrint(snapshot));
  const {
      box: { w, h },
      before,
    } = snapshot,
    n = w * h;
  const dark = darkPixels(before, n, 115);
  const pieces = maskComponents(dark, w, h, Math.max(26, n * 0.002));
  const { cleared, remaining, removed, joined } = classifyMarks(
    snapshot,
    pieces,
  );
  if (cleared.length < 2 || removed < 0.01 * n)
    return (
      singleBacking(snapshot, pieces) ||
      (joined && !remaining.length && erasedScreenPrint(snapshot))
    );
  const strokes = remaining.filter((p) => cleared.some((q) => near(p, q)));
  return strokes.length === 0 || emptiedBacking(snapshot, strokes);
}

function classifyMarks(
  { box, before, after, mask, width }: SavedSoundFrame,
  pieces: Piece[],
) {
  const { w, h } = box,
    n = w * h;
  const cleared: Mark[] = [],
    remaining: Piece[] = [];
  let removed = 0,
    joined = false;
  for (const p of pieces) {
    const { changed, intact } = coverage(p, box, before, after, mask, width);
    const r = p.rect;
    if (changed > 0.62 && intact < 0.2) {
      if (r.w < 0.78 * w && r.h < 0.78 * h) {
        removed += p.area;
        cleared.push(p);
      } else if (p.area > 0.06 * n) joined = true;
    } else if (intact > 0.4 && retainedSoundMark(p, box)) remaining.push(p);
  }

  return { cleared, remaining, removed, joined };
}

// A strip of reverse lettering still has dark ink after all its light
// letters have been removed. Require one solid backing with an unbroken
// centre line, independent of the gaps between the original glyphs.
function symmetricSlice(at: (k: number) => number, across: number) {
  let a = 0,
    b = across - 1;
  while (a < across && !at(a)) a++;
  while (b > a && !at(b)) b--;
  if (a >= across || Math.abs(a + b + 1 - across) > 0.14 * across) return false;
  for (let k = a; k <= b; k++) if (!at(k)) return false;
  return true;
}
function solidBacking(p: Piece) {
  const { w, h } = p.rect,
    along = Math.max(w, h),
    across = Math.min(w, h);
  if (across < 24 || along < 1.8 * across || p.area < 0.58 * w * h)
    return false;
  for (let j = 0; j < along; j++) {
    const at = (k: number) => p.data[w >= h ? k * w + j : j * w + k];
    if (!symmetricSlice(at, across)) return false;
  }
  return true;
}

function carries(p: Piece, stroke: Piece) {
  const { rect: r } = stroke,
    b = p.rect,
    left = r.x - b.x,
    top = r.y - b.y;
  if (left < 0 || top < 0 || left + r.w > b.w || top + r.h > b.h) return false;
  let covered = 0;
  for (let i = 0; i < stroke.data.length; i++) {
    if (stroke.data[i])
      covered += p.data[(top + Math.floor(i / r.w)) * b.w + left + (i % r.w)];
  }
  return covered >= 0.985 * stroke.area;
}

function reverseLetters(p: Piece, cells: Uint8Array) {
  const { w, h } = p.rect,
    minor = Math.min(w, h),
    long = Math.max(w, h);
  const bodies = maskComponents(
    cells,
    w,
    h,
    Math.max(16, 0.025 * minor * minor),
  ).filter(
    ({ rect: r }) =>
      Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) >= 1 &&
      Math.min(r.w, r.h) > 0.12 * minor &&
      Math.max(r.w, r.h) > 0.28 * minor,
  );
  const centres = bodies.map(({ rect: r }) =>
    w >= h ? r.x + r.w / 2 : r.y + r.h / 2,
  );
  return (
    bodies.length >= 2 &&
    Math.max(...centres) - Math.min(...centres) > 0.44 * long
  );
}

function contrast(
  image: Buffer,
  k: number,
  background: ArrayLike<number>,
  at = 0,
) {
  return Math.max(
    Math.abs(image[k] - background[at]),
    Math.abs(image[k + 1] - background[at + 1]),
    Math.abs(image[k + 2] - background[at + 2]),
  );
}

function localPixel(f: SavedSoundFrame, r: PixelRect, i: number) {
  return 4 * ((r.y + Math.floor(i / r.w)) * f.box.w + r.x + (i % r.w));
}

function support(area: number, untouched: number, light: number) {
  return (
    untouched >= 0.18 * area && light >= 0.08 * area && light <= 0.52 * area
  );
}

function backingColor(f: SavedSoundFrame, p: Piece) {
  const { rect: r } = p;
  let n = 0;
  const rgb = [0, 0, 0],
    letters = new Uint8Array(p.data.length);
  let light = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const j = localPixel(f, r, i),
      a = f.before,
      b = f.after;
    if (a[j + 3] !== 255 || b[j + 3] !== 255) return;
    const x = f.box.x + r.x + (i % r.w),
      y = f.box.y + r.y + Math.floor(i / r.w);
    if (!f.mask[y * f.width + x]) {
      if (contrast(a, j, b, j) > 2) return;
      for (let c = 0; c < 3; c++) rgb[c] += b[j + c];
      n++;
    }
    if (Math.min(a[j], a[j + 1], a[j + 2]) < 181 || !inset(p, i)) continue;
    if (a[j + 1] - b[j + 1] < 65) return;
    letters[i] = 1;
    light++;
  }
  if (support(p.area, n, light))
    return { letters, rgb: rgb.map((v) => Math.round(v / n)) };
}

function inset(p: Piece, i: number) {
  const w = p.rect.w;
  return (
    interior(p, i) &&
    interior(p, i - 1) &&
    interior(p, i + 1) &&
    interior(p, i - w) &&
    interior(p, i + w)
  );
}
function interior(p: Piece, i: number) {
  const w = p.rect.w,
    a = p.data;
  return (
    i % w > 0 && i % w < w - 1 && a[i - 1] && a[i + 1] && a[i - w] && a[i + w]
  );
}

// A few edge samples can be antialiased. Inside the plate, reject a
// surviving letter or even a small connected speck of another colour.
function repainted(f: SavedSoundFrame, p: Piece) {
  const known = backingColor(f, p);
  if (!known || !reverseLetters(p, known.letters)) return false;
  const { letters, rgb } = known;
  let stable = 0;
  const specks = new Uint8Array(p.data.length);
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const delta = contrast(f.after, localPixel(f, p.rect, i), rgb);
    if (letters[i] && delta > 14) return false;
    if (delta <= 8) stable++;
    if (delta > 19 && interior(p, i)) specks[i] = 1;
  }
  return (
    stable >= 0.92 * p.area &&
    !maskComponents(specks, p.rect.w, p.rect.h, 4).length
  );
}

function emptiedBacking(f: SavedSoundFrame, strokes: Piece[]) {
  const { w, h } = f.box;
  const matte = darkPixels(f.after, w * h, 145);
  const parts = maskComponents(matte, w, h, Math.max(48, 0.00045 * w * h));
  const flat = parts.find(
    (p) =>
      p.area >= 0.008 * w * h &&
      strokes.every((s) => carries(p, s)) &&
      solidBacking(p) &&
      repainted(f, p),
  );
  if (!flat) return false;
  return !parts.some(
    (p) =>
      p !== flat &&
      p.area > 0.12 * p.rect.w * p.rect.h &&
      retainedSoundMark(p, f.box) &&
      coverage(p, f.box, f.before, f.after, f.mask, f.width).intact > 0.4,
  );
}

// A reviewed selection may hold only a run of reversed letters. In that
// case the backing itself must dominate the frame, and the same original
// ink has to account for it before and after erasing the light letters.
function singleBacking(f: SavedSoundFrame, pieces: Piece[]) {
  const { w, h } = f.box;
  const plate = pieces.find(
    (p) => p.area > 0.24 * w * h && p.rect.w > 0.68 * w && p.rect.h > 0.68 * h,
  );
  return !!plate && emptiedBacking(f, [plate]);
}
