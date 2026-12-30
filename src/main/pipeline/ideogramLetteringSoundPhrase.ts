import type { PNG } from "pngjs";
import { pressureFace } from "./ideogramLetteringHandInk";
import { texturedSound } from "./ideogramLetteringSoundSurface";
import { screenedEffect } from "./ideogramLetteringHalftone";
import type { TranslationBlock, BBox } from "../../shared/textTypes";
import {
  shadowLetters,
  clearedPoints,
  soundClusters,
  soundExtent,
  localPress,
  measuredLeader,
} from "./ideogramLetteringSoundClusters";
import { printEffect } from "./ideogramLetteringSoundFinish";
import { outlinedPhrase } from "./ideogramLetteringSoundMarks";
import { reviewedSoundInk, type SoundInk } from "./ideogramLetteringSoundInk";
import type {
  SoundComposition,
  SoundCell,
} from "./ideogramLetteringSoundLayout";
import { soundPressure, runBrush } from "./ideogramLetteringSoundPen";

type Size = { width: number; height: number };
type Field = NonNullable<ReturnType<typeof clearedPoints>>;
const comma = /[,，、.。·•]/u;
const extendedSound =
  /^(?:[가-힣]{1,5}[ー—―–,，、]|[가-힣]{1,3}[ー—―–][가-힣]{1,3})$/u;
const longMark = /[ー—―–…⋯]/u;
const group = /^[가-힣]{1,4}[!?…]{0,2}$/u;

function clamp(low: number, v: number, high: number) {
  return Math.max(low, Math.min(v, high));
}

function centered(
  src: Size,
  x: number,
  y: number,
  w: number,
  h: number,
  angle = 0,
): SoundCell {
  w = Math.min(w, src.width * 0.9);
  h = Math.min(h, src.height * 0.9);
  return {
    x: clamp(w * 0.05, x - w / 2, src.width - w * 1.05),
    y: clamp(h * 0.05, y - h / 2, src.height - h * 1.05),
    w,
    h,
    angle,
  };
}
function glyphWidth(c: string) {
  if (comma.test(c)) return 0.36;
  if (/[…⋯]/u.test(c)) return 0.59;
  if (/[ー—―–]/u.test(c)) return 1.37;
  if (/[!?]/u.test(c)) return 0.63;
  return 1;
}
function verticalMark(c: string, vertical: boolean) {
  return vertical && longMark.test(c) ? Math.PI / 2 : 0;
}

// Infer the direction of travel from the whole run. Only use local
// centers when the eraser actually covered both ends of the selected area.
function track(
  src: Size,
  field: Field | undefined,
  vertical: boolean,
  reverse: boolean,
) {
  const w = src.width,
    h = src.height;
  const fallback = vertical
    ? { x: 0.14 * w, y: 0.08 * h, w: w * 0.72, h: h * 0.84 }
    : { x: w * 0.06, y: h * 0.12, w: w * 0.88, h: h * 0.76 };
  if (!field || reverse) return fallback;
  const box = soundExtent(field.points);
  if (vertical ? box.h < h * 0.56 : box.w < w * 0.56) return fallback;
  return box;
}

