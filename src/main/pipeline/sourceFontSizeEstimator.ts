import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox } from "../../shared/textTypes";
import { stripRichTextMarkup } from "../../shared/richTextMarkup";
import { loadFontMatchingPageRaster } from "../fontMatchingPageImage";
import {
  readingCells,
  measureDottedColumnFace,
  measureStackedKana,
  measureSingleSourceGlyph,
  type StackedKanaMask,
  measureSourceFontFaceForText,
} from "./sourceFontSizeTextEvidence";
import { measureKanaBody } from "./sourceFontSizeMajorPitch";
import { forAffinityTrials } from "./sourceFontSizeComponentAffinity";
import {
  measureParallelReading,
  measureSeparatePause,
  measureVerticalCells,
} from "./sourceFontSizeColumnCells";
import type { SourceFontSizeEstimate } from "./sourceFontSizeGeometryTypes";
import { clamp, median } from "./sourceFontSizeMath";
import type { FontMatchingRasterPage } from "./fontMatchingPagePixelPreprocessing";
import {
  buildSourceFontCoreMask,
  type SourceFontCoreMask,
} from "./sourceFontSizeRaster";
import {
  createSourceFontSizeHypothesisCandidate,
  refinePageSourceFontSizeHypotheses,
} from "./sourceFontSizePeerGatedLattice";
import type { SourceFontSizeHypothesisCandidate } from "./sourceFontSizePeerGatedTypes";
import { logPipelineWarning } from "./pipelineLogger";
import type { OverlayItem } from "./types";

const EMPTY_ESTIMATES: readonly (SourceFontSizeEstimate | undefined)[] = [];
const MAX_LINE_FACE_DISPERSION = 0.35;
type SourceFontLine = NonNullable<
  OverlayItem["sourceFontLineGeometry"]
>["lines"][number];
type SourceFontSizeItemMeasurement = Readonly<{
  estimate?: SourceFontSizeEstimate;
  hypothesis?: SourceFontSizeHypothesisCandidate;
  pair?: StackedKanaMask;
  vertical?: SourceFontCoreMask;
}>;

export async function estimatePageSourceFontSizes({
  enabled,
  matchKoreanReading,
  items,
  page,
  signal,
  loadRaster = loadFontMatchingPageRaster,
}: {
  enabled: boolean;
  /** Only for Korean typesetting. Keep raw measurements for font ranking. */
  matchKoreanReading?: boolean;
  items: readonly OverlayItem[];
  page: MangaPage;
  signal?: AbortSignal;
  loadRaster?: (
    page: MangaPage,
    signal?: AbortSignal,
  ) => Promise<FontMatchingRasterPage>;
}): Promise<readonly (SourceFontSizeEstimate | undefined)[]> {
  if (!enabled || items.length === 0) return EMPTY_ESTIMATES;
  try {
    throwIfAborted(signal);
    const raster = await loadRaster(page, signal);
    if (raster.width !== page.width || raster.height !== page.height) {
      throw new Error(
        "Source font-size raster dimensions do not match the page.",
      );
    }
    await yieldToEventLoop();
    const measurements: SourceFontSizeItemMeasurement[] = [];
    for (const item of items) {
      throwIfAborted(signal);
      measurements.push(
        measureSourceFontSizeItem(raster, item, signal, matchKoreanReading),
      );
      await yieldToEventLoop();
    }
    return refinePageMeasurements(
      measurements,
      matchKoreanReading ? items : undefined,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    logPipelineWarning("Source font-size matching failed closed for page", {
      error,
      pageId: page.id,
    });
    return EMPTY_ESTIMATES;
  }
}

export function estimateSourceFontSizeForItem(
  raster: FontMatchingRasterPage,
  item: OverlayItem,
  signal?: AbortSignal,
): SourceFontSizeEstimate | undefined {
  return measureSourceFontSizeItem(raster, item, signal).estimate;
}

function measureSourceFontSizeItem(
  raster: FontMatchingRasterPage,
  item: OverlayItem,
  signal?: AbortSignal,
  matchKoreanReading?: boolean,
): SourceFontSizeItemMeasurement {
  if (!isEligibleSourceSizeItem(item)) return {};
  const direction = item.direction;
  const sourceText = stripRichTextMarkup(item.sourceText ?? item.jp ?? "");
  const glyphCount = visibleGlyphCount(sourceText);
  if (glyphCount < 1 || glyphCount > 160) return {};
  if (glyphCount === 1) {
    if (
      !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}!?！？]$/u.test(
        sourceText.trim(),
      )
    )
      return {};
    const core = buildSourceFontCoreMask(raster, item.bbox, signal);
    return {
      estimate: core ? measureSingleSourceGlyph(core, direction) : undefined,
    };
  }
  const lineMeasurement = measureFromOcrLineGeometry(
    raster,
    item,
    direction,
    signal,
  );
  if (lineMeasurement) return lineMeasurement;
  const core = buildSourceFontCoreMask(raster, item.bbox, signal);
  if (!core) return {};
  return (
    measureTextBody(core, direction, sourceText, true) ?? {
      estimate: measureSeparatePause(item, core, matchKoreanReading),
    }
  );
}

