import { measureStackedPause } from "./sourceFontSizePausePitch";
import type { SourceTextDirection } from "../../shared/textTypes";
import {
  measureComponentAffinity,
  type ComponentAffinityMeasurement,
} from "./sourceFontSizeComponentAffinity";
import { estimateSourceFontFace } from "./sourceFontSizeGeometry";
import {
  buildCrossProfile,
  closeSmallGaps,
  estimateLineCount,
  findActiveRuns,
  SOURCE_FONT_FACE_SCALE,
} from "./sourceFontSizeMath";
import type { SourceFontCoreMask } from "./sourceFontSizeRaster";
import type { SourceFontSizeEstimate } from "./sourceFontSizeGeometryTypes";
import type { OverlayItem } from "./types";
import type { SourceFontSizeHypothesisCandidate } from "./sourceFontSizePeerGatedTypes";
import { refineSourceFontFaceWithBody } from "./sourceFontSizeBodyEvidence";
import { measureLineFaces } from "./sourceFontSizeProjection";

export function measureSingleSourceGlyph(
  core: SourceFontCoreMask,
  direction: "horizontal" | "vertical",
): SourceFontSizeEstimate | undefined {
  if (
    core.componentCount > 12 ||
    core.foregroundRatio < 0.015 ||
    core.foregroundRatio > 0.47
  )
    return undefined;
  const profile = buildCrossProfile(core, direction);
  const mass = profile.reduce((sum, value) => sum + value, 0);
  let cumulative = 0;
  let first = -1;
  let last = -1;
  for (const [index, value] of profile.entries()) {
    cumulative += value;
    if (first < 0 && cumulative >= mass * 0.02) first = index;
    if (cumulative <= mass * 0.98 || last < 0) last = index;
  }
  const facePx = last - first + 1;
  return facePx >= 6
    ? { facePx, confidence: 0.65, method: "raster-core-v1" }
    : undefined;
}

/** OCR dots are an ambiguous occupancy hypothesis, not a new source column. */
export function measureSourceFontFaceForText(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  text: string,
  geometryConsensus: boolean,
) {
  const selected = selectSourceTextHypothesis(
    core,
    direction,
    text,
    geometryConsensus,
  );
  return {
    ...selected,
    estimate: selected.estimate
      ? refineSourceFontFaceWithBody(
          core,
          direction,
          selected.glyphCount,
          selected.estimate,
        )
      : recoverBodyBesidePunctuation(core, direction, text),
  };
}

/** A separate dot column is not another full-width text column. */
function recoverBodyBesidePunctuation(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  text: string,
) {
  if (!hasBodyAndPunctuation(text)) return null;
  const profile = buildCrossProfile(core, direction);
  const runs = closeSmallGaps(
    findActiveRuns(profile.map((value) => value > 0)),
    Math.max(1, Math.round(profile.length * 0.012)),
  );
  if (runs.length < 2 || runs.length > 4) return null;
  const widths = runs.map(([start, end]) => end - start);
  const widest = Math.max(...widths);
  if (!widths.some((width) => width <= widest * 0.3)) return null;
  const body = measureComponentAffinity(core, direction, runs.length);
  if (
    !body ||
    body.confidence < 0.7 ||
    body.primaryMassShare < 0.55 ||
    ratio(body.primaryFace, widest) > 1.15
  )
    return null;
  const faces = measureLineFaces(core, direction, runs.length);
  const matching = faces.filter(
    (face) => ratio(face, body.primaryFace) <= 1.15,
  );
  const [projectionFace] = matching;
  if (
    matching.length !== 1 ||
    projectionFace === undefined ||
    !faces.some((face) => face < body.primaryFace * 0.35)
  )
    return null;
  // Projection width and independently assembled body components agree. This
  // recovery neither rewrites the OCR string nor guesses a character count.
  return {
    confidence: Math.min(0.8, body.confidence),
    facePx:
      Math.sqrt(projectionFace * body.primaryFace) * SOURCE_FONT_FACE_SCALE,
    method: "raster-core-v1" as const,
  };
}

function hasBodyAndPunctuation(text: string): boolean {
  const body = text.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
  );
  return /[….·・⋯⋮]/u.test(text) && body !== null && body.length >= 2;
}

function dottedBodyLength(text: string, translation: string) {
  if (
    !/(?:\.{3}|…)/u.test(translation) ||
    !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
  )
    return;
  const parts = text.replace(/[!?！？]$/u, "").split(/(?:\.{3}){1,2}|…{1,2}/u);
  const body = parts.join("");
  if (
    parts.length !== 2 ||
    parts[0].length < 2 ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+$/u.test(body)
  )
    return;
  return body.length;
}

