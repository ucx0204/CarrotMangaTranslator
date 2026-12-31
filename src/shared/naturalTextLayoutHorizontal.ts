import {
  prepareNaturalParagraph,
  type NaturalParagraph,
  type PrepareNaturalWrap,
} from "./naturalTextLayoutParagraph";
import {
  resizeNaturalTextMetrics,
  resolveNaturalTextMetrics,
  type NaturalTextMetrics,
  type NaturalWrapMode,
} from "./naturalTextLayoutMetrics";
import { hasKoreanWordPriority } from "./naturalTextLayoutSegmentation";
import { selectNaturalBreakCandidate } from "./naturalTextLayoutCandidateSelection";
import {
  resolveNaturalShapeSlotPlans,
  type NaturalShapeLineSlot,
} from "./naturalTextLayoutShape";
import {
  wrapNaturalTextToShapeSlots,
  type VariableNaturalWrapResult,
} from "./naturalTextLayoutVariableWrapping";
import type { TranslationBlock } from "./textTypes";

export type NaturalHorizontalLayoutEvaluation = {
  baselineFontSizePx?: number;
  candidateFontSizePx?: number;
  shapeAware: boolean;
  accepted?: {
    estimatedWordsPerLine: number;
    lineCount: number;
    mode: NaturalWrapMode;
    translatedText: string;
  };
};

type NaturalHorizontalCandidate = {
  estimatedWordsPerLine: number;
  fontSizePx: number;
  mode: NaturalWrapMode;
  shapeAware: boolean;
  slots: NaturalShapeLineSlot[];
  wrapped: VariableNaturalWrapResult;
};

const HORIZONTAL_SAFETY_RATIO = 0.94;
const HORIZONTAL_HEIGHT_SAFETY_RATIO = 0.96;
const MIN_GRAPHEMES_PER_HARD_LINE = 2;
const MIN_HARD_BREAK_FONT_SIZE_PX = 12;
const MIN_SEMANTIC_FONT_RATIO = 0.8;
const MIN_IDEAL_BREAK_FONT_RATIO = 0.82;
const MAX_AUTOFIT_FONT_SIZE_PX = 256;
const MAX_NATURAL_HARD_LINES = 12;

export function evaluateNaturalHorizontalLayout(
  block: TranslationBlock,
  text: string,
  rect: { w: number; h: number },
  locale?: string,
  fontMetricWidthScale?: number,
  prepare?: PrepareNaturalWrap,
): NaturalHorizontalLayoutEvaluation {
  const baseMetrics = resolveNaturalTextMetrics(block, fontMetricWidthScale);
  const paragraph = prepareNaturalParagraph(text, locale, prepare);
  const baseline = resolveBestHorizontalCandidate(
    block,
    paragraph,
    rect,
    baseMetrics,
    1,
  );
  const candidate = baseline
    ? resolvePreferredHorizontalCandidate(
        block,
        paragraph,
        rect,
        baseMetrics,
        baseline,
      )
    : null;
  const evaluation: NaturalHorizontalLayoutEvaluation = {
    baselineFontSizePx: baseline?.fontSizePx,
    candidateFontSizePx: candidate?.fontSizePx,
    shapeAware: candidate?.shapeAware ?? baseline?.shapeAware ?? false,
  };
  if (
    !candidate ||
    !baseline ||
    !isReadableHardBreakCandidate(candidate, baseline)
  ) {
    return evaluation;
  }
  return {
    ...evaluation,
    accepted: {
      estimatedWordsPerLine: candidate.estimatedWordsPerLine,
      lineCount: candidate.wrapped.text.split("\n").length,
      mode: candidate.mode,
      translatedText: candidate.wrapped.text,
    },
  };
}

