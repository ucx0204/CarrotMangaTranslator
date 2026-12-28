import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { contourLength } from "./ideogramLetteringRelief";
import { letteringDistances } from "./ideogramLetteringEffects";
import { letteringEnclosures } from "./ideogramLetteringFlourish";
import { byte } from "./ideogramLetteringColors";

export type LetteringOutline = {
  contour: number;
  components: number;
  holes: number;
  area?: number;
};
// The inferred ink can include a narrow copy of its own perimeter, with
// a broken or translucent gap. Open at three model pixels, then intersect
// with the model coverage. Inverted white ink can be partially dark even
// where the matte extractor has assigned full opacity.
function opening(
  model: Uint8Array | undefined,
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  next: Uint8Array,
) {
  for (let i = 0; i < mask.length; i++)
    next[i] =
      (model ? (model[i * 4] * mask[i]) / 255 : mask[i]) >= 190 ? 255 : 0;
  letteringDistances(next, w, d, true);
  for (let i = 0; i < mask.length; i++) next[i] = d[i] >= 36 ? 255 : 0;
  letteringDistances(next, w, d);
  for (let i = 0; i < mask.length; i++)
    next[i] = Math.min(
      model ? (model[i * 4] * mask[i]) / 255 : mask[i],
      byte(255 * (4 - d[i] / 12)),
    );
}
// A stray mark or missing detached jamo is not a duplicate outline. Most
// discarded ink must lie in a narrow band outside the recovered body.
function evidence(mask: Uint8Array, d: Uint16Array, next: Uint8Array) {
  let near = 0,
    total = 0,
    removed = 0,
    far = 0;
  for (let i = 0; i < mask.length; i++) {
    const a = mask[i] - next[i];
    total += mask[i];
    if (a <= 0) continue;
    removed += a;
    if (d[i] >= 24 && d[i] <= 96) near += a;
    if (d[i] > 108) far += a;
  }

  return removed > total * 0.12 &&
    removed < total * 0.39 &&
    near > removed * 0.78 &&
    far < removed * 0.01
    ? removed / 255
    : 0;
}
function average(a: Uint8Array, i: number, w: number) {
  let sum = 0;
  for (let y = -2; y <= 2; y++) {
    const j = i + y * w;
    sum +=
      (a[j - 2] + 2 * a[j - 1] + 3 * a[j] + 2 * a[j + 1] + a[j + 2]) *
      (3 - Math.abs(y));
  }
  return byte(255 * (0.5 + 2.6 * (sum / (81 * 255) - 0.5)));
}
function smoothEdge(
  w: number,
  d: Uint16Array,
  next: Uint8Array,
  edge: Uint8Array,
  limit: number,
) {
  for (let i = 2 * w + 2; i < edge.length - 2 * w - 2; i++) {
    if (i % w < 2 || i % w >= w - 2) continue;
    if (d[i] > limit) continue;
    next[i] = average(edge, i, w);
  }
}
// Return part of the lost pressure to the body before the measured border
// is applied. The small tent filter only acts on the recovered silhouette.
function restore(
  w: number,
  d: Uint16Array,
  next: Uint8Array,
  spread: number,
  pixels: Uint8Array,
) {
  const wide = new Uint8Array(
    pixels.buffer,
    pixels.byteOffset + next.length,
    next.length,
  );
  for (let i = 0; i < next.length; i++)
    wide[i] = byte(255 * (1 + spread - d[i] / 12));
  smoothEdge(w, d, next, wide, (spread + 3) * 12);
}
// Reuse the output bytes as a queue and the two halves of the distance
// field as candidate and marks. Only scalar guide statistics survive.
function structure(
  a: Uint8Array,
  w: number,
  d: Uint16Array,
  pixels: Uint8Array,
) {
  const marks = new Uint8Array(d.buffer, d.byteOffset, a.length);
  marks.set(a);
  const work = new Uint8Array(d.buffer, d.byteOffset + a.length, a.length);
  const queue = new Uint32Array(pixels.buffer, pixels.byteOffset, a.length);
  const bodies = letteringEnclosures(marks, work, w, queue, true),
    holes = letteringEnclosures(marks, work, w, queue, false);

  return {
    components: bodies.count,
    holes: holes.count,
    min: Math.min(bodies.min, holes.min),
  };
}
export function templateContour(
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  pixels: Uint8Array,
) {
  if (pixels.byteOffset % 4 || pixels.length !== mask.length * 4) return;
  const { components, holes, min } = structure(mask, w, d, pixels);
  pixels.fill(0);
  if (components >= 2 && min >= 32)
    return {
      components,
      holes,
      contour: contourLength(mask, w),
      area: mask.reduce((n, a) => n + Number(a >= 128), 0),
    };
}
function valid(
  a: Uint8Array,
  w: number,
  expected: LetteringOutline,
  d: Uint16Array,
  pixels: Uint8Array,
) {
  const { components, holes, min } = structure(a, w, d, pixels);
  return (
    components === expected.components && holes === expected.holes && min >= 32
  );
}
function peel(
  model: Uint8Array | undefined,
  mask: Uint8Array,
  w: number,
  expected: LetteringOutline,
  d: Uint16Array,
  pixels: Uint8Array,
  next: Uint8Array,
) {
  opening(model, mask, w, d, next);
  const length = contourLength(next, w) / expected.contour;
  if (length > 0.86 && length < 1.14) {
    letteringDistances(next, w, d);
    const removed = evidence(mask, d, next);
    if (removed) {
      restore(
        w,
        d,
        next,
        Math.min(2.1, (removed * 0.7) / expected.contour),
        pixels,
      );
      if (valid(next, w, expected, d, pixels)) return true;
    }
  }
  return false;
}

