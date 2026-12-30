import { separateDialoguePause } from "../../shared/textWrapping";
import { columnRows, measurePrintedPause } from "./sourceFontSizePausePitch";
import { measureComponentAffinity } from "./sourceFontSizeComponentAffinity";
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
import type { MajorPitchMeasurement } from "./sourceFontSizeMajorPitch";
import { measureRepeatedColumnFace } from "./sourceFontSizePeerGatedUpward";
import { sameReading } from "./sourceFontSizeTextEvidence";
import type { OverlayItem } from "./types";

// Two compact words can occupy separate lines even when the Korean
// reading has as many syllables as the original. Do not break a name.
function fitsShortReading(text: string, ko: string) {
  const syllables = ko.replace(/[^가-힣]/gu, "").length;
  return (
    syllables < text.length ||
    (syllables === text.length &&
      /^[가-힣]{2,4}[,!?]? [가-힣]{2,4}[.!?]?$/u.test(ko))
  );
}

// Treat three vertically printed dots as one cell only when the Korean
// reading kept the pauses. Leave multi-cell trailing punctuation intact.
function singleColumn(text: string, ko: string) {
  if (
    !/^(?:[\p{Script=Hiragana}\p{Script=Katakana}ー]|\.{3})+[!?！？]?$/u.test(
      text,
    )
  )
    return;
  const pauses = text.match(/\.{3}/gu)?.length ?? 0;
  if (!pauses) {
    if (!fitsShortReading(text, ko)) return;
  } else if (
    pauses > 2 ||
    /\.{6}/u.test(text) ||
    (ko.match(/\.{3}|…/gu)?.length ?? 0) !== pauses
  )
    return;
  return Array.from(text.replaceAll("...", "…"), (glyph) =>
    glyph === "…" ? 3 : 1,
  );
}

function columnCells(text: string, ko: string, lines: number) {
  if (lines === 1) return singleColumn(text, ko);
  // Small phonetic annotations can make the cross-axis formula vote for
  // one extra column. Restrict recovery to complete parallel readings.
  const columns = lines - 1;
  if (
    columns < 2 ||
    columns > 3 ||
    text.length % columns ||
    !/\p{Script=Han}/u.test(text) ||
    !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
  )
    return;
  return Array<number>(text.length / columns).fill(1);
}

function columnWidths(
  core: SourceFontCoreMask,
  columns: number,
  baseline: number,
) {
  const widths = findActiveRuns(
    buildCrossProfile(core, "vertical").map((v) => v > 0),
  ).map(([s, e]) => e - s);
  const bodies = widths.filter((w) => w >= baseline * 1.1);
  const small = widths.filter((w) => w < baseline * 1.1);
  if (
    bodies.length !== columns ||
    maximumValueRatio(bodies) > 1.15 ||
    (columns === 1) !== (small.length === 0) ||
    Math.max(0, ...small) > 0.55 * Math.min(...bodies)
  )
    return;
  return median(bodies);
}

function rowHeights(cells: number[], runs: SourceFontBand[]) {
  const heights = [],
    centers: number[] = [],
    dots = [];
  let index = 0;
  for (const count of cells) {
    if (index + count > runs.length) return;
    const start = runs[index][0],
      end = runs[index + count - 1][1];
    heights.push(end - start);
    centers.push((start + end) * 0.5);
    if (count > 1)
      for (let n = index; n < index + count; n++)
        dots.push(runs[n][1] - runs[n][0]);
    index += count;
  }
  const gaps = centers.slice(1).map((center, i) => center - centers[i]);
  if (
    index !== runs.length ||
    maximumValueRatio(heights) > 1.32 ||
    maximumValueRatio(gaps) > 1.16
  )
    return;
  const h = median(heights);
  if (
    dots.length &&
    (maximumValueRatio(dots) > 1.35 || Math.max(...dots) > 0.32 * h)
  )
    return;
  return h;
}

function projectedCells(
  core: SourceFontCoreMask,
  cells: number[],
  columns: number,
  baseline: number,
) {
  const w = columnWidths(core, columns, baseline);
  if (!w) return;
  const raw = findActiveRuns(
    buildCrossProfile(core, "horizontal").map((v) => v > 0),
  );
  const expected = cells.reduce((a, b) => a + b);
  const rows =
    raw.length > expected
      ? closeSmallGaps(raw, Math.max(1, Math.round(w * 0.14)))
      : raw;
  const h = rowHeights(cells, rows);
  if (
    !h ||
    valuePairRatio(w, h) > 1.35 ||
    w > (core.width / columns) * 0.9 ||
    h > (core.height / cells.length) * 0.94
  )
    return;
  return { w, h };
}

function corroboratedFace(c: Candidate, cells: number[], w: number, h: number) {
  const lines = c.formulaLineCount;
  const { component, majorPitch: pitch } = c.trialAt(lines) ?? {};
  if (!pitch || pitch.confidence < 0.65) return;
  if (lines === 1) {
    if (
      !component ||
      component.primaryMassShare < 0.8 ||
      component.confidence < 0.65 ||
      valuePairRatio(w, component.primaryFace) > 1.1
    )
      return;
    if (
      cells.includes(3)
        ? pitch.face > 0.35 * h
        : valuePairRatio(h, pitch.face) > 1.1
    )
      return;
    return {
      face: Math.sqrt(w * h),
      confidence: Math.min(component.confidence, pitch.confidence),
    };
  }
  return parallelFace(c, pitch, h);
}

