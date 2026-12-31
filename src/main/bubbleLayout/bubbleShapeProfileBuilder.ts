import { tryBubbleBands } from "../runtimeSupport/nativeBalloon";
import type {
  BubbleLayout,
  BubbleShapeRegion,
  BubbleShapeSpan,
} from "../../shared/bubbleLayout";
import type { BubbleLayoutEnvelope } from "../../shared/bubbleLayoutPadding";
import { pixelsToBbox } from "../../shared/geometry";
import type {
  BBox,
  RenderTextDirection,
  SourceTextDirection,
} from "../../shared/textTypes";
import type { RefinedBubbleRegion } from "./bubbleMaskTypes";
import { partitionSameBlockBubbleRegions } from "./bubbleSameBlockRegionPartition";
import { padBubbleShapeProfile } from "./bubbleShapeProfilePadding";
import type { InpaintingWindowMask } from "../inpainting/inpaintingEngine";
import { unionWindowMasks } from "../inpainting/koharuTypographyMask";

export type BubbleShapeProfileInput = {
  regions: RefinedBubbleRegion[];
  pageWidth: number;
  pageHeight: number;
  /** Page-space pixel bounds of the source text used to reject tiny shards. */
  textBounds?: BBox;
  renderDirection: RenderTextDirection;
  sourceDirection: SourceTextDirection;
  confidence: number;
  modelId: string;
  sourceImageRevision: string;
  insetPx: number;
  regionGapPx: number;
  /** Transient inpainting only; rendering still separates same-block lobes. */
  sourceEraseMask?: boolean;
  paddingRatio?: number;
};

export type BubbleShapeProfileResult = {
  renderBbox: BBox;
  renderBboxSpace: "normalized_1000";
  bubbleLayout: BubbleLayout;
  /** Job-local raster: render bands lose curved seams and secondary runs. */
  sourceEraseConstraint?: InpaintingWindowMask;
};

const DOMINANT_TEXT_REGION_MIN_COVERAGE = 0.7;
const SECONDARY_TEXT_REGION_MAX_COVERAGE = 0.15;
type MaskInterval = { start: number; end: number };

export function buildBubbleShapeProfile(
  input: BubbleShapeProfileInput,
): BubbleShapeProfileResult | null {
  let ordered = orderBubbleRegions(input.regions, input.sourceDirection);
  if (!input.sourceEraseMask)
    ordered = partitionSameBlockBubbleRegions(ordered, input.regionGapPx);
  if (ordered.length === 0) return null;
  let profile = buildProfileData(ordered, input.renderDirection);
  if (!profile) return null;
  const dominantRegionIndex = selectDominantTextRegionIndex(
    profile.regions.map((item) => item.profile),
    profile.pixelBounds,
    input.textBounds,
    input.renderDirection,
  );
  if (dominantRegionIndex !== null) {
    ordered = [profile.regions[dominantRegionIndex].source];
    profile = buildProfileData(ordered, input.renderDirection);
    if (!profile) return null;
  }
  const rawBubbleLayout: BubbleLayout = {
    version: 1,
    direction: input.renderDirection,
    confidence: clamp(input.confidence, 0, 1),
    origin: "detected",
    modelId: input.modelId,
    sourceImageRevision: input.sourceImageRevision,
    insetRatio: 0,
    regions: profile.regions.map((item) => item.profile),
  };
  const padded = padBubbleShapeProfile(rawBubbleLayout, input.paddingRatio);
  if (!padded) return null;
  const paddedPixelBounds = cropBoundsToLogicalEnvelope(
    profile.pixelBounds,
    padded.envelope,
    input.renderDirection,
  );
  return {
    ...(input.sourceEraseMask
      ? {
          sourceEraseConstraint: input.regions
            .map(({ bounds, mask: data }) => ({ bounds, data }))
            .reduce(unionWindowMasks),
        }
      : {}),
    renderBbox: pixelsToBbox(
      paddedPixelBounds,
      input.pageWidth,
      input.pageHeight,
    ),
    renderBboxSpace: "normalized_1000",
    bubbleLayout: {
      ...padded.bubbleLayout,
      insetRatio: clamp(
        input.insetPx /
          Math.max(1, Math.min(paddedPixelBounds.w, paddedPixelBounds.h)),
        0,
        0.49,
      ),
    },
  };
}

