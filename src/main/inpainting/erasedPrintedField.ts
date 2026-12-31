import { savedEvidence } from "../runtimeSupport/nativeSoundPaper";
import type { SavedSoundFrame } from "./screenedSoundCells";
import { visitMaskComponents } from "./rasterMasks";

type Edges = {
  w: number;
  h: number;
  directions: Uint8Array;
  removed: Uint8Array;
  retained: Uint8Array;
};
const span = 2;

function level(data: Buffer, i: number) {
  const p = i * 4;
  return (data[p] + 2 * data[p + 1] + data[p + 2]) >> 2;
}

// A decorative frame, rules or the illustration can keep most of its
// edges. Count compact islands with strong turns in both directions.
// A long border, or a stroke continuing out of the selection, is not
// independent evidence that text was removed.
function countLetters({ w, h, directions }: Edges, edges: Uint8Array) {
  let count = 0;
  visitMaskComponents(edges, w, h, 36, (runs, area, rect) => {
    const { x, y, w: a, h: b } = rect;
    if (
      x <= span ||
      y <= span ||
      x + a >= w ||
      y + b >= h ||
      Math.min(a, b) < 5 ||
      area < 0.19 * a * b
    )
      return;
    let across = 0,
      down = 0;
    for (let k = 0; k < runs.length; k += 2) {
      for (let j = runs[k]; j < runs[k + 1]; j++) {
        across += directions[j] & 1;
        down += directions[j] >> 1;
      }
    }
    if (Math.min(across, down) >= 36) count++;
  });
  return count;
}

function measure({
  box: { x, y, w, h },
  before,
  after,
  mask,
  width,
}: SavedSoundFrame) {
  const n = w * h,
    directions = new Uint8Array(n),
    removed = new Uint8Array(n),
    retained = new Uint8Array(n);
  let cleared = 0,
    intact = 0,
    outside = 0;
  for (let row = span; row < h; row++) {
    for (let col = span; col < w; col++) {
      const i = row * w + col;
      const v = level(before, i),
        dx = v - level(before, i - span),
        dy = v - level(before, i - span * w);
      const horizontal = Math.abs(dx) >= Math.abs(dy),
        contrast = horizontal ? dx : dy;
      if (Math.abs(contrast) < 58) continue;
      directions[i] =
        Number(Math.abs(dx) >= 44) + 2 * Number(Math.abs(dy) >= 44);
      const at = (y + row) * width + x + col;
      const change =
        level(after, i) - level(after, i - (horizontal ? span : span * w));
      if (change * Math.sign(contrast) > 0.42 * Math.abs(contrast)) {
        retained[i] = 1;
        intact++;
      } else if (mask[at] || mask[at - (horizontal ? span : span * width)]) {
        removed[i] = 1;
        cleared++;
      } else outside++;
    }
  }
  return { w, h, directions, removed, retained, cleared, intact, outside };
}

// The line art in a coloured illustration can keep more edges than all
// its white letters combined. Count the original light strokes separately.
// Reuse the edge buffers only after the ordinary proof is exhausted.
function clearedWhitePrint(
  { box: { x, y, w, h }, before, after, mask, width }: SavedSoundFrame,
  proof: Edges,
) {
  const { removed, retained } = proof;
  let white = 0,
    cleared = 0,
    tinted = 0;
  for (let row = 0; row < h; row++)
    for (let col = 0; col < w; col++) {
      const i = row * w + col,
        k = i * 4;
      const bright = Math.min(before[k], before[k + 1], before[k + 2]) >= 216;
      removed[i] = Number(bright);
      if (!bright) {
        retained[i] = 0;
        continue;
      }
      white++;
      const low = Math.min(after[k], after[k + 1], after[k + 2]);
      if (!mask[(y + row) * width + x + col] || low >= 184) {
        retained[i] = 1;
        continue;
      }
      cleared++;
      if (Math.max(after[k], after[k + 1], after[k + 2]) - low >= 32) tinted++;
    }
  return (
    white >= 0.035 * w * h &&
    cleared >= 0.94 * white &&
    tinted >= 0.6 * white &&
    countLetters(proof, removed) >= 12 &&
    !countLetters(proof, retained)
  );
}

// For dense text, dark pixels alone miss light or coloured strokes.
// A single surviving letter has veto power even on an old full-frame mask.
export function erasedPrintedField(snapshot: SavedSoundFrame) {
  const { w, h } = snapshot.box;
  if (
    Math.min(w, h) < 72 ||
    w * h > 1_500_000 ||
    snapshot.before.length !== w * h * 4 ||
    snapshot.after.length !== w * h * 4
  )
    return false;
  const detected = savedEvidence("savedPrinted", snapshot);
  if (detected !== undefined) return detected === 1;
  const proof = measure(snapshot);
  return (
    proof.cleared >= 0.02 * w * h &&
    proof.outside <= 0.04 * proof.cleared &&
    ((proof.intact <= 0.8 * proof.cleared &&
      countLetters(proof, proof.removed) >= 12 &&
      !countLetters(proof, proof.retained)) ||
      clearedWhitePrint(snapshot, proof))
  );
}
