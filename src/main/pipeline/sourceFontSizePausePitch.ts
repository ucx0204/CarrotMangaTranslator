import {
  buildCrossProfile,
  closeSmallGaps,
  findActiveRuns,
  maximumValueRatio,
  median,
  valuePairRatio,
  type SourceFontBand,
} from "./sourceFontSizeMath";
import type { SourceFontSizeHypothesisCandidate as Candidate } from "./sourceFontSizePeerGatedTypes";
import type { SourceFontCoreMask } from "./sourceFontSizeRaster";
import type { OverlayItem } from "./types";

const marks = /(?:\.{3}|…){1,2}/u;

// Source and translation must preserve the pause on the same edge. The
// parser can spell an entire Japanese ellipsis with three periods, so
// verify the printed dot count independently against the translation.
function pauseReading(source: string, text: string) {
  const original = marks.exec(source),
    translated = marks.exec(text);
  if (!original || !translated) return;
  const leading = original.index === 0;
  const body = source.replace(original[0], ""),
    words = text.replace(translated[0], "");
  if (
    leading
      ? translated.index !== 0
      : original.index !== body.length || translated.index !== words.length
  )
    return;
  if (
    !/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,18}$/u.test(
      body,
    ) ||
    !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(body) ||
    !/^[가-힣]{2,8}(?: [가-힣]{2,8}){0,2}$/u.test(words) ||
    words.replaceAll(" ", "").length > body.length
  )
    return;
  return {
    leading,
    count: body.length,
    words,
    dots: translated[0].replaceAll("…", "...").length,
  };
}
type Reading = NonNullable<ReturnType<typeof pauseReading>>;

function bodyColumns(core: SourceFontCoreMask, baseline: number) {
  const profile = buildCrossProfile(core, "vertical");
  const runs = closeSmallGaps(findActiveRuns(profile.map((v) => v > 0)), 1);
  const widths = runs.map(([a, b]) => b - a),
    max = Math.max(0, ...widths);
  if (
    max < baseline * 1.12 ||
    widths.some((w) => w > max * 0.61 && w < max * 0.75)
  )
    return;
  // A narrow strip may be a phonetic annotation. The full-size columns
  // still have to account for every character from the original reading.
  const heavy = runs.filter(([a, b]) => b - a >= max * 0.75);
  if (heavy.length && heavy.length <= 3) return heavy;
}

export function columnRows(
  core: SourceFontCoreMask,
  [left, right]: SourceFontBand,
) {
  const active = Array.from({ length: core.height }, (_, y) => {
    const row = core.width * y;
    return core.mask.subarray(row + left, row + right).includes(1);
  });
  return findActiveRuns(active);
}

function pausePitch(
  rows: SourceFontBand[],
  reading: Pick<Reading, "leading" | "dots">,
  dotWidth?: number,
) {
  const dots = reading.leading
    ? rows.splice(0, reading.dots)
    : rows.splice(-reading.dots);
  if (!rows.length) return;
  const heights = dots.map(([a, b]) => b - a),
    centers = dots.map(([a, b]) => (a + b) * 0.5);
  const gaps = centers.slice(1).map((center, i) => center - centers[i]);
  // Three evenly spaced dots stand in one full character cell. The next
  // printed glyph is two dot intervals from the nearest dot's centre.
  const pitch = median(gaps) * 3;
  const diameter = median(heights);
  const dotSize = dotWidth ? Math.sqrt(diameter * dotWidth) : diameter;
  if (
    maximumValueRatio(heights) > 1.45 ||
    maximumValueRatio(gaps) > 1.22 ||
    dotSize > pitch * 0.23 ||
    dotSize < pitch * 0.1
  )
    return;
  const end = reading.leading
    ? centers[centers.length - 1] + (2 * pitch) / 3
    : centers[0] - (2 * pitch) / 3;
  return { pitch, end };
}

function bodyCells(rows: SourceFontBand[], pitch: number) {
  // A single kana can have disconnected strokes, even across a sizable
  // gap. Merge only within one cell. Reject missing or irregular cells.
  const cells: SourceFontBand[] = [];
  for (const [start, end] of rows) {
    const last = cells.at(-1);
    if (last && end - last[0] <= pitch * 0.95) last[1] = end;
    else cells.push([start, end]);
  }
  const heights = cells.map(([a, b]) => b - a),
    centers = cells.map(([a, b]) => (b + a) * 0.5);
  if (
    heights.length < 2 ||
    heights.some((h) => h < pitch * 0.4 || h > pitch) ||
    centers.some(
      (c, i) => i > 0 && Math.abs(c - centers[i - 1] - pitch) > 0.2 * pitch,
    )
  )
    return;
  return { heights, centers };
}