function singleRun(
  src: Size,
  text: string,
  vertical: boolean,
  field: Field | undefined,
  reverse: boolean,
  compact: boolean,
) {
  const b = track(src, field, vertical, reverse);
  const glyphs = Array.from(text),
    units: number[] = glyphs.map(glyphWidth);
  if (compact) units[units.length - 1] = 0.55;
  const length = units.reduce((v, n) => v + n, 0);
  const pitch = (vertical ? b.h : b.w) / length;
  const along = Math.min(
    pitch * 0.89,
    (vertical ? src.width : src.height) * 1.25,
  );
  const width = vertical
    ? Math.min(src.width * 0.78, along * 1.24)
    : Math.min(src.height * 0.82, along * 1.22);
  let offset = vertical ? b.y : b.x;
  return glyphs.map((c, i) => {
    const at = offset + (pitch * units[i]) / 2;
    offset += pitch * units[i];
    const cross = width * (comma.test(c) ? 0.27 : 1);
    const span = along * units[i] * (comma.test(c) ? 0.72 : 1);
    if (!vertical) return centered(src, at, b.y + b.h / 2, span, cross);
    const shift = comma.test(c) ? width * 0.26 : 0;
    const center = b.x + b.w / 2;
    const press =
      field && !reverse
        ? localPress(field.points, at, pitch, cross, center)
        : { x: center, width: cross };
    const height = /[가-힣]/u.test(c)
      ? Math.min(span, press.width * 1.36)
      : span;
    return centered(
      src,
      press.x + shift,
      at,
      press.width,
      height,
      verticalMark(c, true),
    );
  });
}

function wordCells(src: Size, word: string, b: BBox, vertical: boolean) {
  const glyphs = Array.from(word);
  const lengths = glyphs.map(glyphWidth);
  const count = lengths.reduce((v, n) => v + n, 0);
  const unit = (vertical ? b.h : b.w) / count;
  const cross = vertical ? b.w : b.h;
  const size = Math.min(cross * (vertical ? 1.02 : 1.2), unit * 1.17);
  const span = Math.min(unit * 0.91, size * (vertical ? 1.65 : 1.24));
  let offset = vertical ? b.y : b.x;
  return glyphs.map((c, i) => {
    const at = offset + (unit * lengths[i]) / 2;
    offset += unit * lengths[i];
    const mark = span * lengths[i];
    return vertical
      ? centered(src, b.x + b.w / 2, at, size, mark, verticalMark(c, true))
      : centered(src, at, b.y + b.h / 2, mark, size);
  });
}
function overlap(a: BBox, b: BBox) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > Math.min(a.w * a.h, b.w * b.h) * 0.04;
}

function several(src: Size, field: Field, vertical: boolean, words: string[]) {
  const clusters = soundClusters(field.points, words.length, vertical, src);
  if (!clusters) return;
  if (clusters.some((b) => b.w < src.width * 0.09 || b.h < src.height * 0.08))
    return;
  const cells = words.flatMap((word, i) =>
    wordCells(src, word, clusters[i], vertical),
  );
  if (cells.some((a, i) => cells.slice(0, i).some((b) => overlap(a, b))))
    return;
  return cells;
}

// A thin repeated sound inside a large balloon can leave all four
// edges of the approved region empty. Retain each separate beat.
function narrowTrack(src: Size, runs: BBox[], whole: boolean) {
  return (
    whole &&
    runs.every(
      (b) =>
        b.w < src.width * 0.36 && b.w > src.width * 0.14 && b.h > b.w * 1.3,
    )
  );
}
// Recurring syllables often trail off with the action. Follow the
// measured strokes only when their centers and size support this reading.
function receding(src: Size, field: Field, word: string) {
  const glyphs = word.replace(/[.…⋯]$/u, "");
  const runs = soundClusters(field.points, glyphs.length, true, src);
  if (!runs) return;
  if (narrowTrack(src, runs, glyphs === word))
    return runs.map((b) => wordCells(src, word[0], b, true)[0]);
  const first = runs[0],
    last = runs[runs.length - 1];
  if (first.w < last.w * 1.22 || first.w < runs[1].w || first.h < last.h * 0.65)
    return;
  const cells: SoundCell[] = [];
  let prev = src.width,
    floor = 0;
  for (const b of runs) {
    const side = Math.min(prev * 0.95, b.w * 1.45, b.h * 1.45);
    if (side < src.width * 0.17 || b.y + b.h / 2 < floor) return;
    const w = side,
      h = Math.min(b.h * 1.1, side);
    cells.push(centered(src, b.x + b.w / 2, b.y + b.h / 2, w, h));
    prev = side;
    floor = b.y;
  }
  if (word.length !== glyphs.length) {
    const end = cells[cells.length - 1];
    const h = Math.min(src.height - end.y - end.h, end.h * 0.74);
    if (h < end.h * 0.33) return;
    cells.push(
      centered(
        src,
        end.x + end.w * 0.35,
        end.y + end.h + h * 0.61,
        h,
        h,
        Math.PI / 2,
      ),
    );
  }
  if (cells.some((b, i) => i > 0 && overlap(cells[i - 1], b))) return;
  return cells;
}

