import { handInk } from "./ideogramLetteringHandInk";
import type { PNG } from "pngjs";
import type { TranslationBlock, BBox } from "../../shared/textTypes";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";
import { clearedPoints } from "./ideogramLetteringSoundClusters";
import {
  movingPen,
  strokeSlant,
  soundNib,
  type SoundNib,
} from "./ideogramLetteringSoundNib";
import { reviewedSoundInk, type SoundInk } from "./ideogramLetteringSoundInk";
import {
  anchoredBeats,
  measureSoundTrail,
  motionBeats,
  soundFrames,
} from "./ideogramLetteringSoundTrail";
import { motionFinish } from "./ideogramLetteringSoundFinish";
import { motionInkField, motionLayout } from "./ideogramLetteringSoundVertical";

type Grid = { width: number; height: number };
type Field = NonNullable<ReturnType<typeof clearedPoints>>;
type Anchor = { x: number; y: number; w: number; h: number; angle: number };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function across(start: number, span: number) {
  return start + span / 2;
}
function reach(b: BBox, s: number, t: number, vertical: boolean) {
  return vertical
    ? {
        ahead: across(b.y, b.h) / t,
        cross: across(b.x, b.w) / s,
        length: b.h / t,
        width: b.w / s,
      }
    : {
        ahead: across(b.x, b.w) / t,
        cross: across(b.y, b.h) / s,
        length: b.w / t,
        width: b.h / s,
      };
}
function pose(
  src: Grid,
  boxes: BBox[],
  vertical: boolean,
  text: string,
  nib: SoundNib,
  whole: boolean,
) {
  const { width: w, height: h } = src;
  const count = boxes.length;
  const span = vertical ? w : h,
    along = vertical ? h : w;
  const pitch = along / count;
  const heavy = clamp((nib.pen - 0.065) * 19, 0, 1);
  return boxes.map((b, i): Anchor => {
    const { ahead, cross, width, length } = reach(b, span, along, vertical);
    const mark = /[!?]/u.test(text[i]);
    const travel = clamp(ahead, (i + 0.12) / count, (i + 0.88) / count);
    const mid = clamp(cross, 0.21, 0.79);
    // Unequal beats are often intentional. Use the measured footprint first
    // and reserve enough space only for the strokes of the new syllable.
    const broad = clamp(width * (count > 1 ? 1.28 : 0.98), 0.375, 0.826) * span;
    const size =
      clamp(length * count * (count > 1 ? 1.31 : 0.99), 0.455, 0.872) * pitch;
    const a = Math.min(size, broad * (1.62 + heavy * 0.42));
    const c = Math.min(
      broad,
      size *
        (count === 1
          ? 1.62 + heavy * 0.42
          : 1.56 + clamp((width * span) / size - 1.4, 0, 0.34)),
    );
    const x = (vertical ? mid : travel) * w,
      y = (vertical ? travel : mid) * h;
    const ww = vertical ? c : a,
      hh = vertical ? a : c;
    const angle = strokeSlant(nib, x / w, y / h, i, whole);
    if (!mark) return { x, y, w: ww, h: hh, angle };
    const height = Math.min(hh * 1.08, ww * 1.94);
    const ratio = text[i] === "?" ? 0.58 : clamp(nib.pen * 3.4, 0.169, 0.32);
    return { x, y, w: height * ratio, h: height, angle: angle + 0.13 };
  });
}
function radii(a: Anchor, axis = 0) {
  const c = Math.abs(Math.cos(a.angle - axis)),
    s = Math.abs(Math.sin(a.angle - axis));
  return { rx: (a.w * c + a.h * s) / 2, ry: (a.w * s + a.h * c) / 2 };
}
function shrink(a: Anchor, k: number) {
  a.w *= k;
  a.h *= k;
}

