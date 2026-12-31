import { tryLetterCoverage } from "../runtimeSupport/nativeLettering";
import type { PNG } from "pngjs";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

export const TEMPLATE = 1;
export const OUTPUT = 2;

function strength(data: Uint8Array, p: number, chroma: boolean) {
  return chroma
    ? Math.max(data[p], 255 - data[p + 1], data[p + 2])
    : 255 - Math.min(data[p], data[p + 1], data[p + 2]);
}
// Compare the actual model reference, before any hollow engraving or colored
// finish. Each cell covers roughly 1/64 of the shorter side. Keep a blank
// margin so that a component reaching the edge is still visited.
function inkGrid({ width: w, height: h }: PNG) {
  const step = Math.max(4, Math.round(Math.min(w, h) / 64));
  const cols = 2 + Math.ceil(w / step),
    rows = 2 + Math.ceil(h / step);
  return { step, cols, size: cols * rows };
}

function sampleInk(
  guide: PNG,
  layer: PNG,
  chroma: boolean,
  { step, cols, size }: ReturnType<typeof inkGrid>,
  scratch: Uint8Array,
) {
  const { width: w, height: h, data } = guide;
  const cells = scratch.subarray(size * 5, size * 6).fill(0);
  for (let y = 0; y < h; y++) {
    const offset = (1 + Math.floor(y / step)) * cols + 1;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const bits =
        (strength(data, p, chroma) >= 64 ? TEMPLATE : 0) |
        (layer.data[p + 3] >= 128 ? OUTPUT : 0);
      if (bits) cells[offset + Math.floor(x / step)] |= bits;
    }
  }
  // Reuse the matte distances after separation. No guide or layer writes.
  const marks = scratch.subarray(size * 4, size * 5);
  const queue = new Uint32Array(scratch.buffer, scratch.byteOffset, size);
  return { cells, marks, cols, queue, step };
}
type Survey = ReturnType<typeof sampleInk>;

// Extraction reuses its matte. A later review needs only six bytes per cell.
export function sampleLetteringInk(guide: PNG, layer: PNG, chroma: boolean) {
  const grid = inkGrid(guide);
  return sampleInk(guide, layer, chroma, grid, new Uint8Array(grid.size * 6));
}

function openings({ cells, marks, cols, queue }: Survey, bit: number) {
  for (let i = 0; i < cells.length; i++) marks[i] = cells[i] & bit;
  let all = 0,
    large = 0;
  visitLetteringCounters(
    marks,
    cols,
    (_, n) => {
      if (n >= 6) all++;
      if (n >= 24) large++;
    },
    queue,
  );
  return { all, large };
}

// A filled cell is supported by ink in the other image within a one-cell
// margin. The empty frame in the survey protects all three rows.
export function supported(
  cells: Uint8Array,
  cols: number,
  p: number,
  other: number,
) {
  for (let r = p - cols; r <= p + cols; r += cols)
    if ((cells[r - 1] | cells[r] | cells[r + 1]) & other) return true;
  return false;
}

// Ignore nearby stroke endings, outline width, and broken brush texture.
// A displaced mark must be a whole component with a clear gap on every side.
function detached(
  { cells, marks, cols, queue }: Survey,
  bit: number,
  minimum: number,
) {
  const other = bit === OUTPUT ? TEMPLATE : OUTPUT;
  for (let i = 0; i < cells.length; i++) marks[i] = Number(!(cells[i] & bit));
  let found = false;
  visitLetteringCounters(
    marks,
    cols,
    (list, n) => {
      if (n < minimum || found) return;
      for (let j = 0; j < n; j++)
        if (supported(cells, cols, list[j], other)) return;
      found = true;
    },
    queue,
  );
  return found;
}

// With just punctuation, even an attached foreign stroke can change the
// text. Look for a substantial connected area beyond the margin on either
// side. Ignore small artifacts and the varying width of the border.
function strayInk(survey: Survey) {
  const { cells, marks, cols, queue } = survey;
  let ink = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] & TEMPLATE) ink++;
    const other = cells[i] & TEMPLATE ? OUTPUT : TEMPLATE;
    marks[i] = Number(!cells[i] || supported(cells, cols, i, other));
  }
  let largest = 0;
  visitLetteringCounters(
    marks,
    cols,
    (_, n) => {
      largest = Math.max(largest, n);
    },
    queue,
  );
  if (largest < 6) return false;
  // A wide letter can have a long fringe. A separate dot still matters
  // even if it is small compared to the other marks.
  return (
    largest >= ink * 0.025 ||
    detached(survey, TEMPLATE, 6) ||
    detached(survey, OUTPUT, 6)
  );
}

// A broken dot can occupy the same cells as a solid one. Look for deep
// cuts in the model's ink while tolerating the rim and antialiased edges.
function mismatchedMarks(
  guide: PNG,
  layer: PNG,
  chroma: boolean,
  survey: Survey,
) {
  if (strayInk(survey)) return true;
  const { width: w, height: h, data } = guide;
  const r = Math.ceil(survey.step * 1.5),
    s = r * w;
  const ink = (i: number) => strength(data, 4 * i, chroma) >= 64;
  let area = 0,
    lost = 0;
  for (let y = r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const i = y * w + x;
      if (!ink(i)) continue;
      area++;
      if (layer.data[4 * i + 3] >= 128) continue;
      if (ink(i - r) && ink(i + r) && ink(i - s) && ink(i + s)) lost++;
    }
  return lost > Math.max(16, area * 0.05);
}

export function mismatchedLettering(
  guide: PNG,
  layer: PNG,
  chroma: boolean,
  scratch: Uint8Array,
  marksOnly = false,
) {
  const grid = inkGrid(guide);
  if (grid.size * 6 > scratch.length) return false;
  const native = tryLetterCoverage(
    guide,
    layer,
    chroma,
    marksOnly ? "marks" : "text",
  );
  if (native !== undefined) return native;
  const survey = sampleInk(guide, layer, chroma, grid, scratch);
  if (marksOnly) return mismatchedMarks(guide, layer, chroma, survey);
  return differsFromTemplate(survey);
}
function differsFromTemplate(survey: Survey) {
  let known = 0,
    drawn = 0,
    both = 0;
  for (const bits of survey.cells) {
    if (bits & TEMPLATE) known++;
    if (bits & OUTPUT) drawn++;
    if (bits === (TEMPLATE | OUTPUT)) both++;
  }
  const smaller = Math.min(known, drawn);
  if (smaller < 64) return false;
  // A large shift alone can be a style change. Count only large openings
  // on the suspect side against even small ones on the other side.
  if (both < smaller * 0.5) {
    const expected = openings(survey, TEMPLATE),
      observed = openings(survey, OUTPUT);
    return (
      observed.large >= expected.all + 2 || expected.large >= observed.all + 2
    );
  }
  // If nearly everything on one side matches, look for an isolated
  // extra character or a missing stroke or punctuation mark.
  if (both < smaller * 0.95) return false;
  // Anti-aliasing can make an image with an extra mark occupy fewer cells.
  // Check both directions. A pair of displaced marks may just have moved.
  const missing = detached(survey, TEMPLATE, Math.max(4, known * 0.002));
  const added = detached(survey, OUTPUT, Math.max(8, drawn * 0.01));
  return missing !== added;
}
