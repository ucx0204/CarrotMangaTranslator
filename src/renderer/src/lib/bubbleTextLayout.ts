import {
  isUsableBubbleLayout,
  type BubbleLayout,
  type BubbleShapeRegion,
} from "../../../shared/bubbleLayout";
import type { RenderTextDirection } from "../../../shared/textTypes";
import { resolveDisjointBubbleLayout } from "../../../shared/bubbleLayoutDisjoint";
import type { TextLineSlot } from "./textLineTypes";
import {
  BUBBLE_SLOT_COORDINATE_EPSILON,
  combineBubbleRegionPlanPrefixes,
  intersectBubbleRegionLineBand,
} from "../../../shared/bubbleShapeSlotPrimitives";

const MAX_BUBBLE_TEXT_LINES = 128;
const MAX_PLANS_PER_SLOT_COUNT = 64;
const COORDINATE_EPSILON = BUBBLE_SLOT_COORDINATE_EPSILON;

export type BubbleSlotPlanInput = {
  /** Physical extent of the block axis (height for horizontal, width for vertical). */
  blockExtentPx: number;
  /** Physical extent of the inline axis (width for horizontal, height for vertical). */
  inlineExtentPx: number;
  fontWidthScale: number;
  /** Physical thickness of one line/column band on the block axis. */
  lineHeightPx: number;
  /** Text-derived upper bound; no plan can consume more than this many slots. */
  maximumSlotCount?: number;
  preferBodyCenter?: boolean;
  intermediateCenters?: boolean;
  renderDirection: RenderTextDirection;
};

/**
 * Build finite, reading-order slot plans for shape-aware text wrapping.
 *
 * Every line band must be covered across its complete line height. Its usable
 * inline interval is the intersection of all scanline spans touched by that
 * band, which prevents glyphs from leaking into a balloon's curved edges.
 *
 * A plan ends in one region. Earlier regions use their maximum centered
 * capacity, while the terminal region is tried from one centered line upward.
 * This naturally flows fused balloon lobes in their stored reading order.
 */
export function resolveBubbleTextSlotPlans(
  value: unknown,
  input: BubbleSlotPlanInput,
): TextLineSlot[][] {
  if (!isBubbleLayoutEligible(value, input)) return [];
  const layout =
    resolveDisjointBubbleLayout(value, {
      blockExtentPx: input.blockExtentPx,
      inlineExtentPx: input.inlineExtentPx,
    }) ?? value;
  const maximumSlotCount = resolveMaximumSlotCount(input.maximumSlotCount);
  const regionPlans = layout.regions.map((region, regionIndex) =>
    resolveRegionSlotPlans(region, regionIndex, input, maximumSlotCount),
  );
  // A single lobe is already in ascending line-count and centre order.
  // No prefix combinations or copies of these slot arrays are needed.
  if (regionPlans.length === 1) return regionPlans[0];
  return combineRegionSlotPlans(regionPlans, maximumSlotCount);
}

export function resolveBubbleRegionLineInterval(
  region: BubbleShapeRegion,
  blockStart: number,
  blockEnd: number,
): { inlineStart: number; inlineEnd: number } | null {
  return intersectBubbleRegionLineBand(region, blockStart, blockEnd);
}

function isBubbleLayoutEligible(
  value: unknown,
  input: BubbleSlotPlanInput,
): value is BubbleLayout {
  return (
    isUsableBubbleLayout(value) &&
    value.direction === input.renderDirection &&
    isPositiveFinite(input.blockExtentPx) &&
    isPositiveFinite(input.inlineExtentPx) &&
    isPositiveFinite(input.fontWidthScale) &&
    isPositiveFinite(input.lineHeightPx)
  );
}

function resolveRegionSlotPlans(
  region: BubbleShapeRegion,
  regionIndex: number,
  input: BubbleSlotPlanInput,
  maximumSlotCount: number,
): TextLineSlot[][] {
  const first = region.spans[0];
  const last = region.spans.at(-1);
  if (!first || !last) return [];
  const regionStartPx = first.blockStart * input.blockExtentPx;
  const regionEndPx = last.blockEnd * input.blockExtentPx;
  const regionExtentPx = Math.max(0, regionEndPx - regionStartPx);
  const maximumLineCount = Math.min(
    maximumSlotCount,
    Math.floor((regionExtentPx + COORDINATE_EPSILON) / input.lineHeightPx),
  );
  const plans: TextLineSlot[][] = [];
  const intervalAt = createLineIntervalResolver(region, input);
  const centers = resolveRegionCenters(
    region,
    input,
    regionStartPx,
    regionEndPx,
  );
  for (let lineCount = 1; lineCount <= maximumLineCount; lineCount += 1) {
    for (const centerPx of centers) {
      const plan = resolveCenteredRegionPlan(
        intervalAt,
        regionIndex,
        lineCount,
        regionStartPx,
        regionEndPx,
        input,
        centerPx,
      );
      if (plan) plans.push(plan);
    }
  }
  return plans;
}