// A second contour may be as heavy as a tip or a dot. Starting on the
// outside, fill only *enclosed* gaps within six pixels of model ink. Open
// space between letters and large counters stay empty. Keep one byte of
// each distance as we scan forward, then reuse its other half for marks.
// The queue can overwrite next once the model has been classified.
function keylineShape(
  next: Uint8Array,
  w: number,
  d: Uint16Array,
  pixels: Uint8Array,
) {
  const n = next.length;
  const state = new Uint8Array(d.buffer, d.byteOffset, n);
  const marks = new Uint8Array(d.buffer, d.byteOffset + n, n);
  letteringDistances(next, w, d);
  for (let i = 0; i < n; i++) state[i] = d[i] > 72 ? 1 : next[i] >= 128 ? 2 : 0;
  for (let i = 0; i < n; i++) marks[i] = Number(state[i] === 2);
  const queue = new Uint32Array(pixels.buffer, pixels.byteOffset, n);
  visitLetteringCounters(
    marks,
    w,
    (q, size) => {
      for (let j = 0; j < size; j++) if (state[q[j]] === 1) return;
      for (let j = 0; j < size; j++) state[q[j]] = 2;
    },
    queue,
  );
  let size = 0;
  for (let i = 0; i < n; i++) {
    next[i] = state[i] === 2 ? 255 : 0;
    if (next[i]) size++;
  }
  return size;
}

function insetKeyline(
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  pixels: Uint8Array,
  next: Uint8Array,
  width: number,
) {
  letteringDistances(next, w, d, true);
  const edge = new Uint8Array(
    pixels.buffer,
    pixels.byteOffset + next.length,
    next.length,
  );
  let mass = 0,
    added = 0;
  for (let i = 0; i < mask.length; i++) {
    // Set opaque duplicate ink slightly farther back than the open gaps.
    // This preserves space for the black rim between neighboring strokes.
    const fringe = (0.6 * mask[i]) / 255;
    const a = byte(255 * (d[i] / 12 - width - fringe));
    edge[i] = a;
    mass += mask[i];
    if (a > mask[i]) added += a - mask[i];
  }
  if (added < mass * 0.007 || added > mass * 0.42) return false;
  next.set(edge);
  smoothEdge(w, d, next, edge, 84);
  return true;
}
function closeKeyline(
  model: Uint8Array,
  mask: Uint8Array,
  w: number,
  expected: LetteringOutline,
  area: number,
  d: Uint16Array,
  pixels: Uint8Array,
  next: Uint8Array,
) {
  for (let i = 0; i < mask.length; i++)
    next[i] = Math.round((model[4 * i] * mask[i]) / 255);
  if (contourLength(next, w) < expected.contour * 1.45) return false;
  const size = keylineShape(next, w, d, pixels);
  // Estimate the added border from the excess area per unit contour.
  // The raster counts horizontal and vertical steps along diagonals.
  // Limit the correction to a thin rim and retain the model's taper.
  const unit = (size - area) / expected.contour;
  if (unit < 0.45 || unit > 5) return false;
  const width = Math.min(3.75, Math.max(1.25, unit * 1.22));
  if (!insetKeyline(mask, w, d, pixels, next, width)) return false;
  const ratio = contourLength(next, w) / expected.contour;
  if (ratio < 0.9 || ratio > 1.1) return false;
  letteringDistances(next, w, d);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] >= 128 && d[i] > 72) return false;
  return valid(next, w, expected, d, pixels);
}
// The guide itself is never merged with the model. Keep guide topology
// and reject a mismatch in either contour length or component counts.
export function separateLetteringContour(
  model: Uint8Array | undefined,
  mask: Uint8Array,
  w: number,
  expected: LetteringOutline,
  d: Uint16Array,
  pixels: Uint8Array,
) {
  if (pixels.byteOffset % 4 || pixels.length !== mask.length * 4) return;
  const ratio = contourLength(mask, w) / expected.contour;
  if (ratio < (expected.area ? 1.25 : 1.9) || ratio > 3.4) return;
  const next = new Uint8Array(pixels.buffer, pixels.byteOffset, mask.length);
  const peeled =
    ratio >= 1.9 && peel(model, mask, w, expected, d, pixels, next);
  const cleaned =
    !peeled &&
    model &&
    expected.area &&
    closeKeyline(model, mask, w, expected, expected.area, d, pixels, next);
  if (peeled || cleaned)
    mask.set(new Uint8Array(d.buffer, d.byteOffset, mask.length));
  pixels.fill(0);
  return !!cleaned;
}
