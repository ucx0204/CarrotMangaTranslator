import { tryOwnedPaper, tryPatchPaper } from "../runtimeSupport/nativeScreen";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { rasterContour, type sampleContour } from "./dialogueContourTrace";
export type Arc = ReturnType<typeof sampleContour>;
export type Crop = {
  width: number;
  height: number;
  stencil: Uint8Array;
  original: Buffer;
};
export function neutralInk(src: Buffer, k: number) {
  return src[k + 3] === 255 && src[k] === src[k + 1] && src[k] === src[k + 2];
}

// Keep the donor search local and bounded even for a fragmented selection.
export function ownedPatch(c: Crop, selected: Uint8Array, owner: Uint8Array) {
  const native = tryOwnedPaper(c, selected, owner);
  if (native !== undefined) return native ?? undefined;
  const mask = dilateBinaryMaskDisk(selected, c.width, c.height, 3);
  let area = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      if (!owner[i]) mask[i] = 0;
      else if (!neutralInk(c.original, 4 * i) || ++area > 80000) return;
    }
  return mask;
}
function donorOffsets(w: number) {
  const deltas: number[] = [];
  for (const r of [8, 12, 16, 24, 32, 40, 48, 56, 72, 96])
    for (const d of [-1, 1, -w, w]) deltas.push(r * d);
  for (const r of [12, 20, 32, 48])
    for (const d of [1 + w, 1 - w, w - 1, -w - 1]) deltas.push(r * d);

  return deltas;
}
function partial(gray: Uint8Array, p: number, d: number) {
  return (
    (gray[p] * 2 +
      gray[p + d] * 2 +
      gray[p + 2 * d] +
      gray[p + 3 * d] +
      gray[p + 4 * d]) /
    7
  );
}
function blended(
  gray: Uint8Array,
  w: number,
  mask: Uint8Array,
  order: number[],
) {
  const values = gray.slice();

  for (let left = 0; left < mask.length; left++) {
    if (!mask[left]) continue;
    const begin = left - 1;
    while (mask[left]) left++;
    const before = partial(gray, begin, -1),
      after = partial(gray, left, 1);
    for (let i = begin + 1; i < left; i++) {
      const t = (i - begin) / (left - begin);
      values[i] = Math.round((1 - t) * before + t * after);
    }
  }
  for (let pass = 0; pass < 12; pass++) {
    for (const i of order) {
      if (
        values[i] < 72 &&
        gray[i - 1] < 72 &&
        gray[i + 1] < 72 &&
        !mask[i - 1] &&
        !mask[i + 1]
      )
        continue;
      values[i] = Math.round(
        (values[i - 1] +
          values[i + 1] +
          values[i - w] +
          values[i + w] +
          values[i] * 2) /
          6,
      );
    }
  }
  return values;
}
function grow(mask: Uint8Array, w: number) {
  const n = mask.length;
  const order: number[] = [],
    q = mask.slice();
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    if (!mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]) {
      order.push(i);
      q[i] = 0;
    }
  }
  const ds = [1, -1, w, -w];
  for (let z = 0; z < order.length; z++) {
    for (const d of ds)
      if (q[order[z] + d]) {
        q[order[z] + d] = 0;
        order.push(order[z] + d);
      }
  }
  return order;
}
// Propagate donor patches inward in two passes. The target only ranks candidates;
// its low frequencies should not wash out an otherwise coherent printed screen.
export function patchPaper(c: Crop, mask: Uint8Array) {
  const native = tryPatchPaper(c, mask);
  if (native) return native;
  const w = c.width,
    h = c.height,
    n = w * h;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = c.original[4 * i + 1];
  const copy = gray.slice(),
    todo = mask.slice(),
    reserved = dilateBinaryMaskDisk(mask, w, h, 6);
  const order = grow(mask, w),
    shift = new Int32Array(n),
    indices: number[] = [];
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) if (dx || dy) indices.push(dy * w + dx);
  const deltas = donorOffsets(w);
  const adjacent = [1, -1, w, -w, w + 1, -w - 1, w - 1, 1 - w];
  const target = blended(gray, w, mask, order);
  let i = 0,
    best = 0,
    score = 0;
  function rank(d: number) {
    const k = i + d,
      x = k % w;
    if (!d || reserved[k] || x < 4 || x >= w - 4 || k < 4 * w || k >= n - 4 * w)
      return;
    const distance = Math.abs(x - (i % w)) + Math.abs(Math.round(d / w));
    if (distance > 108) return;
    let cost =
      100 * distance +
      Math.abs(Math.round(d / w)) * 1200 +
      2 * (target[i] - gray[k]) ** 2;
    for (const v of indices) {
      if (todo[i + v]) continue;
      const diff = copy[i + v] - gray[k + v];
      cost += diff * diff;
      if (cost >= score) return;
    }
    best = d;
    score = cost;
  }
  function assign(j: number) {
    i = j;
    score = Infinity;
    best = 0;
    for (let k = 0; k < adjacent.length; k++) rank(shift[i + adjacent[k]]);
    if (score > 250) for (let k = 0; k < deltas.length; k++) rank(deltas[k]);
    if (score > 25000) {
      const guess = best;
      for (let k = 0; k < adjacent.length; k++) rank(guess + adjacent[k]);
    }
    shift[i] = best;
    copy[i] = best ? gray[i + best] : 235;
    todo[i] = 0;
  }
  for (const j of order) assign(j);
  for (let k = order.length - 1; k >= 0; k--) assign(order[k]);
  const out = Buffer.from(c.original);
  for (const j of order)
    out.fill(Math.round(0.92 * copy[j] + 0.08 * target[j]), 4 * j, 4 * j + 3);
  return out;
}

export function drawArc(c: Crop, draft: Buffer, mask: Uint8Array, arc: Arc) {
  rasterContour(c, arc, (index, v) => {
    if (mask[index] && v < draft[4 * index + 1])
      draft.fill(v, 4 * index, 4 * index + 3);
  });
}