function bodyHeight(rows: SourceFontBand[][], reading: Reading) {
  const idx = reading.leading ? rows.length - 1 : 0;
  const cadence = pausePitch(rows[idx], reading);
  if (!cadence) return;
  const { pitch, end } = cadence;
  const heights: number[] = [];
  for (const [i, row] of rows.entries()) {
    const cell = bodyCells(row, pitch);
    if (!cell) return;
    const near = reading.leading
      ? cell.centers[0]
      : cell.centers[cell.centers.length - 1];
    if (i === idx && Math.abs(near - end) > pitch * 0.18) return;
    heights.push(...cell.heights);
  }
  if (heights.length !== reading.count) return;
  return { h: median(heights), pitch };
}
function bodyFace(core: SourceFontCoreMask, base: number, reading: Reading) {
  const cols = bodyColumns(core, base);
  if (!cols) return;
  const body = bodyHeight(
    cols.map((col) => columnRows(core, col)),
    reading,
  );
  if (!body) return;
  const { h, pitch } = body,
    w = median(cols.map(([a, b]) => b - a));
  if (valuePairRatio(h, w) > 1.55 || h < 0.53 * pitch || w > pitch * 0.95)
    return;
  // Avoid enlarging a single word until the only place left for the
  // punctuation would be on another line, except for unusually wide print.
  if (
    reading.words.length === reading.count &&
    !reading.words.includes(" ") &&
    w < h * 1.28
  )
    return;
  const measured = Math.sqrt(h * w);
  if (measured <= pitch * 0.9) return measured;
}

export function measurePrintedPause(
  item: OverlayItem,
  candidate: Candidate,
  core: SourceFontCoreMask,
) {
  if (core.width > 512 || core.height > 1024) return;
  const reading = pauseReading(
    item.sourceText ?? item.jp,
    item.translatedText ?? item.ko,
  );
  if (!reading) return;
  const measured = bodyFace(core, candidate.baseline.facePx, reading);
  if (measured) return corroboratePitch(candidate, measured);
}
function corroboratePitch(candidate: Candidate, measured: number) {
  const { component, majorPitch } =
    candidate.trialAt(candidate.formulaLineCount) ?? {};
  if (!component || !majorPitch || component.primaryMassShare < 0.75) return;
  const base = candidate.baseline,
    confidence = Math.min(
      base.confidence,
      majorPitch.confidence,
      component.confidence,
    );
  if (confidence < 0.65) return;
  if (measured < base.facePx * 1.12 || measured > base.facePx * 1.58) return;
  if (
    Math.min(
      valuePairRatio(measured, component.primaryFace),
      valuePairRatio(measured, majorPitch.face),
    ) > 1.16
  )
    return;
  return {
    ...base,
    facePx: Math.min(1.38 * base.facePx, measured),
    confidence,
  };
}

// A vertical kana over an ellipsis may be labelled horizontal. Recover
// the first cell only if the printed dots form a centered, regular column.
type InkBand = {
  w: number;
  h: number;
  t: number;
  b: number;
  mass: number;
  center: number;
};
function alignedPause(core: SourceFontCoreMask, word: InkBand, dots: InkBand) {
  return (
    core.componentCount >= 4 &&
    core.componentCount <= 7 &&
    word.t <= core.height * 0.16 &&
    dots.b >= core.height * 0.84 &&
    dots.t - word.b >= core.width * 0.05 &&
    word.w >= core.width * 0.5 &&
    word.h >= core.height * 0.33 &&
    word.mass >= dots.mass * 2 &&
    Math.abs(dots.center - word.center) <= 0.12 * word.w
  );
}
function measuredDotPitch(core: SourceFontCoreMask, dots: InkBand) {
  const rows = columnRows(core, [0, core.width]);
  if (rows.length < 4 || rows.length > 5 || rows[rows.length - 3][0] !== dots.t)
    return;
  const cadence = pausePitch(rows, { leading: false, dots: 3 }, dots.w);
  if (
    cadence &&
    dots.w <= cadence.pitch * 0.24 &&
    dots.w >= cadence.pitch * 0.1
  )
    return cadence;
}
export function measureStackedPause(
  core: SourceFontCoreMask,
  word: InkBand | undefined,
  dots: InkBand | undefined,
  base: Candidate["baseline"],
) {
  if (
    !word ||
    !dots ||
    base.confidence < 0.65 ||
    !alignedPause(core, word, dots)
  )
    return;
  const cadence = measuredDotPitch(core, dots);
  if (!cadence) return;
  const { pitch, end } = cadence;
  if (
    Math.abs((word.t + word.b) / 2 - end) > pitch * 0.2 ||
    Math.max(word.h, word.w) > pitch ||
    word.h > 2 * word.w
  )
    return;
  const face = Math.sqrt(word.w * word.h);
  if (face < base.facePx * 1.15 || face > base.facePx * 1.6) return;
  return {
    ...base,
    facePx: Math.min(1.3 * base.facePx, face),
    confidence: Math.min(0.75, base.confidence),
  };
}
