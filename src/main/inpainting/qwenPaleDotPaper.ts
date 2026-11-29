import { expandRect, type PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { screenRepeatOffsets } from "./qwenDotPrint";

type Crop = {
  original: Buffer;
  width: number;
  height: number;
  stencil: Uint8Array;
  inkBounds: PixelRect | null;
};
type Boundary = { active: number[]; collar: number[] };
type Shift = { dx: number; dy: number };

function paleScreenBorder(crop: Crop, pixels: number[]) {
  let dots = 0;
  let paper = 0;
  for (const i of pixels) {
    const at = 4 * i;
    const low = Math.min(
      crop.original[at],
      crop.original[at + 1],
      crop.original[at + 2],
    );
    const high = Math.max(
      crop.original[at],
      crop.original[at + 1],
      crop.original[at + 2],
    );
    if (low < 175 || high - low > 12) return false;
    if (high < 233) dots++;
    if (low > 243) paper++;
  }
  return (
    dots >= Math.max(24, pixels.length * 0.02) && paper >= pixels.length * 0.35
  );
}

function readPlate(crop: Crop, bounds: PixelRect) {
  const view = expandRect(bounds, crop.width, crop.height, 70);
  const index = (i: number) =>
    (view.y + Math.floor(i / view.w)) * crop.width + view.x + (i % view.w);
  const size = view.w * view.h;
  const tone = new Uint8Array(size);
  const plate = new Uint8Array(size);
  const selected = new Uint8Array(size);
  const dark = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const p = index(i);
    const at = 4 * p;
    const b = crop.original[at],
      g = crop.original[at + 1],
      r = crop.original[at + 2];
    tone[i] = b;
    selected[i] = Number(!!crop.stencil[p]);
    dark[i] = Number(!!selected[i] && Math.min(r, g, b) < 174);
    plate[i] = Number(
      b < 173 ||
        Math.max(b, g, r) - Math.min(b, g, r) > 12 ||
        crop.original[at + 3] !== 255,
    );
  }
  const dilate = (mask: Uint8Array, radius: number) =>
    dilateBinaryMaskDisk(mask, view.w, view.h, radius);
  const lettering = dilate(dark, 5);
  const excluded = dilate(plate, 5);
  const near = dilate(selected, 22);
  const border = dilate(selected, 5);
  const bank = tone.map((v, i) =>
    Number(!lettering[i] && !excluded[i] && v >= 178),
  );
  const train: number[] = [],
    held: number[] = [];
  for (let i = 0; i < size; i++) {
    if (!bank[i] || !near[i]) continue;
    if (border[i] && !selected[i]) held.push(i);
    else train.push(i);
  }
  return { width: view.w, bank, tone, selected, lettering, train, held, index };
}
type Plate = ReturnType<typeof readPlate>;

function donor(plate: Plate, i: number, dx: number, dy: number) {
  const x = (i % plate.width) + dx;
  const j = i + dy * plate.width + dx;
  if (x >= 0 && x < plate.width && plate.bank[j]) return j;
}

// White paper dominates a sparse screen. Both the dots and the paper must
// repeat on an independently withheld strip before using a translation.
function repeatError(plate: Plate, positions: number[], shift: Shift) {
  let dots = 0,
    dotError = 0,
    whites = 0,
    whiteError = 0;
  for (const i of positions) {
    const j = donor(plate, i, shift.dx, shift.dy);
    if (j === undefined) continue;
    const difference = Math.abs(plate.tone[i] - plate.tone[j]);
    if (plate.tone[i] < 233) {
      dots++;
      dotError += difference;
    } else if (plate.tone[i] > 243) {
      whites++;
      whiteError += difference;
    }
  }
  return dots >= 20 && whites >= 80
    ? dotError / dots + whiteError / whites
    : Infinity;
}

function screenAxes(plate: Plate) {
  const mean =
    plate.train.reduce((sum, i) => sum + plate.tone[i], 0) / plate.train.length;
  const candidates = screenRepeatOffsets(
    { width: plate.width, levels: plate.tone },
    plate.bank,
    plate.train,
    mean,
  )
    .map((shift) => ({
      ...shift,
      error: repeatError(plate, plate.train, shift),
    }))
    .filter(
      (shift) => shift.error < 11 && repeatError(plate, plate.held, shift) < 11,
    )
    .sort((a, b) => a.error - b.error);
  const first = candidates[0];
  if (!first) return;
  const second = candidates.find(
    (shift) =>
      Math.abs(shift.dx * first.dy - shift.dy * first.dx) >
      0.45 * Math.hypot(shift.dx, shift.dy) * Math.hypot(first.dx, first.dy),
  );
  if (second) return [first, second];
}

function matchingSample(plate: Plate, axes: Shift[], i: number) {
  const donors: number[] = [];
  for (const { dx, dy } of axes) {
    for (const k of [1, -1, 2, -2, 3, -3]) {
      const j = donor(plate, i, dx * k, dy * k);
      if (j !== undefined) donors.push(j);
    }
  }
  if (donors.length < 2) return;
  donors.sort((a, b) => plate.tone[a] - plate.tone[b]);
  return donors[Math.floor((donors.length - 1) / 2)];
}

/** A broad OCR rectangle can enclose clean printed dots as well as dark text.
 * Copy exposed scan pixels at the same phase and retain the untouched dots. */
export function restoreQwenPaleDotPaper(crop: Crop, boundary: Boundary) {
  const bounds = crop.inkBounds;
  if (
    !bounds ||
    boundary.active.length < 0.85 * bounds.w * bounds.h ||
    !paleScreenBorder(crop, boundary.collar)
  )
    return;
  const plate = readPlate(crop, bounds);
  const axes = screenAxes(plate);
  if (!axes) return;
  const out = Buffer.from(crop.original);
  let changed = 0;
  for (let i = 0; i < plate.tone.length; i++) {
    if (!plate.lettering[i] || !plate.selected[i]) continue;
    const from = matchingSample(plate, axes, i);
    if (from === undefined) return;
    const a = 4 * plate.index(from),
      b = 4 * plate.index(i);
    crop.original.copy(out, b, a, a + 3);
    if (Math.abs(plate.tone[from] - plate.tone[i]) > 32) changed++;
  }
  if (changed >= 8) return out;
}
