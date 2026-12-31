import { tryKeylineInk } from "../runtimeSupport/nativeSoundPaper";
import { PNG } from "pngjs";
import type { TranslationBlock } from "../../shared/textTypes";
import { titleIslands } from "./ideogramLetteringNumeralShape";
import { rimAroundWord } from "./ideogramLetteringSoundFinish";
import { reviewedSoundInk, type SoundInk } from "./ideogramLetteringSoundInk";
import { motionSound } from "./ideogramLetteringSoundMotion";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";

type Pair = { src: PNG; clean: PNG };
type Size = { width: number; height: number };
function inkMask({ src, clean }: Pair) {
  const { width: w, height: h, data } = src;
  const area = w * h,
    mask = new Uint8Array(area);
  let dark = 0,
    rim = 0;
  for (let i = 0; i < area; i++) {
    const k = i * 4,
      v = data[k + 1];
    if (v < 125) {
      mask[i] = 255;
      dark++;
    }
    if (v > 170 && v - clean.data[k + 1] > 50) rim++;
  }
  if (dark < area * 0.37 || rim < area * 0.035 || rim > area * 0.4) return;
  return mask;
}

function erasedRim(
  { src, clean }: Pair,
  i: number,
  step: number,
  span: number,
) {
  let tone = 0,
    removed = 0;
  const { data } = src;
  for (let u = 1; u <= span; u++) {
    const k = 4 * (i + step * u) + 1;
    const v = data[k];
    if (!(v > tone || v > 168)) continue;
    tone = Math.max(tone, v);
    if (v >= 168) removed = Math.max(removed, v - clean.data[k]);
  }
  if (tone < 174) return 0;
  return removed > 45 ? 2 : 1;
}
function keylinePart(pair: Pair, indices: Uint32Array, mask: Uint8Array) {
  const { width: w, height: h, data } = pair.src;
  const span = Math.max(2, Math.round(Math.min(w, h) * 0.009));
  let ink = 0,
    changed = 0,
    pale = 0,
    edge = 0;
  const steps = [1, -1, w, -w];
  for (const i of indices) {
    const k = i * 4 + 1;
    if (data[k] < 65) ink++;
    for (const d of steps) {
      if (mask[i + d]) continue;
      const hit = erasedRim(pair, i, d, span);
      edge++;
      if (hit) pale++;
      if (hit === 2) changed++;
    }
  }
  return (
    ink > indices.length * 0.74 &&
    pale >= edge * 0.615 &&
    changed >= edge * 0.53
  );
}

// The outline is often all the eraser changed where black letters sat on
// dark art. Require several pieces of enclosed ink with a disappearing
// white rim. Reversing polarity on the whole panel would lose that core.
export function keylineInk(src: PNG, clean: PNG) {
  if (src.width !== clean.width || src.height !== clean.height) return;
  const native = tryKeylineInk(src, clean);
  if (native !== undefined)
    return native ? selectedInk(src, native) : undefined;
  const pair = { src, clean };
  const mask = inkMask(pair);
  if (!mask) return;
  const { width } = src;
  const shapes = titleIslands(mask, width, mask.length * 0.0015).filter((p) =>
    keylinePart(pair, p.indices, mask),
  );
  if (shapes.length < 2 || shapes.length > 24) return;
  const fraction =
    shapes.reduce((n, p) => n + p.indices.length, 0) / mask.length;
  if (fraction < 0.043 || fraction > 0.36) return;
  mask.fill(0);
  for (const part of shapes) for (const i of part.indices) mask[i] = 255;
  return selectedInk(src, mask);
}
function selectedInk(src: PNG, mask: Uint8Array) {
  const { width, height } = src;
  const stroke = new PNG({ width, height });
  const paper = new PNG({ width, height });
  stroke.data.fill(255);
  paper.data.fill(255);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) stroke.data.writeUInt32LE(src.data.readUInt32LE(i * 4), i * 4);
  }
  return { src: stroke, clean: paper };
}
export function keylineSound(
  block: TranslationBlock,
  local: PNG,
  style: PNG,
  text: string,
  target: Size,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  const shared = local !== style;
  const reference = shared ? styleClean : clean;
  if (!reference) return;
  const sample = keylineInk(style, reference);
  if (!sample) return;
  const position = shared
    ? (keylineInk(local, clean) ?? { src: local, clean })
    : sample;
  const ink = reviewedSoundInk(block, sample.src, target);
  if (!ink || ink.pattern || ink.hollow) return;
  const plan = motionSound(
    { ...ink, rim: Math.max(ink.rim, ink.unit * 0.055) },
    position.src,
    sample.src,
    text,
    target,
    position.clean,
    sample.clean,
  );
  if (plan) return { ...plan, reference: sample.src };
}

// A black brush surrounded first by white, then by a dark line, also
// has an enclosed paper region. Distinguish the original brush from the
// tiny counters and isolated dots of ordinary outlined lettering.
function enclosedStroke(
  { src, clean }: Pair,
  marks: Uint8Array,
  pixels: Uint32Array,
) {
  const { width: w, data } = src;
  let erased = 0;
  for (const i of pixels) {
    if (
      marks[i - 1] === 0 ||
      marks[i + 1] === 0 ||
      marks[i - w] === 0 ||
      marks[i + w] === 0
    )
      return false;
    if (clean.data[4 * i + 1] - data[4 * i + 1] > 72) erased++;
  }
  return erased > pixels.length * 0.7;
}
function interiorMask({ width: w, height: h, data }: PNG) {
  const marks = new Uint8Array(w * h);
  for (let i = 0; i < marks.length; i++)
    if (data[4 * i + 1] >= 125) marks[i] = 255;
  const interior = titleIslands(marks, w, 1);
  if (interior.length === 0) return;
  for (let i = 0; i < marks.length; i++) marks[i] = 255 - marks[i];
  for (const hole of interior) for (const i of hole.indices) marks[i] = 1;
  return marks;
}
function insetInk(src: PNG, clean: PNG) {
  if (src.width !== clean.width || src.height !== clean.height) return;
  const marks = interiorMask(src);
  if (!marks) return;
  const strokes = titleIslands(marks, src.width, marks.length * 0.0006).filter(
    ({ indices }) => enclosedStroke({ src, clean }, marks, indices),
  );
  const density =
    strokes.reduce((sum, c) => sum + c.indices.length, 0) / marks.length;
  if (density < 0.017 || density > 0.28 || strokes.length > 24) return;
  if (strokes.length < 3 && density < 0.035) return;
  marks.fill(0);
  for (const part of strokes) for (const i of part.indices) marks[i] = 255;
  return selectedInk(src, marks);
}
export function insetSound(
  ink: SoundInk,
  src: PNG,
  style: PNG,
  text: string,
  target: Size,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  const local = src === style;
  const bg = local ? clean : styleClean;
  if (!bg) return;
  const sample = insetInk(style, bg);
  if (!sample) return;
  const rim = Math.min(ink.unit * 0.08, Math.max(ink.rim, ink.pen * 2.3));
  const brush = motionSound(
    { ...ink, hollow: false, rim },
    src,
    sample.src,
    text,
    target,
    clean,
    sample.clean,
  );
  if (!brush) return;
  const edge = Math.min(rim * 0.52, ink.pen);
  return {
    ...brush,
    display: (mask, model) =>
      rimAroundWord(
        brush.display(mask, model),
        (edge * mask.width) / style.width,
        ink.tone,
      ),
  };
}