function measureFromOcrLineGeometry(
  raster: FontMatchingRasterPage,
  item: OverlayItem,
  direction: "horizontal" | "vertical",
  signal?: AbortSignal,
): SourceFontSizeItemMeasurement | undefined {
  const geometry = item.sourceFontLineGeometry;
  if (
    geometry?.contractVersion !== "source-font-line-geometry-v1" ||
    geometry.source !== "ocr-geometry-lock" ||
    geometry.lines.length < 1
  ) {
    return undefined;
  }
  const voterIds = item.sourceCandidateMembership?.voterCandidateIds;
  const voterSet = voterIds ? new Set(voterIds) : null;
  const lineMeasurements = collectOcrLineMeasurements(
    raster,
    geometry.lines,
    direction,
    voterSet,
    signal,
  );
  if (lineMeasurements.length === 1) return lineMeasurements[0];
  const estimate = combineOcrLineEstimates(
    lineMeasurements.flatMap((measurement) =>
      measurement.estimate ? [measurement.estimate] : [],
    ),
  );
  return estimate ? { estimate } : undefined;
}

function collectOcrLineMeasurements(
  raster: FontMatchingRasterPage,
  lines: readonly SourceFontLine[],
  direction: "horizontal" | "vertical",
  voterSet: ReadonlySet<number> | null,
  signal?: AbortSignal,
): SourceFontSizeItemMeasurement[] {
  const seenLineKeys = new Set<string>();
  const measurements: SourceFontSizeItemMeasurement[] = [];
  for (const line of lines) {
    if (!claimSourceFontLine(line, voterSet, seenLineKeys)) continue;
    const measurement = measureSourceFontLine(raster, line, direction, signal);
    if (measurement) measurements.push(measurement);
  }
  return measurements;
}

function claimSourceFontLine(
  line: SourceFontLine,
  voterSet: ReadonlySet<number> | null,
  seenLineKeys: Set<string>,
): boolean {
  const lineKey = `${line.candidateId}:${line.bbox.x}:${line.bbox.y}:${line.bbox.w}:${line.bbox.h}`;
  if (
    !Number.isInteger(line.candidateId) ||
    line.candidateId <= 0 ||
    seenLineKeys.has(lineKey) ||
    (voterSet !== null && !voterSet.has(line.candidateId)) ||
    !isFiniteBbox(line.bbox)
  ) {
    return false;
  }
  seenLineKeys.add(lineKey);
  return true;
}

function measureSourceFontLine(
  raster: FontMatchingRasterPage,
  line: SourceFontLine,
  direction: "horizontal" | "vertical",
  signal?: AbortSignal,
): SourceFontSizeItemMeasurement | undefined {
  const text = stripRichTextMarkup(line.sourceText);
  const glyphCount = visibleGlyphCount(text);
  if (glyphCount < 2 || glyphCount > 160) return undefined;
  const core = buildSourceFontCoreMask(raster, line.bbox, signal);
  if (!core) return undefined;
  return measureTextBody(core, direction, text, false);
}

function measureTextBody(
  crop: SourceFontCoreMask,
  direction: "vertical" | "horizontal",
  text: string,
  geometryConsensus: boolean,
) {
  const core = forAffinityTrials(crop);
  const { estimate, glyphCount } = measureSourceFontFaceForText(
    core,
    direction,
    text,
    geometryConsensus,
  );
  if (!estimate) return;
  const hypothesis = createSourceFontSizeHypothesisCandidate({
    baseline: estimate,
    core,
    direction,
    glyphCount,
  });
  // The hypothesis already holds this mask. Keep its exact OCR provenance.
  if (
    direction === "horizontal" &&
    (glyphCount === 2 || (glyphCount === 4 && text.endsWith("...")))
  )
    return {
      estimate,
      hypothesis,
      pair: { core, fromLine: !geometryConsensus },
    };
  const vertical =
    direction === "vertical" && !geometryConsensus ? core : undefined;
  return { estimate, hypothesis, vertical };
}