function parallelFace(c: Candidate, pitch: MajorPitchMeasurement, h: number) {
  const lines = c.formulaLineCount;
  const other = c.trialAt(lines - 1)?.projection;
  if (
    !other ||
    other.confidence < c.baseline.confidence + 0.05 ||
    valuePairRatio(h, other.facePx) > 1.1 ||
    pitch.bandFaces.filter((v) => valuePairRatio(v, h) <= 1.16).length <
      lines - 1
  )
    return;
  return {
    face: Math.min(h, other.facePx),
    confidence: Math.min(other.confidence, pitch.confidence),
  };
}

export function measureParallelReading(
  item: OverlayItem,
  c: Candidate,
  core?: SourceFontCoreMask,
) {
  const text = item.sourceText ?? item.jp;
  if (!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return;
  return measureRepeatedColumnFace(c) ?? measureVerticalCells(item, c, core);
}

function cellPattern(item: OverlayItem, lines: number) {
  return columnCells(
    item.sourceText ?? item.jp,
    item.translatedText ?? item.ko,
    lines,
  );
}

/** A narrow stem or ruby should not determine the size of a whole dialogue.
 * Require the unchanged single OCR crop, repeated ink heights, a regular
 * pitch and independent component or projection evidence. Only the Korean
 * reading is affected. The raw measurement still drives font selection. */
export function measureVerticalCells(
  item: OverlayItem,
  c: Candidate,
  core?: SourceFontCoreMask,
) {
  if (
    !core ||
    c.baseline.confidence < 0.65 ||
    c.glyphCount > 30 ||
    !sameReading(item, true)
  )
    return;
  const regular = measuredCells(item, c, core);
  if (
    regular ||
    !/(?:\.{3}|…)/u.test(item.sourceText ?? item.jp) ||
    !verifiedReading(item)
  )
    return regular;
  return measurePrintedPause(item, c, core);
}

function measuredCells(
  item: OverlayItem,
  c: Candidate,
  core: SourceFontCoreMask,
) {
  const cells = cellPattern(item, c.formulaLineCount);
  if (!cells || cells.length < 3 || cells.length > 10) return;
  const base = c.baseline;
  const spans = projectedCells(
    core,
    cells,
    Math.max(1, c.formulaLineCount - 1),
    base.facePx,
  );
  if (!spans) return;
  const result = corroboratedFace(c, cells, spans.w, spans.h);
  if (
    !result ||
    result.face < base.facePx * 1.15 ||
    result.face > base.facePx * 1.65
  )
    return;
  return {
    ...base,
    facePx: Math.min(result.face, base.facePx * 1.45),
    confidence: Math.min(base.confidence, result.confidence),
  };
}

function verifiedDots(runs: SourceFontBand[], w: number, face: number) {
  if (runs.length !== 6 || w < 2 || w > face * 0.32) return false;
  const heights = runs.map(([start, end]) => end - start);
  const gaps = runs.slice(1).map(([start], i) => start - runs[i][0]);
  return (
    maximumValueRatio(heights) <= 1.35 &&
    maximumValueRatio(gaps) <= 1.25 &&
    valuePairRatio(w, median(heights)) <= 1.35 &&
    gaps.every((g) => g >= face * 0.28 && g <= face * 0.58)
  );
}

function pauseFace(
  core: SourceFontCoreMask,
  body: SourceFontBand,
  dots: SourceFontBand,
  count: number,
) {
  const w = body[1] - body[0];
  const glyphs = columnRows(core, body);
  const rows =
    glyphs.length > count
      ? closeSmallGaps(glyphs, Math.max(1, Math.round(w * 0.1)))
      : glyphs;
  const h = rowHeights(Array<number>(count).fill(1), rows);
  const marks = columnRows(core, dots);
  if (
    !h ||
    valuePairRatio(w, h) > 1.24 ||
    !verifiedDots(marks, dots[1] - dots[0], h) ||
    Math.abs(rows[0][0] - marks[0][0]) > h * 0.4 ||
    h > (core.height / count) * 0.95 ||
    Math.max(body[0], dots[0]) - Math.min(body[1], dots[1]) < 0.3 * w
  )
    return;
  const component = measureComponentAffinity(core, "vertical", 2);
  if (
    !component ||
    component.confidence < 0.7 ||
    component.primaryMassShare < 0.7 ||
    valuePairRatio(component.primaryFace, w) > 1.15
  )
    return;
  return {
    confidence: Math.min(0.8, component.confidence),
    facePx: Math.sqrt(w * h),
    method: "raster-core-v1" as const,
  };
}

function verifiedReading(item: OverlayItem) {
  const geometry = item.sourceFontLineGeometry;
  if (
    geometry?.contractVersion !== "source-font-line-geometry-v1" ||
    geometry.source !== "ocr-geometry-lock" ||
    !sameReading(item, true)
  )
    return false;
  const { candidateId } = geometry.lines[0],
    voters = item.sourceCandidateMembership?.voterCandidateIds;
  return (
    Number.isInteger(candidateId) &&
    candidateId > 0 &&
    (!voters || voters.includes(candidateId))
  );
}

// Used only after the normal source measurement abstained. A printed
// column of evenly spaced dots has no say in the adjacent word's height.
export function measureSeparatePause(
  item: OverlayItem,
  core: SourceFontCoreMask,
  matchKoreanReading: boolean | undefined,
) {
  if (
    !matchKoreanReading ||
    item.direction !== "vertical" ||
    item.fontRole ||
    !verifiedReading(item)
  )
    return;
  const pause = separateDialoguePause(
    item.sourceText ?? item.jp,
    item.translatedText ?? item.ko,
  );
  if (!pause) return;
  const lines = findActiveRuns(
    buildCrossProfile(core, "vertical").map((v) => v > 0),
  );
  if (lines.length !== 2) return;
  const [left, right] = lines;
  return pause.leading
    ? pauseFace(core, left, right, pause.count)
    : pauseFace(core, right, left, pause.count);
}
