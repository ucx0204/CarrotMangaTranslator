import type { ComicPageDetectionResult, LetteringReview } from "./contracts";
import { opaquePage } from "./preprocess";
import { possibleBalloonMark, reviewBalloonMarks } from "./balloonMarks";
import { possibleMarginColumn, reviewMarginColumns } from "./printedMargin";
import { balloonPrint, possibleBalloonPrint } from "./balloonPrint";
import { possibleClippedReading, clippedReadings } from "./clippedReading";
import { measureRimReading } from "../inpainting/workflowSideInk";

export function needsSourcePixels(result: ComicPageDetectionResult) {
  return (
    result.rimReadings?.length ||
    result.detections.some(possibleBalloonPrint) ||
    result.detections.some(possibleBalloonMark) ||
    result.detections.some(possibleClippedReading) ||
    result.detections.some((d) => possibleMarginColumn(d, result))
  );
}

function hasHints(raw: ComicPageDetectionResult, review: LetteringReview) {
  return (
    raw.letteringHints ||
    raw.clippedReadings ||
    raw.balloonReadings ||
    raw.rimReadings ||
    (review && needsSourcePixels(raw))
  );
}

export function exposeHints(
  raw: ComicPageDetectionResult,
  allow: LetteringReview,
  bitmap?: Uint8Array,
): ComicPageDetectionResult {
  if (!hasHints(raw, allow)) return raw;
  if (
    !allow ||
    (bitmap && !opaquePage(bitmap, raw.imageWidth, raw.imageHeight))
  ) {
    const {
      letteringHints: _draw,
      rimReadings: _rims,
      clippedReadings: _clips,
      balloonReadings: _readings,
      ...rest
    } = raw;
    return rest;
  }
  const reviewed = allow === "dialogue" ? raw : verifiedHints(raw, bitmap);
  if (!bitmap) return reviewed;
  const result =
    allow === "dialogue" ? reviewMarginColumns(raw, bitmap) : reviewed;
  const balloonReadings = balloonPrint(result, bitmap);
  return balloonReadings.length ? { ...result, balloonReadings } : result;
}
function verifiedHints(raw: ComicPageDetectionResult, bitmap?: Uint8Array) {
  const { imageWidth: w, imageHeight: h } = raw;
  const result = bitmap
    ? reviewMarginColumns(reviewBalloonMarks(raw, bitmap), bitmap)
    : raw;
  const { rimReadings, ...prior } = result;
  const clips = bitmap ? clippedReadings(result, bitmap) : [];
  if (!rimReadings && !clips.length) return result;
  const safe =
    bitmap && rimReadings
      ? rimReadings.filter((rim) => measureRimReading(bitmap, w, h, rim))
      : [];
  return {
    ...prior,
    ...(safe.length && { rimReadings: safe }),
    ...(clips.length && { clippedReadings: clips }),
  };
}
