import {
  tryLetterCoverage,
  tryPrintDetail,
  trySoundOrientation,
  trySoundReflect,
  trySoundLabels,
} from "../runtimeSupport/nativeLettering";
import { PNG } from "pngjs";
import {
  OUTPUT,
  TEMPLATE,
  sampleLetteringInk,
  supported,
} from "./ideogramLetteringCoverage";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

// Index both the strokes and the spaces they enclose. A lost dot and
// a filled counter are significant even when the rest of a word matches.
export function labelSoundInk(
  mask: Uint8Array,
  w: number,
  inside: boolean,
  min: number,
  queue: Uint32Array,
) {
  const native = trySoundLabels(mask, w, inside, min);
  if (native) return native;
  const marked = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++)
    marked[i] = Number(mask[i] >= 128 !== inside);
  const ids = new Uint32Array(mask.length),
    areas = [0];
  visitLetteringCounters(
    marked,
    w,
    (indices, n) => {
      if (n < min) return;
      const id = areas.length;
      areas.push(n);
      for (let j = 0; j < n; j++) ids[indices[j]] = id;
    },
    queue,
  );
  return { ids, areas };
}
// An outline can connect a swapped final consonant to an otherwise correct
// word. Look for connected gaps even within a single outlined character.
function unsupportedFraction(
  { cells, cols, marks, queue }: ReturnType<typeof sampleLetteringInk>,
  side: number,
  other: number,
) {
  let area = 0;
  marks.fill(1);
  for (let i = 0; i < cells.length; i++) {
    if (!(cells[i] & side)) continue;
    area++;
    if (!supported(cells, cols, i, other)) marks[i] = 0;
  }
  let largest = 0;
  visitLetteringCounters(
    marks,
    cols,
    (_, size) => {
      largest = Math.max(largest, size);
    },
    queue,
  );
  return largest < 6 ? 0 : largest / area;
}

/** Automatic Hangul SFX has no editor approval before a durable checkpoint.
 * Allow brush weight changes in one direction. Reject a largely absent stroke
 * or a substitution with both a missing and an unexpected piece of ink. */
export function rejectSoundLayer(
  guide: PNG,
  cutout: { layer?: PNG; mismatch?: boolean },
  chroma: boolean,
  hollow: boolean,
) {
  if (!cutout.layer) return false;
  if (hollow || cutout.mismatch) return true;
  const native = tryLetterCoverage(guide, cutout.layer, chroma, "sound");
  if (native !== undefined) return native;
  const grid = sampleLetteringInk(guide, cutout.layer, chroma);
  const missing = unsupportedFraction(grid, TEMPLATE, OUTPUT);
  const added = unsupportedFraction(grid, OUTPUT, TEMPLATE);
  const largest = Math.max(missing, added);
  return (
    largest >= 0.06 || (largest >= 0.025 && Math.min(missing, added) >= 0.0075)
  );
}
// A dense title uses the actual print as its style guide. The model may
// reflow characters, so accept only locally measurable ink, never its text.
export function printedDetail(guide: PNG, model: PNG) {
  const native = tryPrintDetail(guide, model);
  if (native !== undefined) return native;
  const { width: w, data } = guide;
  let strong = 0,
    paired = 0;
  for (let k = 0; k < data.length - 4 * w - 4; k += 4) {
    const v = data[k + 1];
    if (Math.abs(v - data[k + 5]) + Math.abs(v - data[k + 4 * w + 1]) < 65)
      continue;
    strong++;
    const p = model.data,
      m = p[k + 1];
    if (Math.abs(m - p[k + 5]) + Math.abs(m - p[k + 4 * w + 1]) > 30) paired++;
  }
  if (paired > Math.max(24, strong * 0.1)) return true;
  return strong > 72 && relatedPrint(guide, model);
}

// Keep direction separate from glyph verification. Repeated words and
// sloping runs can be reflected as a whole, even on a retry using two
// identical reference images. Compare pooled ink to tolerate changes in
// pen width. The guide is authoritative for the reading order.
function pooledInk(
  { width: w, height: h, data }: PNG,
  cols: number,
  rows: number,
) {
  const grid = new Float64Array(cols * rows);
  let total = 0;
  for (let y = 0; y < h; y++) {
    const r = Math.floor(((y + 0.5) * rows) / h) * cols;
    for (let x = 0; x < w; x++) {
      const value = 255 - data[(y * w + x) * 4 + 1];
      grid[r + Math.floor(((x + 0.5) * cols) / w)] += value;
      total += value;
    }
  }
  const mean = total / grid.length;
  let sum = 0;
  for (let i = 0; i < grid.length; i++) {
    grid[i] -= mean;
    sum += grid[i] * grid[i];
  }
  return { grid, sum };
}
// A change of pressure can move both edges of a narrow stroke without
// moving the stroke itself. This only authorizes sampling on the checked print.
function relatedPrint(guide: PNG, model: PNG) {
  const w = Math.ceil(guide.width / 16),
    h = Math.ceil(guide.height / 16);
  const a = pooledInk(guide, w, h),
    b = pooledInk(model, w, h);
  const norm = Math.sqrt(a.sum * b.sum);
  if (!norm || b.sum < a.sum * 0.14 || b.sum > a.sum * 5) return false;
  const correlation = a.grid.reduce((sum, x, i) => sum + x * b.grid[i], 0);
  return correlation > norm * 0.68;
}
function registration(guide: PNG, model: PNG) {
  const cols = Math.ceil(guide.width / 8),
    rows = Math.ceil(guide.height / 8);
  const a = pooledInk(guide, cols, rows),
    b = pooledInk(model, cols, rows);
  const norm = Math.sqrt(a.sum * b.sum);
  if (!norm) return 0;
  const votes = [0, 0, 0, 0],
    last = a.grid.length - 1;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x,
        j = y * cols + (cols - 1 - x),
        v = a.grid[i];
      votes[0] += v * b.grid[i];
      votes[1] += v * b.grid[j];
      votes[2] += v * b.grid[last - j];
      votes[3] += v * b.grid[last - i];
    }
  const peak = Math.max(...votes),
    mode = votes.indexOf(peak);
  if (!mode || peak < norm * 0.515) return 0;
  votes[mode] = 0;
  return peak - Math.max(...votes) > norm * 0.19 ? mode : 0;
}

