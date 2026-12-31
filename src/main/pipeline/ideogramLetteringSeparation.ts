import { PNG } from "pngjs";
import { titleIslands } from "./ideogramLetteringNumeralShape";
import {
  trySoundEvidence,
  trySoundSelect,
  tryKeepInterior,
} from "../runtimeSupport/nativeSoundLayout";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { clearedSoundDominates } from "./ideogramLetteringSoundClearance";
// Distinguish screen printed on the sound from hatching behind it. Use
// differences only to vote for entire ink islands: a dark stroke crossing a
// dark part of the picture must not be punched through at that crossing.
export function separateSoundInk(
  src: PNG,
  clean: PNG,
  target?: Pick<PNG, "width" | "height">,
) {
  const { width: w, height: h } = src;
  const mask = new Uint8Array(w * h);
  const n = mask.length;
  const native = trySoundEvidence(src, clean, mask);
  if (native === null) return src;
  const stats = native ?? measure(src, clean, mask);
  if (!stats) return src;
  const { dark, changed, reverse } = stats;
  if (!clearedSoundDominates(src, clean, changed, reverse, target)) return src;
  const { votes, covered } = selectClearedStrokes(src, clean, mask);
  if (
    dark - covered < n * 0.06 ||
    covered > n * 0.4 ||
    votes < strokeVotes(n, changed, covered)
  )
    return src;
  return preserveInterior(src, mask);
}
function measure(src: PNG, clean: PNG, mask: Uint8Array) {
  const { data } = src;
  const n = mask.length;
  let dark = 0,
    changed = 0,
    reverse = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4,
      v = data[k + 1];
    if (Math.abs(data[k] - v) + Math.abs(v - data[k + 2]) > 40) return;
    if (v < 122) {
      mask[i] = 255;
      dark++;
    }
    const delta = clean.data[k + 1] - v;
    if (v < 75 && delta > 50) changed++;
    if (v > 193 && delta < -50) reverse++;
  }

  return { dark, changed, reverse };
}
// A thin effect can occupy far less area than an unchanged balloon.
// Require nearly complete agreement on those small samples.
function strokeVotes(area: number, changed: number, covered: number) {
  return changed < area * 0.038
    ? Math.max(0.9 * changed, 0.86 * covered)
    : Math.max(0.76 * changed, 0.5 * covered);
}
export function selectClearedStrokes(src: PNG, clean: PNG, mask: Uint8Array) {
  const native = trySoundSelect(src, clean, mask);
  if (native) return native;
  const { width: w, data } = src;
  const parts = titleIslands(mask, w, Math.max(16, mask.length * 0.0006));
  mask.fill(0);
  let covered = 0,
    votes = 0;
  for (const { indices } of parts) {
    let erased = 0;
    for (const i of indices)
      if (clean.data[i * 4 + 1] - data[i * 4 + 1] > 42) erased++;
    if (erased < indices.length * 0.31) continue;
    covered += indices.length;
    votes += erased;
    for (const i of indices) mask[i] = 255;
  }
  return { covered, votes };
}
function preserveInterior(src: PNG, mask: Uint8Array) {
  const { width, height, data } = src;
  // Retain the original fine print enclosed by each outline, including
  // pale dots too small to qualify as individual stroke components.
  const result = new PNG({ width, height });
  if (tryKeepInterior(src, mask, result)) return result;
  visitLetteringCounters(mask, width, (q, size) => {
    for (let j = 0; j < size; j++) mask[q[j]] = 255;
  });
  result.data.fill(255);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 255) continue;
    const k = 4 * i;
    data.copy(result.data, k, k, k + 4);
  }
  return result;
}

// Measuring high frequencies inside the strokes excludes the white keyline,
// the tone of the paper and the lines of the drawing behind the sound.