// In a single column the three small dots occupy one cell, not three
// full characters. Only relax the pitch limit when the ending is retained
// and the Korean body has fewer letters. The ink still fixes the size.
export function dottedReadingCells(text: string, translation: string) {
  if (!/(?:\.{3}|…)[!?！？]?$/u.test(text)) return;
  const length = dottedBodyLength(text, translation);
  const match = /^([가-힣]+)(?:\.{3}|…){1,2}[!?]?$/u.exec(translation);
  if (!length || !match || match[1].length >= length) return;
  return text.replace(/\.{3}/gu, "…").length;
}

export function readingCells(text: string, translation: string, lines: number) {
  const kana =
    /^(?:[\p{Script=Hiragana}\p{Script=Katakana}]ー*){2,}[!?！？]*$/u;
  if (text.length <= 16 && kana.test(text)) return text.length;
  if (lines === 1) return dottedReadingCells(text, translation);
}

function halfBody(core: SourceFontCoreMask, start: number, end: number) {
  const { width, height, mask } = core;
  let l = width,
    r = 0,
    t = height,
    b = 0,
    mass = 0;
  for (let y = start; y < end; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      l = Math.min(l, x);
      t = Math.min(t, y);
      r = Math.max(r, x + 1);
      b = y + 1;
      mass++;
    }
  }
  if (!mass || !l || !t || r === width || b === height) return;
  return { w: r - l, h: b - t, t, b, center: (l + r) / 2, mass };
}
type Body = NonNullable<ReturnType<typeof halfBody>>;

function alignedBodies(a: Body, b: Body, core: SourceFontCoreMask) {
  return (
    a.t <= core.height * 0.2 &&
    b.b >= core.height * 0.8 &&
    b.t - a.b >= core.width * 0.08 &&
    Math.min(a.w, a.h) >= core.width * 0.5 &&
    Math.min(a.w, a.h) >= 0.75 * Math.max(a.w, a.h) &&
    b.h >= 0.68 * a.h &&
    b.h <= 1.25 * a.h &&
    Math.abs(a.center - b.center) <= 0.21 * a.w
  );
}

function pairedFace(a: Body, b: Body, text: string, translation: string) {
  const face = Math.sqrt(a.w * a.h);
  if (/[ー!?！？]/u.test(text[1])) {
    const mark = text[1].normalize("NFKC").replace("ー", "—");
    if (
      translation.length !== 2 ||
      translation[1] !== mark ||
      b.w > a.w * (mark === "—" ? 0.35 : 0.58) ||
      b.mass > a.mass * 0.85
    )
      return;
    return face;
  }
  if (b.w < 0.75 * a.w || b.w > 1.25 * a.w) return;
  return Math.min(face, Math.sqrt(b.w * b.h));
}

export type StackedKanaMask = { core: SourceFontCoreMask; fromLine: boolean };

// Do not apply evidence from one OCR voter to an entire merged block.
export function sameReading(item: OverlayItem, fromLine: boolean) {
  // A low-confidence OCR fragment may have picked up another graphic as
  // the second glyph. Do not use that graphic to justify a larger body.
  if (!(Number(item.confidence) >= 0.65)) return false;
  const lock = item.sourceFontLineGeometry;
  if (!lock) return !fromLine;
  if (!fromLine || lock.lines.length !== 1) return false;
  const [{ bbox, sourceText }] = lock.lines;
  return (
    sourceText === (item.sourceText ?? item.jp) &&
    bbox.x === item.bbox.x &&
    bbox.y === item.bbox.y &&
    bbox.w === item.bbox.w &&
    bbox.h === item.bbox.h
  );
}

// Two short glyphs are sometimes labelled horizontal despite vertically
// stacked ink. Verify both halves and a clear inter-cell gap independently.
export function measureStackedKana(
  pair: StackedKanaMask | undefined,
  item: OverlayItem,
  estimate: SourceFontSizeEstimate,
) {
  if (!pair || !sameReading(item, pair.fromLine)) return;
  const { core } = pair;
  if (
    core.componentCount > 10 ||
    core.foregroundRatio < 0.05 ||
    core.foregroundRatio > 0.38 ||
    core.width < 16 ||
    core.width > 160 ||
    core.height < core.width * 1.55 ||
    core.height > core.width * 2.5
  )
    return;
  return stackedFace(
    core,
    item.sourceText ?? item.jp,
    item.translatedText ?? item.ko,
    estimate,
  );
}

