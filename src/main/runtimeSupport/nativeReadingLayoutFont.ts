import type { SourceTextDirection } from "../../shared/textTypes";
import type { SourceFontCoreMask } from "../pipeline/sourceFontSizeRaster";
import { rasterStage } from "./nativeRaster";

// These are independent measurements of one OCR crop. The caller keeps
// the text, confidence math, and all font-selection / fallback decisions.
function eligible({ width, height, mask }: SourceFontCoreMask, lines: number) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width * height === mask.length &&
    mask.length <= 1_000_000 &&
    Number.isInteger(lines) &&
    lines >= 1 &&
    lines <= 12
  );
}

type Trial = {
  direction: SourceTextDirection;
  lines: number;
  glyphs: number;
  values: Float64Array;
};

// Only the estimator's private immutable crop is registered. Keep a
// single observation per crop, never a page cache or a writable mask.
const trials = new WeakMap<SourceFontCoreMask, Trial | null>();

export function registerSourceTrials<T extends SourceFontCoreMask>(core: T): T {
  trials.set(core, null);
  return core;
}

function activeTrial(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  lines: number,
) {
  const current = trials.get(core);
  return current?.direction === direction && current.lines === lines
    ? current
    : undefined;
}

function validGlyphCount(glyphs: number) {
  return Number.isInteger(glyphs) && glyphs >= 2 && glyphs <= 160;
}

function validTrial(values: Float64Array, lines: number) {
  const [faces, bands, component] = values;
  return (
    Number.isInteger(faces) &&
    faces >= 0 &&
    faces <= lines &&
    Number.isInteger(bands) &&
    bands >= 1 &&
    bands <= lines &&
    (component === 0 || component === 1) &&
    values.every(Number.isFinite)
  );
}

function measureTrial(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  lines: number,
  glyphs?: number,
) {
  const current = activeTrial(core, direction, lines);
  if (
    current ||
    glyphs === undefined ||
    !validGlyphCount(glyphs) ||
    !trials.has(core)
  )
    return current;
  const measure = rasterStage("sourceTrial");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines, glyphs);
  // Three counts, six component values, line faces, masses and band faces.
  const values = new Float64Array(9 + 3 * lines);
  if (
    measure(core.width, core.mask, plan, values) !== 1 ||
    !validTrial(values, lines)
  )
    return;
  const trial = { direction, lines, glyphs, values };
  trials.set(core, trial);
  return trial;
}

export function trySourceLineFaces(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  lines: number,
  glyphs?: number,
) {
  if (!eligible(core, lines)) return;
  const trial = measureTrial(core, direction, lines, glyphs);
  if (trial) return Array.from(trial.values.subarray(9, 9 + trial.values[0]));
  const measure = rasterStage("sourceLineFaces");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines);
  const faces = new Float64Array(lines);
  const count = measure(core.width, core.mask, plan, faces);
  if (count !== undefined && count <= lines)
    return Array.from(faces.subarray(0, count));
}

export function trySourceComponentAffinity(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  lines: number,
) {
  if (!eligible(core, lines)) return;
  const trial = activeTrial(core, direction, lines);
  if (trial)
    return readAffinity(trial.values[2], trial.values.subarray(3, 9), lines);
  const measure = rasterStage("sourceComponentAffinity");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines);
  const data = new Float64Array(6);
  return readAffinity(measure(core.width, core.mask, plan, data), data, lines);
}

function readAffinity(
  status: number | undefined,
  data: Float64Array,
  lines: number,
) {
  if (status === 0) return null;
  if (status !== 1) return;
  const [
    componentCount,
    lineCount,
    primaryFace,
    primaryMassShare,
    dispersion,
    secondary,
  ] = data;
  if (
    !componentCount ||
    !lineCount ||
    lineCount > lines ||
    primaryFace < 4 ||
    !data.every(Number.isFinite)
  )
    return;
  return {
    componentCount,
    lineCount,
    primaryFace,
    primaryMassShare,
    dispersion,
    secondaryFace: secondary || undefined,
  };
}

export function trySourceMajorPitch(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  glyphs: number,
  lines: number,
) {
  if (!eligible(core, lines) || !validGlyphCount(glyphs)) return;
  const trial = activeTrial(core, direction, lines);
  if (trial?.glyphs === glyphs)
    return readPitch(trial.values[1], trial.values.subarray(9 + lines), lines);
  const measure = rasterStage("sourceMajorPitch");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines, glyphs);
  const data = new Float64Array(2 * lines);
  return readPitch(measure(core.width, core.mask, plan, data), data, lines);
}

function readPitch(
  count: number | undefined,
  data: Float64Array,
  lines: number,
) {
  if (!count || count > lines) return;
  return {
    masses: Array.from(data.subarray(0, count)),
    bandFaces: Array.from(data.subarray(lines, lines + count)).filter(Boolean),
  };
}