export function alignSoundPrint(guide: PNG, model: PNG) {
  const mode = trySoundOrientation(guide, model) ?? registration(guide, model);
  if (!mode) return model;
  const { width: w, height: h, data } = model;
  const restored = new PNG({ width: w, height: h });
  if (trySoundReflect(model, mode, restored)) return restored;
  for (let y = 0; y < h; y++) {
    const row = (mode & 2 ? h - y - 1 : y) * w;
    for (let x = 0; x < w; x++) {
      const from = 4 * (row + (mode & 1 ? w - x - 1 : x));
      const to = 4 * (w * y + x);
      for (let c = 0; c < 4; c++) restored.data[to + c] = data[from + c];
    }
  }
  return restored;
}

type Labels = ReturnType<typeof labelSoundInk>;
function paired(a: Labels, b: Labels) {
  if (a.areas.length !== b.areas.length) return false;
  const size = a.areas.length;
  const hits = new Uint32Array(size),
    other = hits.slice(),
    used = hits.slice();
  for (let i = 0; i < a.ids.length; i++) {
    const j = a.ids[i],
      k = b.ids[i];
    if (!j || !k) continue;
    if (other[j] && other[j] !== k) return false;
    if (used[k] && used[k] !== j) return false;
    other[j] = k;
    used[k] = j;
    hits[j]++;
  }
  for (let j = 1; j < size; j++) {
    const k = other[j];
    if (!k || hits[j] < Math.max(a.areas[j], b.areas[k]) * 0.28) return false;
  }
  return true;
}

export function soundTopology(mask: Uint8Array, w: number, pen: number) {
  const queue = new Uint32Array(mask.length);
  const min = Math.max(4, Math.min(58, Math.round(pen * pen * 0.041)));
  const groups = labelSoundInk(mask, w, true, min, queue);
  const holes = labelSoundInk(mask, w, false, min, queue);
  return (other: Uint8Array) =>
    paired(groups, labelSoundInk(other, w, true, min, queue)) &&
    paired(holes, labelSoundInk(other, w, false, min, queue));
}

// Transfer complete strokes. Averaging two outlines locally leaves a
// second spike at a pen lift and can break a sharply turning corner.
function joins(a: Labels, b: Labels) {
  const links = new Int32Array(a.areas.length);
  const hits = new Uint32Array(links.length);
  for (let i = 0; i < a.ids.length; i++) {
    const j = a.ids[i],
      k = b.ids[i];
    if (!j || !k) continue;
    if (links[j] && links[j] !== k) links[j] = -1;
    else links[j] = k;
    hits[j]++;
  }
  for (let j = 1; j < links.length; j++) {
    if (hits[j] < a.areas[j] * 0.56 || links[j] < 0) links[j] = 0;
  }
  return links;
}
function nearby(ids: Uint32Array, i: number) {
  return ids[i - 1] || ids[i + 1];
}
function part(ids: Uint32Array, i: number, w: number) {
  return (
    ids[i] ||
    nearby(ids, i) ||
    ids[i - w] ||
    ids[i + w] ||
    nearby(ids, i - w) ||
    nearby(ids, i + w)
  );
}
export function completeStrokes(
  guide: Uint8Array,
  model: Uint8Array,
  w: number,
  pen: number,
) {
  const queue = new Uint32Array(guide.length);
  const min = Math.max(4, Math.min(56, Math.round(pen * pen * 0.04)));
  const a = labelSoundInk(guide, w, true, min, queue),
    b = labelSoundInk(model, w, true, min, queue);
  const g = joins(a, b),
    m = joins(b, a);
  let kept = 0,
    total = 0;
  for (let j = 1; j < g.length; j++) {
    total += a.areas[j];
    if (!g[j] || m[g[j]] !== j) g[j] = 0;
    else kept += a.areas[j];
  }
  if (!kept) return;
  const mask = new Uint8Array(guide.length);
  for (let i = 0; i < mask.length; i++) {
    const shape = guide[i] && part(a.ids, i, w);
    if (shape && !g[shape]) mask[i] = guide[i];
    if (!model[i]) continue;
    const id = part(b.ids, i, w);
    if (id && g[m[id]] === id) mask[i] = Math.max(mask[i], model[i]);
  }
  return { mask, strength: kept / total };
}