function stackedFace(
  core: SourceFontCoreMask,
  text: string,
  translation: string,
  estimate: SourceFontSizeEstimate,
) {
  if (
    /^[\p{Script=Hiragana}\p{Script=Katakana}]\.{3}$/u.test(text) &&
    /^[가-힣](?:\.{3}|…)$/u.test(translation)
  ) {
    const mid = Math.floor(core.height / 2);
    return measureStackedPause(
      core,
      halfBody(core, 0, mid),
      halfBody(core, mid, core.height),
      estimate,
    );
  }
  if (
    estimate.confidence < 0.65 ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}][\p{Script=Hiragana}\p{Script=Katakana}ー!?！？]$/u.test(
      text,
    ) ||
    !/^[가-힣]{1,2}[—~…!?.]?$/u.test(translation)
  )
    return;
  const middle = Math.floor(core.height / 2);
  const top = halfBody(core, 0, middle);
  const bottom = halfBody(core, middle, core.height);
  if (!top || !bottom || !alignedBodies(top, bottom, core)) return;
  const face = pairedFace(top, bottom, text, translation);
  if (!face || face < 1.15 * estimate.facePx || face > 1.6 * estimate.facePx)
    return;
  return {
    ...estimate,
    facePx: Math.min(face, estimate.facePx * 1.4),
    confidence: Math.min(0.75, estimate.confidence),
  };
}

function dottedColumnMeasurements(
  candidate: SourceFontSizeHypothesisCandidate,
) {
  const { component, majorPitch } = candidate.trialAt(2) ?? {};
  if (
    !component ||
    !majorPitch ||
    component.lineCount !== 2 ||
    component.primaryMassShare < 0.8 ||
    majorPitch.bandFaces.length !== 2
  )
    return;
  return { component, majorPitch };
}

// A column containing a few letters and several dots can vote for the
// height of a dot. Only use the other column when it agrees with the ink
// body and that body could fit all letters, even in one column.
export function measureDottedColumnFace(
  candidate: SourceFontSizeHypothesisCandidate,
  text: string,
  translation: string,
) {
  if (candidate.formulaLineCount !== 2) return;
  const length = dottedBodyLength(text, translation);
  if (!length) return;
  const measurements = dottedColumnMeasurements(candidate);
  if (!measurements) return;
  const { component, majorPitch } = measurements;
  const { baseline } = candidate;
  const confidence = Math.min(
    baseline.confidence,
    component.confidence,
    majorPitch.confidence,
  );
  const pitch = Math.max(...majorPitch.bandFaces);
  const facePx = Math.min(pitch, component.primaryFace);
  const cell = Math.min(candidate.bboxCross / 2, candidate.bboxMajor / length);
  if (
    confidence < 0.65 ||
    Math.min(...majorPitch.bandFaces) > pitch * 0.3 ||
    ratio(pitch, component.primaryFace) > 1.12 ||
    Math.max(pitch, component.primaryFace) > cell ||
    facePx < baseline.facePx * 1.15 ||
    facePx > baseline.facePx * 1.5
  )
    return;
  return { ...baseline, facePx, confidence };
}

function selectSourceTextHypothesis(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  text: string,
  geometryConsensus: boolean,
) {
  const count = (value: string) =>
    Array.from(value).filter((g) => !/^\s$/u.test(g)).length;
  const glyphCount = count(text);
  const compactCount = count(text.replace(/\.{3}/gu, "…"));
  const estimate = estimateSourceFontFace(core, direction, glyphCount, {
    geometryConsensus,
  });
  const baseline = { estimate, glyphCount };
  if (compactCount < 2 || compactCount === glyphCount) return baseline;
  const cross = direction === "vertical" ? core.width : core.height;
  const major = direction === "vertical" ? core.height : core.width;
  const rawLines = estimateLineCount(glyphCount, cross, major);
  const compactLines = estimateLineCount(compactCount, cross, major);
  const rawBody = measureComponentAffinity(core, direction, rawLines);
  const compactBody = measureComponentAffinity(core, direction, compactLines);
  const bodyFace = resolveStableBodyFace(rawBody, compactBody);
  if (bodyFace === null) return baseline;
  const alternative = estimateSourceFontFace(core, direction, compactCount, {
    geometryConsensus,
  });
  if (!alternative) return baseline;
  const alternativeError = ratio(alternative.facePx, bodyFace);
  if (
    alternativeError > 1.15 ||
    (estimate && alternativeError >= ratio(estimate.facePx, bodyFace))
  )
    return baseline;
  return { estimate: alternative, glyphCount: compactCount };
}

function resolveStableBodyFace(
  raw: ComponentAffinityMeasurement | null,
  compact: ComponentAffinityMeasurement | null,
): number | null {
  if (
    !raw ||
    !compact ||
    Math.min(raw.confidence, compact.confidence) < 0.7 ||
    Math.min(raw.primaryMassShare, compact.primaryMassShare) < 0.65 ||
    ratio(raw.primaryFace, compact.primaryFace) > 1.12
  )
    return null;
  return Math.sqrt(raw.primaryFace * compact.primaryFace);
}

function ratio(a: number, b: number): number {
  return Math.max(a / Math.max(1, b), b / Math.max(1, a));
}