// Paragraphs with a different row count often reuse the very same physical
// band. Cache only within this region at this exact line height and scale.
function createLineIntervalResolver(
  region: BubbleShapeRegion,
  input: BubbleSlotPlanInput,
) {
  const intervals = new Map<
    number,
    ReturnType<typeof resolveBubbleRegionLineInterval>
  >();
  return (start: number) => {
    if (intervals.has(start)) return intervals.get(start) ?? null;
    const interval = resolveBubbleRegionLineInterval(
      region,
      clampRatio(start / input.blockExtentPx),
      clampRatio((start + input.lineHeightPx) / input.blockExtentPx),
    );
    intervals.set(start, interval);
    return interval;
  };
}

function resolveCenteredRegionPlan(
  intervalAt: ReturnType<typeof createLineIntervalResolver>,
  regionIndex: number,
  lineCount: number,
  regionStartPx: number,
  regionEndPx: number,
  input: BubbleSlotPlanInput,
  centerPx: number,
): TextLineSlot[] | null {
  const contentExtentPx = lineCount * input.lineHeightPx;
  const blockOffsetPx = centerPx - contentExtentPx / 2;
  if (
    blockOffsetPx < regionStartPx - COORDINATE_EPSILON ||
    blockOffsetPx + contentExtentPx > regionEndPx + COORDINATE_EPSILON
  ) {
    return null;
  }

  const slots: TextLineSlot[] = [];
  for (let index = 0; index < lineCount; index += 1) {
    // CSS vertical-rl consumes columns from right to left. Bubble spans remain
    // normalized left-to-right, so reverse only the column order; stored
    // region order still controls flow across fused balloon lobes.
    const bandIndex =
      input.renderDirection === "vertical" ? lineCount - index - 1 : index;
    const lineStartPx = blockOffsetPx + bandIndex * input.lineHeightPx;
    const interval = intervalAt(lineStartPx);
    if (!interval) return null;
    slots.push({
      blockOffsetPx:
        input.renderDirection === "vertical"
          ? lineStartPx / input.fontWidthScale
          : lineStartPx,
      inlineOffsetPx:
        (interval.inlineStart * input.inlineExtentPx) /
        (input.renderDirection === "horizontal" ? input.fontWidthScale : 1),
      availableWidth:
        ((interval.inlineEnd - interval.inlineStart) * input.inlineExtentPx) /
        (input.renderDirection === "horizontal" ? input.fontWidthScale : 1),
      regionIndex,
    });
  }
  return slots;
}

function resolveRegionCenters(
  region: BubbleShapeRegion,
  input: BubbleSlotPlanInput,
  start: number,
  end: number,
): number[] {
  const center = (start + end) / 2;
  if (!input.preferBodyCenter) return [center];
  let mass = 0;
  let moment = 0;
  for (const span of region.spans) {
    const area =
      (span.blockEnd - span.blockStart) * (span.inlineEnd - span.inlineStart);
    mass += area;
    moment += (area * (span.blockStart + span.blockEnd)) / 2;
  }
  const bodyCenter = mass > 0 ? (moment / mass) * input.blockExtentPx : center;
  return [
    ...new Set([
      bodyCenter,
      center,
      bodyCenter - input.lineHeightPx / 2,
      bodyCenter + input.lineHeightPx / 2,
      ...(input.intermediateCenters
        ? [
            bodyCenter - input.lineHeightPx / 4,
            bodyCenter + input.lineHeightPx / 4,
          ]
        : []),
    ]),
  ];
}

/**
 * Plans are ordered by the exact number of slots they expose. For the same
 * count, plans spanning the largest reading-order prefix win. Consequently a
 * two-line/two-region translation tries [1, 1] before [2, 0], while a one-line
 * translation still has the safe first-region fallback.
 */
function combineRegionSlotPlans(
  regionPlans: TextLineSlot[][][],
  maximumSlotCount: number,
): TextLineSlot[][] {
  return combineBubbleRegionPlanPrefixes(
    regionPlans,
    maximumSlotCount,
    MAX_PLANS_PER_SLOT_COUNT,
  );
}

function resolveMaximumSlotCount(value: number | undefined): number {
  if (!Number.isFinite(value)) return MAX_BUBBLE_TEXT_LINES;
  return Math.max(
    1,
    Math.min(MAX_BUBBLE_TEXT_LINES, Math.floor(value as number)),
  );
}

function clampRatio(value: number): number {
  if (Math.abs(value) <= COORDINATE_EPSILON) return 0;
  if (Math.abs(1 - value) <= COORDINATE_EPSILON) return 1;
  return value;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}