function resolvePreferredHorizontalCandidate(
  block: TranslationBlock,
  paragraph: NaturalParagraph,
  rect: { w: number; h: number },
  baseMetrics: NaturalTextMetrics,
  baseline: NaturalHorizontalCandidate,
): NaturalHorizontalCandidate | null {
  const koreanWordPriority = hasKoreanWordPriority(paragraph.text);
  return selectNaturalBreakCandidate({
    autoFitText: block.autoFitText ?? true,
    baselineFontSizePx: baseline.fontSizePx,
    minimumReadableFontSizePx: MIN_HARD_BREAK_FONT_SIZE_PX,
    minimumSemanticFontRatio: MIN_SEMANTIC_FONT_RATIO,
    minimumIdealFontRatio: MIN_IDEAL_BREAK_FONT_RATIO,
    semanticWordPriority: koreanWordPriority,
    resolveAtFont: (fontSizePx, allowSinglePreferredUnit) =>
      resolveHorizontalCandidateAtFont(
        block,
        paragraph,
        rect,
        baseMetrics,
        fontSizePx,
        MIN_GRAPHEMES_PER_HARD_LINE,
        allowSinglePreferredUnit,
      ),
  });
}

function resolveBestHorizontalCandidate(
  block: TranslationBlock,
  paragraph: NaturalParagraph,
  rect: { w: number; h: number },
  baseMetrics: NaturalTextMetrics,
  minimumLineGraphemes: number,
): NaturalHorizontalCandidate | null {
  if (!(block.autoFitText ?? true)) {
    return resolveHorizontalCandidateAtFont(
      block,
      paragraph,
      rect,
      baseMetrics,
      baseMetrics.fontSizePx,
      minimumLineGraphemes,
    );
  }

  let low = 1;
  let high = resolveMaximumFontSize(block, rect);
  let best: NaturalHorizontalCandidate | null = null;
  while (low <= high) {
    const fontSizePx = Math.floor((low + high) / 2);
    const candidate = resolveHorizontalCandidateAtFont(
      block,
      paragraph,
      rect,
      baseMetrics,
      fontSizePx,
      minimumLineGraphemes,
    );
    if (candidate) {
      best = candidate;
      low = fontSizePx + 1;
    } else {
      high = fontSizePx - 1;
    }
  }
  return best;
}

function resolveMaximumFontSize(
  block: TranslationBlock,
  rect: { h: number },
): number {
  return Math.max(
    1,
    Math.min(
      MAX_AUTOFIT_FONT_SIZE_PX,
      Math.floor(
        (Math.max(1, rect.h) * HORIZONTAL_HEIGHT_SAFETY_RATIO) /
          Math.max(1, block.lineHeight || 1.18),
      ),
    ),
  );
}

function resolveHorizontalCandidateAtFont(
  block: TranslationBlock,
  paragraph: NaturalParagraph,
  rect: { w: number; h: number },
  baseMetrics: NaturalTextMetrics,
  fontSizePx: number,
  minimumLineGraphemes: number,
  allowSinglePreferredUnit = false,
): NaturalHorizontalCandidate | null {
  const metrics = resizeNaturalTextMetrics(baseMetrics, fontSizePx);
  const maximumSlotCount = resolveMaximumHardLineCount(
    paragraph,
    minimumLineGraphemes,
    allowSinglePreferredUnit,
  );
  const shapePlans = resolveNaturalShapeSlotPlans(block.bubbleLayout, {
    blockExtentPx: Math.max(1, rect.h) * HORIZONTAL_HEIGHT_SAFETY_RATIO,
    inlineExtentPx: Math.max(1, rect.w),
    fontSizePx,
    fontWidthScale: Math.max(0.01, metrics.fontWidthScale),
    lineHeight: Math.max(1, block.lineHeight || 1.18),
    maximumSlotCount,
  });
  const shapeAware = shapePlans.length > 0;
  const plans = shapeAware
    ? shapePlans.map((plan) => plan.slots)
    : resolveRectangularSlotPlans(
        rect,
        metrics,
        block.lineHeight,
        maximumSlotCount,
      );
  return selectBestCandidateForPlans(
    plans,
    shapeAware,
    paragraph,
    metrics,
    fontSizePx,
    minimumLineGraphemes,
    allowSinglePreferredUnit,
  );
}

