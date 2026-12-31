import type { SourceTextDirection } from "../../shared/textTypes";
import { trySourceLineFaces } from "../runtimeSupport/nativeReadingLayoutFont";
import {
  buildCrossProfile,
  median,
  projectionInkSpan,
} from "./sourceFontSizeMath";
import type { SourceFontCoreMask } from "./sourceFontSizeRaster";
import { selectLineBands } from "./sourceFontSizeProjectionBands";

const DOMINANT_PROJECTION_MASS = 0.85;
type Band = [number, number];
type BandMeasurement = { face: number; mass: number };

export function measureLineFaces(
  core: SourceFontCoreMask,
  direction: SourceTextDirection,
  expectedLines: number,
  glyphCount?: number,
): number[] {
  const native = trySourceLineFaces(core, direction, expectedLines, glyphCount);
  if (native) return native;
  const profile = buildCrossProfile(core, direction);
  const bands = selectLineBands(profile, expectedLines);
  // A later band owns any shared coordinates. The dense interval still uses
  // the original profile, including all pixels in the selected interval.
  const remaining = profile.slice();
  const measurements: BandMeasurement[] = [];
  for (let index = bands.length - 1; index >= 0; index--) {
    const [start, end] = bands[index];
    const measurement = measureBand(
      remaining.slice(start, end),
      bands[index],
      profile,
    );
    remaining.fill(0, start, end);
    if (measurement) measurements.unshift(measurement);
  }
  return selectReliableFaces(measurements);
}

function measureBand(
  counts: number[],
  [start, end]: Band,
  profile: readonly number[],
): BandMeasurement | null {
  const mass = counts.reduce((sum, value) => sum + value, 0);
  if (mass < 3) return null;
  const rawFace = projectionInkSpan(counts, mass, start);
  const denseSpan = shortestProjectionMassSpan(profile.slice(start, end));
  // Restore the dominant interval to a full-width estimate. Ruby/satellite
  // modes below 15% stay outside the core, while the visible span is a cap.
  const denseFace = denseSpan / DOMINANT_PROJECTION_MASS;
  return { face: Math.min(rawFace, denseFace), mass };
}

function selectReliableFaces(
  measurements: readonly BandMeasurement[],
): number[] {
  if (measurements.length === 0) return [];
  const massCenter = Math.max(
    1,
    median(measurements.map((measurement) => measurement.mass)),
  );
  const reliable = measurements.filter(
    (measurement) => measurement.mass >= massCenter * 0.12,
  );
  return (reliable.length > 0 ? reliable : measurements)
    .map((measurement) => measurement.face)
    .filter((value) => Number.isFinite(value) && value > 0);
}

function shortestProjectionMassSpan(profile: readonly number[]): number {
  // This original band contains at least the three pixels claimed above.
  // The full interval is therefore a valid initial span.
  const total = profile.reduce((sum, value) => sum + value, 0);
  const target = total * DOMINANT_PROJECTION_MASS;
  let best = profile.length;
  let end = 0;
  let mass = 0;
  for (let start = 0; start < profile.length; start += 1) {
    while (end < profile.length && mass < target) {
      mass += profile[end];
      end += 1;
    }
    if (mass >= target) best = Math.min(best, end - start);
    mass -= profile[start];
  }
  return best;
}