function cropBoundsToLogicalEnvelope(
  bounds: BBox,
  envelope: BubbleLayoutEnvelope,
  direction: RenderTextDirection,
): BBox {
  const blockExtent = envelope.blockEnd - envelope.blockStart;
  const inlineExtent = envelope.inlineEnd - envelope.inlineStart;
  if (direction === "horizontal") {
    return {
      x: bounds.x + envelope.inlineStart * bounds.w,
      y: bounds.y + envelope.blockStart * bounds.h,
      w: inlineExtent * bounds.w,
      h: blockExtent * bounds.h,
    };
  }
  return {
    x: bounds.x + envelope.blockStart * bounds.w,
    y: bounds.y + envelope.inlineStart * bounds.h,
    w: blockExtent * bounds.w,
    h: inlineExtent * bounds.h,
  };
}

function buildProfileData(
  regions: RefinedBubbleRegion[],
  renderDirection: RenderTextDirection,
): {
  pixelBounds: BBox;
  regions: Array<{
    source: RefinedBubbleRegion;
    profile: BubbleShapeRegion;
  }>;
} | null {
  const pixelBounds = unionBounds(regions.map((region) => region.bounds));
  if (pixelBounds.w < 2 || pixelBounds.h < 2) return null;
  const profiledRegions = regions
    .map((source) => ({
      source,
      profile: buildRegionProfile(source, pixelBounds, renderDirection),
    }))
    .filter((item) => item.profile.spans.length > 0);
  return profiledRegions.length > 0
    ? { pixelBounds, regions: profiledRegions }
    : null;
}

function selectDominantTextRegionIndex(
  regions: BubbleShapeRegion[],
  renderBounds: BBox,
  textBounds: BBox | undefined,
  direction: RenderTextDirection,
): number | null {
  if (
    !textBounds ||
    textBounds.w <= 0 ||
    textBounds.h <= 0 ||
    regions.length <= 1
  ) {
    return null;
  }
  const coverages = regions.map((region) =>
    resolveTextCoverage(region, renderBounds, textBounds, direction),
  );
  const primaryIndex = coverages.reduce(
    (best, coverage, index) => (coverage > coverages[best] ? index : best),
    0,
  );
  return coverages[primaryIndex] >= DOMINANT_TEXT_REGION_MIN_COVERAGE &&
    coverages.every(
      (coverage, index) =>
        index === primaryIndex ||
        coverage <= SECONDARY_TEXT_REGION_MAX_COVERAGE,
    )
    ? primaryIndex
    : null;
}

function resolveTextCoverage(
  region: BubbleShapeRegion,
  renderBounds: BBox,
  textBounds: BBox,
  direction: RenderTextDirection,
): number {
  const coveredArea = region.spans.reduce(
    (total, span) =>
      total +
      intersectionArea(spanToPixels(span, renderBounds, direction), textBounds),
    0,
  );
  return clamp(coveredArea / Math.max(1, textBounds.w * textBounds.h), 0, 1);
}

function spanToPixels(
  span: BubbleShapeSpan,
  renderBounds: BBox,
  direction: RenderTextDirection,
): BBox {
  if (direction === "horizontal") {
    return {
      x: renderBounds.x + span.inlineStart * renderBounds.w,
      y: renderBounds.y + span.blockStart * renderBounds.h,
      w: (span.inlineEnd - span.inlineStart) * renderBounds.w,
      h: (span.blockEnd - span.blockStart) * renderBounds.h,
    };
  }
  return {
    x: renderBounds.x + span.blockStart * renderBounds.w,
    y: renderBounds.y + span.inlineStart * renderBounds.h,
    w: (span.blockEnd - span.blockStart) * renderBounds.w,
    h: (span.inlineEnd - span.inlineStart) * renderBounds.h,
  };
}

function intersectionArea(left: BBox, right: BBox): number {
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.w, right.x + right.w);
  const y2 = Math.min(left.y + left.h, right.y + right.h);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

function orderBubbleRegions(
  regions: RefinedBubbleRegion[],
  sourceDirection: SourceTextDirection,
): RefinedBubbleRegion[] {
  const rows: RefinedBubbleRegion[][] = [];
  const topOrdered = [...regions].sort(
    (left, right) => left.bounds.y - right.bounds.y,
  );
  for (const region of topOrdered) {
    const row = rows.find((candidate) =>
      belongsToRow(
        region.bounds,
        candidate.map((item) => item.bounds),
      ),
    );
    if (row) row.push(region);
    else rows.push([region]);
  }
  return rows.flatMap((row) =>
    row.sort((left, right) =>
      sourceDirection === "vertical"
        ? right.bounds.x - left.bounds.x
        : left.bounds.x - right.bounds.x,
    ),
  );
}