function separateWords(words: string[], vertical: boolean) {
  if (!vertical && words.length === 2 && words[0] === words[1])
    return group.test(words[0]);
  if (
    words.length < 3 ||
    words.length > 5 ||
    !words.every((w) => group.test(w))
  )
    return false;
  const repeated = new Set(words).size;
  if (vertical && repeated === 1) return false;
  return repeated < words.length || /[!?]/u.test(words[words.length - 1]);
}
function effectKind(text: string, vertical: boolean) {
  const words = text.split(/ +/u);
  if (separateWords(words, vertical)) return "scattered";
  if (vertical && /^([가-힣])\1{2,4}[.…⋯]?$/u.test(text)) return "receding";
  if (extendedSound.test(text)) return "single";
  if (
    (vertical || /[.…⋯]$|!!$/u.test(text)) &&
    /^[가-힣]{1,5}(?:[.…⋯·•]{1,3}[!?]?|[!?]{1,2}|[~〜～][.…⋯]?)$/u.test(text)
  )
    return "single";
  if (
    vertical &&
    /^(?:[가-힣]{5}|[가-힣]{1,4} [가-힣]{1,4})$/u.test(text) &&
    words[0] !== words[1] &&
    text.length <= 6
  )
    return "single";
}

function brushFor(style: PNG, text: string, reverse: boolean, ink?: SoundInk) {
  if (reverse || ink?.hollow) return;
  return runBrush(style, text);
}