// Use the actual corners of the two rotated marks. Keeping an empty
// axis-aligned rectangle around each one shrinks an angled word twice.
function gap(a: Anchor, b: Anchor, pad: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const project = (angle: number) => {
    const x = Math.cos(angle),
      y = Math.sin(angle);
    const size = radii(a, angle).rx + radii(b, angle).rx;
    const distance = dx * x + dy * y;
    return {
      x,
      y,
      size,
      side: Math.sign(distance),
      ratio: (Math.abs(distance) - pad) / size,
    };
  };
  let best = project(0);
  for (const angle of [a.angle, b.angle, 0]) {
    for (const axis of [angle, angle + Math.PI / 2]) {
      const option = project(axis);
      if (option.ratio > best.ratio) best = option;
    }
  }
  return best;
}
function separate(a: Anchor, b: Anchor, pad: number) {
  const { x, y, size, ratio, side } = gap(a, b, pad);
  if (ratio >= 1) return;
  const k = Math.max(0.89, ratio);
  shrink(a, k);
  shrink(b, k);
  const shift = (k - ratio) * size * 0.5 * side;
  a.x -= x * shift;
  a.y -= y * shift;
  b.x += x * shift;
  b.y += y * shift;
}
function contain(a: Anchor, src: Grid, pad: number) {
  const { rx, ry } = radii(a);
  const k = Math.min(
    1,
    (src.width * 0.5 - pad) / rx,
    (src.height * 0.5 - pad) / ry,
  );
  shrink(a, k);
  a.x = clamp(a.x, rx * k + pad, src.width - rx * k - pad);
  a.y = clamp(a.y, ry * k + pad, src.height - ry * k - pad);
}
function fit(src: Grid, anchors: Anchor[], rim: number) {
  const pad = rim + 2;
  for (let step = 0; step < 5; step++) {
    for (let i = 1; i < anchors.length; i++)
      separate(anchors[i - 1], anchors[i], pad * 0.8);
    for (const a of anchors) contain(a, src, pad);
  }
  if (
    anchors.some((a, i) =>
      anchors.slice(0, i).some((b) => gap(a, b, 0).ratio < 0.91),
    )
  )
    return;
  return anchors.map(({ x, y, w, h, angle }): SoundCell => ({
    x: x - w / 2,
    y: y - h / 2,
    w,
    h,
    angle,
    stretch: true,
  }));
}

// Rotating all the letters to a common angle changes the clearances
// between them. Account for the projected shadow before laying down ink.
export function raisedSoundCells(
  src: Grid,
  cells: SoundCell[],
  angle: number,
  pad: number,
) {
  const anchors = cells.map(({ x, y, w, h }) => ({
    x: x + w / 2,
    y: y + h / 2,
    w,
    h,
    angle,
  }));
  return fit(src, anchors, pad);
}
export function motionCells(
  src: Grid,
  field: Field,
  text: string,
  vertical: boolean,
  nib: SoundNib,
  rim: number,
  whole = false,
) {
  const beats = motionBeats(src, field.points, text, vertical);
  if (!beats) return;
  const anchors = pose(src, beats, vertical, text, nib, whole);
  return fit(src, anchors, rim);
}

function bodyWeight(
  src: Grid,
  nib: SoundNib,
  cells: SoundCell[],
  hollow: boolean,
) {
  if (hollow) return 18;
  const area = cells.reduce((s, c) => s + c.w * c.h, 0) / cells.length;
  const ratio = nib.pen * Math.sqrt((src.width * src.height) / area);
  return clamp(ratio * (94 + nib.narrow * 25), 5.05, 19.8);
}
function motionFace(weight: number, hollow: boolean) {
  if (hollow) return "griun-pol-sensibility";
  if (weight < 7.6) return "gaegu";
  if (weight < 12.4) return "kkubulim";
  return "griun-pol-sensibility";
}
function strokeShape(
  text: string,
  nib: SoundNib,
  weight: number,
  angle: number,
  hollow: boolean,
): SoundComposition["shape"] {
  const body = text.replace(/[?]$/u, "");
  const brush = movingPen(body, nib, weight, angle, hollow);
  return (sheet, boxes) => brush(sheet, boxes.slice(0, body.length));
}
function measuredNib(
  src: PNG,
  style: PNG,
  target: Grid,
  clean: PNG,
  field: Omit<Field, "points"> & { sparse: boolean },
  styleClean?: PNG,
) {
  if (field.sparse && style !== src) return;
  const paper = style === src ? clean : styleClean;
  if (!paper) return;
  const reference = style === src ? field : clearedPoints(style, paper, target);
  if (!reference) return;
  const nib = soundNib(style, paper, reference);
  if (
    !nib.pen ||
    ((nib.swing < 0.38 || nib.energy < 0.04) &&
      Math.abs(nib.across) + Math.abs(nib.stem) < 2)
  )
    return;
  return { nib, reference, paper };
}
export function motionSound(
  ink: SoundInk,
  src: PNG,
  style: PNG,
  text: string,
  target: Grid,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  if (!/^[가-힣]{1,4}[!?]?$/u.test(text) || (ink.pattern && !ink.hollow))
    return;
  const vertical = text.length > 1 && target.height > target.width * 1.04;
  const field = motionLayout(src, clean, target, text, vertical);
  if (!field) return;
  const sample = measuredNib(src, style, target, clean, field, styleClean);
  if (!sample) return;
  const { nib, reference, paper } = sample;
  const unit = Math.min(
    src.width / (vertical ? 1 : text.length),
    src.height / (vertical ? text.length : 1),
  );
  const rim = clamp(
    ink.rim,
    unit * (reference.outlined ? 0.052 : 0.019),
    unit * 0.08,
  );
  const { frames, beats } = field;
  // The recovered boxes measure black ink. Leave room for the white rim
  // and the ends of the angled strokes on the outside of the column.
  const place = (whole: boolean) => {
    const poses = frames && pose(src, frames, vertical, text, nib, whole);
    const cells = poses && fit(src, poses, rim * 1.5);
    // The sparse points alone omit at least one entire beat.
    if (cells || !beats) return cells;
    return fit(src, pose(src, beats, vertical, text, nib, whole), rim);
  };
  const cells = place(false);
  if (!cells) return;
  const brush = phrasing(src, nib, cells, text, ink.hollow, reference.density);
  return {
    cells,
    keepText: true,
    alternate: place(true),
    ...brush,
    arrangement: vertical
      ? "a loose diagonal, top to bottom"
      : "a loose line, left to right",
    display: motionFinish(style, paper, ink, rim, unit, brush.hand.weight),
  };
}
function phrasing(
  src: PNG,
  nib: SoundNib,
  cells: SoundCell[],
  text: string,
  hollow: boolean,
  density: number,
) {
  const weight = bodyWeight(src, nib, cells, hollow);
  const angle =
    cells.reduce((acc, c) => acc + (c.angle ?? 0), 0) / cells.length;
  return {
    hand: { weight, ...nib, hollow, density },
    fontFamily: motionFace(weight, hollow),
    shape: strokeShape(text, nib, weight, angle, hollow),
  };
}

