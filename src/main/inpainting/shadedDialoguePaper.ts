import { independentPaperGroup } from "./grainDialoguePaper";
import { freshBalloon } from "./sharedBalloonPaper";
import { tryShadedStock } from "../runtimeSupport/nativePaperRepair";
import type { TranslationBlock } from "../../shared/textTypes";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  expandRect,
  bboxToPixelRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import {
  automaticDialogueSelection,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import {
  detection as dialogueInstances,
  hasNeighbor as hasDialogueNeighbor,
} from "./qwenDialoguePaperRetry";
import { printMaskGrid } from "./qwenPrintedPigment";
type Field = { original: Buffer; stride: number; bounds: Rect; word: Rect };
type Fit = { pixels: Uint8Array; residual: Uint8Array };
type Patch = InpaintingWindowMask & { pixels: Uint8Array };
type Measure = (
  field: Field,
  fit: Fit,
  selection: undefined,
  complete: () => void,
) => Patch | undefined;
type Input = PaperSelection & { hasProtectedMask?: boolean };
type Samples = {
  gray: Uint8Array;
  text: Uint8Array;
  border: Float32Array | Uint8Array;
  distance: Float32Array;
};

function untouched(o: Input, b: TranslationBlock) {
  return (
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    !o.hasProtectedMask &&
    !o.blockId &&
    !o.excludedBlockIds?.length &&
    b.bubbleLayout?.origin === "detected" &&
    automaticDialogueSelection(o.page, o)
  );
}

function exterior(owner: InpaintingWindowMask, frame: Rect) {
  return projectWindowMask(owner, frame).map((v) => 1 - v);
}
function blockedPaper(
  o: Input,
  b: TranslationBlock,
  owner: InpaintingWindowMask,
  frame: Rect,
) {
  let blocked: Uint8Array | undefined;
  for (const [id, peer] of Object.entries(
    o.sourceEraseConstraintsByBlock ?? {},
  )) {
    if (id === b.id || !rectsTouchOrOverlap(peer.bounds, frame)) continue;
    blocked ??= exterior(owner, frame);
    projectWindowMask(peer, frame, blocked);
  }
  return blocked;
}
function sensors(
  o: Input,
  b: TranslationBlock,
  word: Rect,
  frame: Rect,
  joined: boolean,
) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!owner || !untouched(o, b) || hasDialogueNeighbor(o, b.id, frame)) return;
  const marks = dialogueInstances(o, word, frame);
  if (!marks || marks.peers.length) return;
  const gray = neutralCrop(o, frame);
  if (!gray) return;
  const blocked = blockedPaper(o, b, owner, frame);
  const native = tryShadedStock(
    frame,
    gray,
    owner,
    marks.text,
    joined,
    blocked,
  );
  if (native !== undefined) return native;
  const grid = printMaskGrid(frame.w, frame.h);
  const text = projectWindowMask(marks.text, frame);
  const s = {
    gray,
    text,
    border: grid.distance(blocked ?? exterior(owner, frame)),
    distance: grid.distance(text),
  };
  return estimatePlate(s, frame, joined);
}
function estimatePlate(s: Samples, frame: Rect, joined: boolean) {
  const fit = joined
    ? joinedPlate(s, frame)
    : (ramp(s, frame, true) ?? ramp(s, frame, false));
  if (fit) return { s, fit };
}
// The usual two straight banks can fall outside a rounded balloon. Estimate
// each level from clear paper inside its own edge, excluding the printed core.
function strip(s: Samples, start: number, step: number, n: number) {
  const values: number[] = [];
  for (let pos = 0; pos < n; pos++) {
    const i = start + step * pos,
      v = s.gray[i];
    if (s.border[i] >= 4 && s.distance[i] >= 2 && v >= 50 && v <= 215)
      values.push(v);
  }
  if (values.length < 12) return;
  values.sort((a, b) => a - b);
  const mid = values[values.length >> 1];
  const stable =
    values.filter((v) => Math.abs(v - mid) <= 5).length / values.length;
  if (stable >= 0.5) return { mid, stable };
}
function ramp(s: Samples, { w, h }: Rect, across: boolean) {
  const [length, rows, step] = across ? [w, h, 1] : [h, w, w];
  const levels: number[] = [];
  let strong = 0;
  for (let row = 0; row < rows; row++) {
    const sample = strip(s, across ? row * w : row, step, length);
    if (!sample || (row && Math.abs(levels[row - 1] - sample.mid) > 5)) return;
    levels.push(sample.mid);
    if (sample.stable >= 0.8) strong++;
  }
  const rise = levels[rows - 1] - levels[0];
  if (strong < 0.85 * rows || Math.abs(rise) < 20) return;
  if (
    levels.some((v, i) => Math.abs(v - levels[0] - (rise * i) / (rows - 1)) > 8)
  )
    return;
  return tones(s.gray, w, h, levels, across);
}
function tones(
  gray: Uint8Array,
  w: number,
  h: number,
  levels: number[],
  across: boolean,
) {
  const pixels = new Uint8Array(w * h * 3);
  const residual = gray.map((v, i) => {
    const row = across ? Math.floor(i / w) : i % w,
      mid = levels[row];
    const tone = Math.round(
      (2 * mid + (levels[row - 1] ?? mid) + (levels[row + 1] ?? mid)) / 4,
    );
    pixels.fill(tone, 3 * i, 3 * i + 3);
    return Math.abs(v - tone);
  });
  return { pixels, residual };
}
// A rule or a neighboring drawing must not disappear with the balloon.
// Require dark strokes registered to the instance and a light outline
// close around those strokes, with clean space to the original edge.
function cleanSurround(s: Samples, patch: Patch) {
  return s.gray.every(
    (v, i) =>
      patch.data[i] ||
      (!s.text[i] &&
        (s.border[i] < 3 || Math.abs(v - patch.pixels[i * 3]) <= 40)),
  );
}
function credited(s: Samples, patch: Patch) {
  let dark = 0,
    matched = 0,
    bright = 0,
    total = 0;
  for (let i = 0; i < s.gray.length; i++) {
    if (!patch.data[i]) continue;
    if (s.border[i] < 3 || s.distance[i] > 12) return false;
    total++;
    if (s.gray[i] < 45) {
      if (s.distance[i] > 1.5) return false;
      dark++;
      matched += s.text[i];
    }
    if (s.gray[i] > 225) {
      if (s.distance[i] > 8) return false;
      bright++;
    }
  }
  return dark > 0.06 * total && matched >= 0.96 * dark && bright > 0.1 * total;
}

