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

export function trySourceLineFaces(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  lines: number,
) {
  if (!eligible(core, lines)) return;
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
  const measure = rasterStage("sourceComponentAffinity");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines);
  const data = new Float64Array(6);
  const status = measure(core.width, core.mask, plan, data);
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
  if (
    !eligible(core, lines) ||
    !Number.isInteger(glyphs) ||
    glyphs < 2 ||
    glyphs > 160
  )
    return;
  const measure = rasterStage("sourceMajorPitch");
  if (!measure) return;
  const plan = Uint32Array.of(Number(direction === "vertical"), lines, glyphs);
  const data = new Float64Array(2 * lines);
  const count = measure(core.width, core.mask, plan, data);
  if (!count || count > lines) return;
  return {
    masses: Array.from(data.subarray(0, count)),
    bandFaces: Array.from(data.subarray(lines, lines + count)).filter(Boolean),
  };
}