function refinePageMeasurements(
  measurements: readonly SourceFontSizeItemMeasurement[],
  readings?: readonly OverlayItem[],
): readonly (SourceFontSizeEstimate | undefined)[] {
  const candidateSlots = measurements.flatMap((measurement, index) =>
    measurement.hypothesis
      ? [{ hypothesis: measurement.hypothesis, index }]
      : [],
  );
  const refined = refinePageSourceFontSizeHypotheses(
    candidateSlots.map((slot) => slot.hypothesis),
  );
  const refinedByIndex = new Map(
    candidateSlots.map((slot, index) => [slot.index, refined[index]]),
  );
  return measurements.map((measurement, index) => {
    const estimate = refinedByIndex.get(index) ?? measurement.estimate;
    const { hypothesis, pair, vertical } = measurement;
    if (!readings || !estimate || !hypothesis) return estimate;
    return (
      koreanReading(readings[index], hypothesis, estimate, pair, vertical) ??
      estimate
    );
  });
}

// A narrow vertical kana stem can dominate horizontal projection. Require
// the component body and every column's writing-axis measurement to agree.
// The full pitch is a ceiling, so touching glyphs cannot vote for a double.
function measuredKanaFace(
  candidate: SourceFontSizeHypothesisCandidate,
  estimate: SourceFontSizeEstimate,
  cells: number,
) {
  const lines = candidate.formulaLineCount;
  const { component, majorPitch: pitch } = candidate.trialAt(lines) ?? {};
  if (
    !component ||
    !pitch ||
    component.lineCount !== lines ||
    pitch.bandFaces.length !== lines ||
    component.primaryMassShare < 0.75
  )
    return;
  const confidence = Math.min(
    estimate.confidence,
    component.confidence,
    pitch.confidence,
  );
  const largest = Math.max(component.primaryFace, ...pitch.bandFaces);
  const face = measureKanaBody(pitch, component, estimate.facePx);
  const cell = Math.min(
    candidate.bboxCross / lines,
    (candidate.bboxMajor * lines) / cells,
  );
  if (
    confidence < 0.65 ||
    largest > 0.95 * cell ||
    !face ||
    face > estimate.facePx * 1.65
  )
    return;
  return {
    ...estimate,
    facePx: Math.min(face, estimate.facePx * 1.5),
    confidence,
  };
}

// Keep role-specific sizing, peer corrections and literal user lines intact.
function koreanReading(
  item: OverlayItem,
  candidate: SourceFontSizeHypothesisCandidate,
  estimate: SourceFontSizeEstimate,
  pair?: StackedKanaMask,
  vertical?: SourceFontCoreMask,
) {
  const text = item.sourceText ?? item.jp;
  const translation = item.translatedText ?? item.ko;
  if (
    item.fontRole ||
    candidate.baseline.facePx !== estimate.facePx ||
    candidate.glyphCount !== text.length ||
    !/[가-힣]/u.test(translation) ||
    /[<>\r\n]/u.test(translation)
  )
    return;
  if (candidate.direction === "horizontal")
    return measureStackedKana(pair, item, estimate);
  if (candidate.formulaLineCount > 2)
    return measureParallelReading(item, candidate, vertical);
  const cells = readingCells(text, translation, candidate.formulaLineCount);
  const matched = cells
    ? measuredKanaFace(candidate, estimate, cells)
    : measureDottedColumnFace(candidate, text, translation);
  return matched ?? measureVerticalCells(item, candidate, vertical);
}

function combineOcrLineEstimates(
  lineEstimates: readonly SourceFontSizeEstimate[],
): SourceFontSizeEstimate | undefined {
  if (lineEstimates.length === 0) return undefined;
  if (lineEstimates.length === 1) return lineEstimates[0];
  const faces = lineEstimates.map((estimate) => estimate.facePx);
  const facePx = median(faces);
  const dispersion =
    median(faces.map((face) => Math.abs(face - facePx))) / Math.max(1, facePx);
  if (dispersion > MAX_LINE_FACE_DISPERSION) return undefined;
  const baseConfidence = median(
    lineEstimates.map((estimate) => estimate.confidence),
  );
  return {
    confidence: clamp(baseConfidence - dispersion * 0.3, 0.5, 0.94),
    facePx,
    method: "raster-core-v1",
  };
}

function visibleGlyphCount(value: string): number {
  // Used only for eligibility. Occupancy alternatives need raster agreement.
  return Array.from(value.replace(/\.{3}/gu, "…")).filter(
    (grapheme) => !/^\s$/u.test(grapheme),
  ).length;
}

function isFiniteBbox(value: BBox): boolean {
  return (
    [value.x, value.y, value.w, value.h].every(Number.isFinite) &&
    value.w > 0 &&
    value.h > 0
  );
}

function isEligibleSourceSizeItem(
  item: OverlayItem,
): item is OverlayItem & { direction: "horizontal" | "vertical" } {
  const role = item.textRole || "ordinary";
  const direction = item.direction;
  return (
    role === "ordinary" &&
    (direction === "horizontal" || direction === "vertical") &&
    Math.abs(Number(item.angle ?? 0)) <= 3
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