function banks(s: Samples, frame: Rect) {
  const { w, h } = frame;
  const count = new Uint32Array(4),
    sum = new Float64Array(4),
    square = new Float64Array(4);
  const bank = new Uint8Array(s.gray.length);
  for (let i = 0; i < s.gray.length; i++) {
    if (s.border[i] < 4 || s.distance[i] < 7 || s.distance[i] > 16) continue;
    const value = s.gray[i],
      side = Number(i % w >= w / 2) + 2 * Number(i >= (w * h) / 2);
    bank[i] = 1;
    count[side]++;
    sum[side] += value;
    square[side] += value * value;
  }
  if (count.some((n) => n < 45)) return;
  const levels = sum.map((v, k) => v / count[k]);
  const level = Math.round(levels.reduce((v, k) => v + k, 0) / 4);
  if (
    level < 135 ||
    level > 215 ||
    levels.some(
      (v, k) => Math.abs(v - level) > 2 || square[k] / count[k] - v * v > 49,
    )
  )
    return;
  if (bank.some((v, i) => v && Math.abs(s.gray[i] - level) > 22)) return;
  return { level, bank };
}

// Use surrounding, phase-aligned native samples, including mild compression
// grain. Do not transfer pixels from outside this lobe or another reading.
function samePhase(s: Samples, bank: Uint8Array, r: Rect, i: number) {
  const x = i % r.w;
  for (let d = 8; d <= 32; d += 8) {
    if (x >= d && bank[i - d]) return s.gray[i - d];
    if (x + d < r.w && bank[i + d]) return s.gray[i + d];
    if (bank[i - r.w * d]) return s.gray[i - r.w * d];
    if (bank[i + r.w * d]) return s.gray[i + r.w * d];
  }
}

function joinedPlate(s: Samples, bounds: Rect) {
  const evidence = banks(s, bounds);
  if (!evidence) return;
  const { level, bank } = evidence,
    pixels = new Uint8Array(s.gray.length * 3);
  const residual = s.gray.map((v, i) => {
    const tone = samePhase(s, bank, bounds, i) ?? level;
    pixels.fill(tone, i * 3, i * 3 + 3);
    return Math.abs(v - level);
  });
  return { pixels, residual };
}
function measuredPlate(patch: Patch, s: Samples, fit: Fit, joined: boolean) {
  if (joined) {
    for (let i = 0; i < patch.data.length; i++) {
      // Preserve intact screen and all pixels approaching a neighbouring
      // panel. The original border and validation tests still apply.
      if (!s.text[i] && fit.residual[i] < 12) patch.data[i] = 0;
    }
  }
  if (cleanSurround(s, patch) && credited(s, patch)) return patch;
}

function workingPlate(
  o: Input,
  b: TranslationBlock,
  word: Rect,
  frame: Rect,
  joined: boolean,
) {
  if (joined) {
    if (
      frame.w * frame.h > 30000 ||
      !independentPaperGroup(o, b) ||
      !freshBalloon(o, b, word)
    )
      return;
  } else if (Math.min(word.w, word.h) < 36) return;
  const plate = sensors(o, b, word, frame, joined);
  if (plate && translatedQwenPage(o, bboxToPixelRect)) return plate;
}

export function measureShadedDialogue(
  o: Input,
  b: TranslationBlock,
  word: Rect,
  bounds: Rect,
  measure: Measure,
) {
  if (bounds.w * bounds.h > 180000 || Math.min(word.w, word.h) < 24) return;
  const joined = !!o.sharedInpaintGroupIdsByBlock?.[b.id]?.length;
  if (joined) bounds = expandRect(word, o.width, o.height, 10);
  const proof = workingPlate(o, b, word, bounds, joined);
  if (!proof) return;
  const { s, fit } = proof;
  const local = { ...word, x: word.x - bounds.x, y: word.y - bounds.y };
  const patch = measure(
    { bounds, word: local, original: o.bitmap, stride: o.width },
    fit,
    undefined,
    () => undefined,
  );
  if (patch) return measuredPlate(patch, s, fit, joined);
}