function placeTrail(
  local: Grid,
  cells: SoundCell[],
  nib: SoundNib,
  letters: string,
  trail: ReturnType<typeof measureSoundTrail>,
) {
  let layout = cells;
  if (trail) {
    const { points, vertical, mark } = trail;
    const pad = Math.min(mark.h * 0.4, local.width * 0.025);
    const boxes = soundFrames(local, points, letters.length, vertical);
    const body =
      anchoredBeats(points, local, vertical, cells) ??
      (boxes && pose(local, boxes, vertical, letters, nib, false));
    if (body) layout = fit(local, [...body, mark], pad) ?? layout;
  }
  return layout;
}
function measuredPhrase(
  run: SoundComposition | undefined,
  text: string,
  n: number,
) {
  if (!n || n > 8 || run?.hand) return false;
  if (/^([가-힣])\1{2,3}$/u.test(text)) return true;
  return run?.keepText && !/^[가-힣]{1,4}$/u.test(text);
}

// Keep the existing measured gaps and punctuation, and apply the
// handwriting to syllables only. A long vowel mark is not an exclamation.
export function phrasePen(
  run: SoundComposition | undefined,
  block: TranslationBlock,
  local: PNG,
  style: PNG,
  text: string,
  target: Grid,
  clean: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  const sequence = text.replaceAll(" ", "");
  const letters = sequence.replace(/[^가-힣]/gu, "");
  if (!measuredPhrase(run, text, letters.length)) return run;
  if (/[ー—―–]/u.test(sequence) && run?.cells.some((cell) => cell.stretch))
    return run;
  if (!/^[가-힣.…⋯·•ー—―–!?~〜～,，、]+$/u.test(sequence)) return run;
  const ink = reviewedSoundInk(
    { ...block, translatedText: letters },
    style,
    target,
  );
  if (!run)
    return (
      ink && motionSound(ink, local, style, text, target, clean, styleClean)
    );
  if (run.cells.length !== sequence.length) return run;
  const field = motionInkField(local, clean, target);
  if (!field) return run;
  const sample = measuredNib(local, style, target, clean, field, styleClean);
  if (!sample) return run;
  const include = (_: unknown, i: number) => /[가-힣]/u.test(sequence[i]);
  const trail = measureSoundTrail(
    local,
    clean,
    target,
    text,
    block.sourceText,
    field.points,
  );
  const layout = placeTrail(local, run.cells, sample.nib, letters, trail);
  const cells = layout.filter(include);
  const brush = phrasing(
    local,
    sample.nib,
    cells,
    letters,
    !!ink?.hollow,
    sample.reference.density,
  );
  return {
    ...run,
    cells: layout,
    ...brush,
    shape: (sheet, boxes) => brush.shape?.(sheet, boxes.filter(include)),
  };
}
export function handDrawnSound(...args: Parameters<typeof motionSound>) {
  const plan = motionSound(...args);
  if (plan || /[!?]$/u.test(args[3])) return plan;
  return handInk(...args);
}
