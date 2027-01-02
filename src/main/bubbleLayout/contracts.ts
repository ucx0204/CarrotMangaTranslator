import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import type { DirectMlDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";
import { KOHARU_LAYOUT_LABELS } from "./constants";
import type { InpaintingWindowMask } from "../inpainting/inpaintingEngine";

export type ComicDetectionLabel = (typeof KOHARU_LAYOUT_LABELS)[number];
export type ComicDetectionLabelId = 0 | 1 | 2 | 3;
export type ComicDetectionBox = [number, number, number, number];

export type KoharuInstanceMask = {
  /** Full-page grid by default. Strip masks retain the rows surrounding foreground. */
  logits: Float32Array;
  width: number;
  height: number;
  strip?: {
    /** Vertical crop in source pixels. */
    y: number;
    height: number;
    /** Untrimmed grid height and the first retained row in that grid. */
    rows: number;
    first: number;
    /** Worker-only crop of a detection. Keep the original horizontal sampling grid. */
    columns?: { total: number; first: number };
  };
};

export type ComicPageDetection = {
  labelId: ComicDetectionLabelId;
  label: ComicDetectionLabel;
  /** Absolute source-image pixel coordinates in x1, y1, x2, y2 order. */
  box: ComicDetectionBox;
  score: number;
  /** KoharuLayout instance mask. Parser-produced detections always carry it. */
  mask?: KoharuInstanceMask;
  /** Decoration on this automatic OCR pass. The raw detector remains unchanged. */
  reviewAsDrawing?: true;
  /** Isolated print on the original page, verified only for automatic OCR. */
  verifiedColumn?: "margin" | "pair";
  /** Source y after a separate group of emphasis marks above a reading. */
  firstGlyph?: number;
};

/** Restore the detector's uniform grid for binary geometry and path ownership. */
export function restoreStripMask(mask: KoharuInstanceMask): KoharuInstanceMask {
  if (!mask.strip) return mask;
  const { rows, first, columns } = mask.strip;
  const width = columns?.total ?? mask.width;
  const logits = new Float32Array(rows * width);
  if (!columns) logits.set(mask.logits, first * width);
  else
    for (let y = 0; y < mask.height; y++)
      logits.set(
        mask.logits.subarray(y * mask.width, (y + 1) * mask.width),
        (first + y) * width + columns.first,
      );
  return { width, height: rows, logits };
}

export function maskColumns(mask: KoharuInstanceMask) {
  return mask.strip?.columns ?? { total: mask.width, first: 0 };
}

/** Pixel centre on the source page to row coordinate on the stored grid. */
export function maskRow(
  mask: KoharuInstanceMask,
  y: number,
  imageHeight: number,
) {
  const strip = mask.strip;
  return strip
    ? ((y - strip.y) / strip.height) * strip.rows - 0.5 - strip.first
    : (y / imageHeight) * mask.height - 0.5;
}

export type KoharuExecutionProvider = "dml" | "cpu";

export type NativeLayoutRequest = {
  bitmap: Uint8Array;
  width: number;
  height: number;
  modelPath: string;
  directMl?: DirectMlDeviceRequest;
  providerPreference?: readonly KoharuExecutionProvider[];
};

export type ClippedReading = {
  detected: ComicDetectionBox;
  outline: ComicDetectionBox;
};

/** A re-detection may recover print without replacing the user's FX review. */
export type LetteringReview = boolean | "dialogue";

export type ComicPageDetectionResult = {
  imageWidth: number;
  imageHeight: number;
  detections: ComicPageDetection[];
  /** Optional coordinates for a manual review tool. Never own mask pixels. */
  letteringHints?: ComicDetectionBox[];
  /** An explicit OCR pass still has to confirm every probe twice. */
  rimReadings?: RimReading[];
  clippedReadings?: ClippedReading[];
  /** Unclaimed printed ink, never an additional detector instance or erase mask. */
  balloonReadings?: ComicDetectionBox[];
  executionProvider?: "dml" | "cpu" | "wasm" | "cuda";
  preparedText?: ReadonlyMap<
    string,
    (InpaintingWindowMask & { label?: "onomatopoeia" }) | null
  >;
};

/**
 * Job-local Koharu output passed from the bubble prepass to inpainting.
 * It is never persisted in chapter data: the full-page instance logits are
 * retained only long enough to build the text/SFX erase mask.
 */
export type KoharuTypographySegmentation = Pick<
  ComicPageDetectionResult,
  "imageWidth" | "imageHeight" | "detections"
> & {
  /** Original-page coordinates, checked against the same block's full-page instance. */
  contextualText?: ReadonlyMap<
    string,
    InpaintingWindowMask & { label?: "onomatopoeia" }
  >;
};

export type AssociatedComicBubble = {
  bubble: ComicPageDetection;
  textDetections: ComicPageDetection[];
};

export type ComicDetectionAssociations = {
  bubbles: AssociatedComicBubble[];
  unassociatedBubbleText: ComicPageDetection[];
  freeText: ComicPageDetection[];
};

export function resolveComicDetectionLabel(
  labelId: ComicDetectionLabelId,
): ComicDetectionLabel {
  return KOHARU_LAYOUT_LABELS[labelId];
}

export function isComicDetectionLabelId(
  value: number,
): value is ComicDetectionLabelId {
  return Number.isInteger(value) && value >= 0 && value < 4;
}