function selectBestCandidateForPlans(
  plans: readonly NaturalShapeLineSlot[][],
  shapeAware: boolean,
  paragraph: NaturalParagraph,
  metrics: NaturalTextMetrics,
  fontSizePx: number,
  minimumLineGraphemes: number,
  allowSinglePreferredUnit: boolean,
): NaturalHorizontalCandidate | null {
  let best: NaturalHorizontalCandidate | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  if (!plans.length) return null;
  const { koreanBreakPriority } = paragraph.breakProfile;
  const modeForWidth = paragraph.wrapMode(metrics);
  for (const slots of plans) {
    const modeDecision = modeForWidth(resolveRepresentativeSlotWidth(slots));
    const wrapped = wrapNaturalTextToShapeSlots(
      paragraph,
      slots,
      metrics,
      modeDecision.mode,
      undefined,
      { minimumLineGraphemes, allowSinglePreferredUnit },
    );
    if (!wrapped) continue;
    const coveredRegions = new Set(slots.map((slot) => slot.regionIndex)).size;
    const score =
      (koreanBreakPriority ? wrapped.emergencyBreakCount * 10_000 : 0) +
      (koreanBreakPriority ? wrapped.discouragedBreakCount * 5_000 : 0) +
      wrapped.cost +
      slots.length * 0.5 -
      (shapeAware ? coveredRegions * 18 : 0);
    if (score >= bestScore) continue;
    bestScore = score;
    best = {
      estimatedWordsPerLine: modeDecision.estimatedWordsPerLine,
      fontSizePx,
      mode: modeDecision.mode,
      shapeAware,
      slots,
      wrapped,
    };
  }
  return best;
}

function resolveRectangularSlotPlans(
  rect: { w: number; h: number },
  metrics: NaturalTextMetrics,
  lineHeight: number,
  maximumSlotCount: number,
): NaturalShapeLineSlot[][] {
  const lineHeightPx = metrics.fontSizePx * Math.max(1, lineHeight || 1.18);
  const maximumLineCount = Math.min(
    maximumSlotCount,
    Math.floor(
      (Math.max(1, rect.h) * HORIZONTAL_HEIGHT_SAFETY_RATIO) /
        Math.max(1, lineHeightPx),
    ),
  );
  const availableWidthPx =
    (Math.max(1, rect.w) * HORIZONTAL_SAFETY_RATIO) /
    Math.max(0.01, metrics.fontWidthScale);
  return Array.from({ length: maximumLineCount }, (_, index) =>
    Array.from({ length: index + 1 }, () => ({
      availableWidthPx,
      regionIndex: 0,
    })),
  );
}

function resolveMaximumHardLineCount(
  paragraph: NaturalParagraph,
  minimumLineGraphemes: number,
  allowSinglePreferredUnit: boolean,
): number {
  const visibleCount = paragraph.visibleCount;
  return Math.max(
    1,
    Math.min(
      MAX_NATURAL_HARD_LINES,
      Math.floor(
        visibleCount /
          Math.max(1, allowSinglePreferredUnit ? 1 : minimumLineGraphemes),
      ),
    ),
  );
}

function resolveRepresentativeSlotWidth(
  slots: readonly NaturalShapeLineSlot[],
): number {
  const widths = slots
    .map((slot) => slot.availableWidthPx)
    .sort((left, right) => left - right);
  return widths.at(Math.floor(Math.max(0, widths.length - 1) * 0.75)) ?? 1;
}

function isReadableHardBreakCandidate(
  candidate: NaturalHorizontalCandidate,
  baseline: NaturalHorizontalCandidate,
): boolean {
  const lines = candidate.wrapped.text.split("\n");
  return (
    lines.length >= 2 &&
    lines.length <= MAX_NATURAL_HARD_LINES &&
    candidate.fontSizePx >= MIN_HARD_BREAK_FONT_SIZE_PX &&
    candidate.fontSizePx >= baseline.fontSizePx * MIN_SEMANTIC_FONT_RATIO &&
    candidate.slots.every((slot, index) => {
      const width = candidate.wrapped.lineWidthsPx[index];
      return Number.isFinite(width) && width <= slot.availableWidthPx + 1e-6;
    })
  );
}