function phraseFace(
  reversed: boolean,
  ink: SoundInk | undefined,
  pen: number,
  weight: number,
  kind: Kind,
  shared: boolean,
) {
  if (reversed) return "jua";
  if (ink && (shared || ink.hollow)) return ink.specimen.fontFamily;
  if (kind === "receding" && pen > 0.055)
    return weight > 0.51 ? "black-han-sans" : "dohyeon";
  return pressureFace(pen);
}
function finish(
  block: TranslationBlock,
  style: PNG,
  shared: boolean,
  field: Field | undefined,
  form: {
    text: string;
    target: Size;
    vertical: boolean;
    kind: Kind;
    reverse: boolean;
    cells: SoundCell[];
    outline: ReturnType<typeof outlinedPhrase>;
  },
): SoundComposition | undefined {
  const { cells, kind, text, vertical, reverse } = form;
  const { density, pen: width } = field ?? { density: 0, pen: 0 };
  const pen = width * Math.sqrt(text.replace(/[^가-힣]/gu, "").length);
  const area = cells.reduce((sum, c) => sum + c.w * c.h, 0);
  const weight = (density * style.width * style.height) / area;
  if (weight > 0.93 && !vertical && !reverse) return;
  const base = { ...block, translatedText: text.replace(/[^가-힣]/gu, "") };
  let ink = reviewedSoundInk(base, style, form.target);
  // The hollow center of a balloon can enclose several independent effects.
  // Reject its boundary if the erased lettering itself was densely filled.
  if (!shared && ink?.hollow && weight > 0.46) ink = undefined;
  return {
    cells,
    keepText: true,
    fontFamily: phraseFace(reverse, ink, pen, weight, kind, shared),
    arrangement: vertical
      ? "columns, top to bottom, right to left"
      : "staggered words, left to right",
    display: printEffect(cells, ink, density, reverse, form.outline?.pen),
    shape: brushFor(style, text, reverse, ink),
  };
}
type Kind = ReturnType<typeof effectKind>;
function diffuseInk(text: string, style: PNG) {
  return /^[가-힣]{1,5}[,，、!?]?$/u.test(text) && shadowLetters(style);
}
function tryLettering(kind: Kind, reverse: boolean, text: string) {
  return (
    !kind ||
    (kind === "single" && !reverse && /[!?]$|[가-힣][ー—―–][가-힣]/u.test(text))
  );
}
export function soundPhrase(
  block: TranslationBlock,
  local: PNG,
  style: PNG,
  text: string,
  target: Size,
  background?: PNG,
  styleClean?: PNG,
): SoundComposition | undefined {
  if (text.length > 23 || !background) return;
  const vertical = target.height > target.width * 1.14;
  const kind = effectKind(text, vertical);
  const reverse = diffuseInk(text, style);
  if (tryLettering(kind, reverse, text)) {
    const print =
      printedEmphasis(local, style, text, background, styleClean) ??
      texturedSound(block, local, style, text, target, background, styleClean);
    if (print || !(kind || reverse)) return print;
  }
  const field = clearedPoints(local, background, target);
  if (!field && !reverse) return;
  const marks = outlinedPhrase(local, background, style, text, vertical, field);
  const cells = positions(local, kind, text, vertical, field, reverse, marks);
  if (!cells || cells.length !== text.replaceAll(" ", "").length) return;
  return finish(block, style, style !== local, field, {
    cells,
    kind,
    text,
    vertical,
    reverse,
    target,
    outline: marks,
  });
}
function positions(
  src: Size,
  kind: ReturnType<typeof effectKind>,
  text: string,
  vertical: boolean,
  field: Field | undefined,
  reverse: boolean,
  outline: ReturnType<typeof outlinedPhrase>,
) {
  if (kind === "scattered" && field)
    return several(src, field, vertical, text.split(/ +/u));
  if (kind === "receding" && field) return receding(src, field, text);
  return singleRun(
    src,
    text.replaceAll(" ", ""),
    vertical,
    field,
    reverse,
    !!outline?.compact,
  );
}

// A lengthener between two sounds or a final exclamation still belongs to
// the same printed run. Only the syllables determine the source poses.
function printedEmphasis(
  local: PNG,
  style: PNG,
  text: string,
  background: PNG,
  styleClean?: PNG,
) {
  if (!/^[가-힣][가-힣ー—―–]{1,4}[!?]{0,2}$/u.test(text)) return;
  const letters = text.replace(/[^가-힣]/gu, "");
  if (
    letters === text ||
    letters.length < 2 ||
    local.height > local.width * 1.2
  )
    return;
  const paper = style === local ? background : styleClean;
  const run = screenedEffect(style, letters, local, paper);
  if (!run) return;
  const glyphs = Array.from(text);
  const advances = glyphs.map((c) =>
    /[!?]/u.test(c) ? 0.31 : /[가-힣]/u.test(c) ? 1 : 0.59,
  );
  const unit = (local.width * 0.9) / advances.reduce((a, b) => a + b, 0);
  let x = local.width * 0.05,
    index = 0;
  const cells = glyphs.map((c, i) => {
    const w = advances[i] * unit;
    const body = run.cells[Math.min(index, letters.length - 1)];
    const symbol = /[!?]/u.test(c);
    const h = Math.min(local.height * 0.76, unit * 1.32);
    const cx = x + w / 2;
    const cy = clamp(h * 0.56, body.y + body.h / 2, local.height - h * 0.56);
    const y = symbol ? cy + h * 0.22 : cy;
    x += w;
    if (/[가-힣]/u.test(c)) index++;
    return centered(local, cx, y, w * 0.9, symbol ? h * 0.53 : h, body.angle);
  });
  return {
    ...run,
    cells: measuredLeader(local, text) ?? cells,
    keepText: true,
    display: (mask: PNG, model?: PNG) =>
      run.display(soundPressure(mask, model)),
  };
}