function belongsToRow(bounds: BBox, row: BBox[]): boolean {
  const rowTop = Math.min(...row.map((item) => item.y));
  const rowBottom = Math.max(...row.map((item) => item.y + item.h));
  const overlap = Math.max(
    0,
    Math.min(bounds.y + bounds.h, rowBottom) - Math.max(bounds.y, rowTop),
  );
  return overlap / Math.max(1, Math.min(bounds.h, rowBottom - rowTop)) >= 0.3;
}

function buildRegionProfile(
  region: RefinedBubbleRegion,
  renderBounds: BBox,
  direction: RenderTextDirection,
): BubbleShapeRegion {
  const blockLength = direction === "horizontal" ? region.height : region.width;
  const bandSize = Math.max(1, Math.ceil(blockLength / 96));
  const spans: BubbleShapeSpan[] = [];
  const pairs = tryBubbleBands(region, direction === "horizontal", bandSize);
  let offset = 0;
  for (let start = 0; start < blockLength; start += bandSize) {
    const end = Math.min(blockLength, start + bandSize);
    const interval = pairs
      ? { start: pairs[offset++], end: pairs[offset++] }
      : intersectBandInterval(region, direction, start, end);
    if (!interval || interval.end <= interval.start) continue;
    spans.push(
      normalizeSpan(region, renderBounds, direction, start, end, interval),
    );
  }
  return { spans };
}

function intersectBandInterval(
  region: RefinedBubbleRegion,
  direction: RenderTextDirection,
  start: number,
  end: number,
): MaskInterval | null {
  let intervals: MaskInterval[] = [
    {
      start: 0,
      end: direction === "horizontal" ? region.width : region.height,
    },
  ];
  for (let block = start; block < end; block += 1) {
    intervals = intersectMaskIntervals(
      intervals,
      scanMaskLine(region, direction, block),
    );
    if (intervals.length === 0) return null;
  }
  return intervals.reduce<MaskInterval | null>(
    (best, interval) =>
      !best || interval.end - interval.start > best.end - best.start
        ? interval
        : best,
    null,
  );
}

function intersectMaskIntervals(
  left: MaskInterval[],
  right: MaskInterval[],
): MaskInterval[] {
  const output: MaskInterval[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const a = left[leftIndex];
    const b = right[rightIndex];
    const start = Math.max(a.start, b.start);
    const end = Math.min(a.end, b.end);
    if (end > start) output.push({ start, end });
    if (a.end <= b.end) leftIndex += 1;
    else rightIndex += 1;
  }
  return output;
}

function scanMaskLine(
  region: RefinedBubbleRegion,
  direction: RenderTextDirection,
  block: number,
): MaskInterval[] {
  const inlineLength =
    direction === "horizontal" ? region.width : region.height;
  const intervals: MaskInterval[] = [];
  let start = -1;
  for (let inline = 0; inline < inlineLength; inline += 1) {
    const index =
      direction === "horizontal"
        ? block * region.width + inline
        : inline * region.width + block;
    if (region.mask[index]) {
      if (start < 0) start = inline;
    } else if (start >= 0) {
      intervals.push({ start, end: inline });
      start = -1;
    }
  }
  if (start >= 0) intervals.push({ start, end: inlineLength });
  return intervals;
}

function normalizeSpan(
  region: RefinedBubbleRegion,
  renderBounds: BBox,
  direction: RenderTextDirection,
  blockStart: number,
  blockEnd: number,
  inline: { start: number; end: number },
): BubbleShapeSpan {
  const horizontal = direction === "horizontal";
  const blockAxis = horizontal ? "y" : "x";
  const inlineAxis = horizontal ? "x" : "y";
  const blockExtent = horizontal ? renderBounds.h : renderBounds.w;
  const inlineExtent = horizontal ? renderBounds.w : renderBounds.h;
  const block = (value: number) =>
    ratio(
      region.bounds[blockAxis] + value - renderBounds[blockAxis],
      blockExtent,
    );
  const across = (value: number) =>
    ratio(
      region.bounds[inlineAxis] + value - renderBounds[inlineAxis],
      inlineExtent,
    );
  return {
    blockStart: block(blockStart),
    blockEnd: block(blockEnd),
    inlineStart: across(inline.start),
    inlineEnd: across(inline.end),
  };
}

function unionBounds(boxes: BBox[]): BBox {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(...boxes.map((box) => box.y + box.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

function ratio(value: number, total: number): number {
  return clamp(value / Math.max(1, total), 0, 1);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
