import { resolveInlineBubbleSlots } from "./inlineBubbleLineSlots";
import { applyInlineLineMetrics } from "./inlineLineMetrics";
import { isAutomaticFontSize } from "./sourceFontSizeMatching";
import { parseRichText } from "../../../shared/richTextMarkup";
import { isGeneratedBubbleLayout } from "../../../shared/bubbleLayout";
import { measureStyledGraphemes } from "./overlayTextWrapping";
import {
  compareBalancedParagraphs,
  measureBalancedBubbleParagraph,
} from "./balancedBubbleTextWrapping";
import { resolveBlockTextWordBreak } from "../../../shared/textWrapping";
import type { TranslationBlock } from "../../../shared/textTypes";
import {
  fitLineInk,
  getTextMeasureContext,
  resolveLetterSpacingPx,
} from "./blockTextMeasurement";
import { resolveBubbleTextSlotPlans } from "./bubbleTextLayout";
import {
  measureStyledWrappedTextInSlots,
  measureUniformStyledWrappedTextInSlots,
} from "./bubbleTextWrapping";
import { resolveBlockFontFamily, type BlockFontCatalog } from "./fonts";
import {
  normalizeRenderDirection,
  resolveFontWidthScale,
} from "./blockFormatGeometry";
import {
  resolveDefaultVerticalGraphemeAdvancePx,
  resolveStyledVerticalGraphemeAdvancePx,
  segmentVerticalTextGraphemes,
} from "./verticalTextSpacing";
import {
  createTextRunStyleResolver,
  resolveMaximumTextRunFontSizePx,
  type TextRunStyleResolver,
} from "./textStyleRunResolution";

export function resolveBubbleWrappedText(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
): ReturnType<typeof measureStyledWrappedTextInSlots> | null {
  if (block.curveLayout) return null;
  const context = createBubbleParagraphContext(
    block,
    text,
    fontSize,
    innerWidth,
    innerHeight,
    fontCatalog,
  );
  if (!context.plans.length) return null;
  // A failed balanced paragraph reaches size fitting, never greedy fallback.
  if (context.balanceParagraph) return measureBalancedPlans(context, fontSize);
  let rejected = null;
  for (const slots of context.plans) {
    const measured = measureInlineBubblePlan(
      context,
      slots,
      block,
      fontSize,
      innerWidth,
      innerHeight,
    );
    if (!measured) continue;
    if (
      measured.fits &&
      measured.consumedAll &&
      measured.lineCount === slots.length
    ) {
      const lines = context.position(measured.lines);
      if (lines) return { ...measured, lines };
      rejected ??= { ...measured, fits: false };
    }
  }
  return rejected;
}

function createBubbleParagraphContext(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
) {
  const renderDirection = normalizeRenderDirection(
    block.renderDirection,
    "horizontal",
  );
  const { runs, plainText } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  const lineHeightPx =
    resolveMaximumTextRunFontSizePx(runs, block, fontSize) * block.lineHeight;
  const fontWidthScale = resolveFontWidthScale(block.fontWidthScale);
  const balanceParagraph =
    !runs.some((run) => run.lineHeight !== undefined) &&
    shouldBalanceParagraph(block, renderDirection, plainText);
  const plans = resolveBubbleTextSlotPlans(block.bubbleLayout, {
    blockExtentPx: renderDirection === "vertical" ? innerWidth : innerHeight,
    inlineExtentPx: renderDirection === "vertical" ? innerHeight : innerWidth,
    fontWidthScale,
    lineHeightPx:
      renderDirection === "vertical"
        ? lineHeightPx * fontWidthScale
        : lineHeightPx,
    maximumSlotCount: resolveMaximumTextSlotCount(plainText),
    preferBodyCenter: balanceParagraph,
    renderDirection,
  });
  return {
    runs,
    plans,
    position: (lines: Parameters<typeof fitLineInk>[0]) =>
      fitLineInk(lines, block, fontSize, innerWidth),
    renderDirection,
    balanceParagraph,
    lineHeightPx,
    letterSpacingPx: resolveLetterSpacingPx(block, fontSize),
    resolveRunStyle: createTextRunStyleResolver(block, fontSize, fontCatalog),
    wordBreak: resolveBlockTextWordBreak(block.wordBreak, renderDirection),
    fontFamily: resolveBlockFontFamily(block.fontFamily, fontCatalog),
  };
}

type BubbleParagraphContext = ReturnType<typeof createBubbleParagraphContext>;

function shouldBalanceParagraph(
  block: TranslationBlock,
  renderDirection: string,
  plainText: string,
): boolean {
  return (
    isAutomaticFontSize(block) &&
    isGeneratedBubbleLayout(block.bubbleLayout) &&
    renderDirection === "horizontal" &&
    !/[\r\n]/u.test(plainText) &&
    Array.from(plainText).length <= 256
  );
}

function cannotImproveBreaks(
  best: NonNullable<ReturnType<typeof measureBalancedBubbleParagraph>>,
  count: number,
) {
  return (
    best.wordSplitCount === 0 &&
    best.fragmentLineCount === 0 &&
    count > best.lineCount
  );
}

function measureBalancedPlans(
  context: BubbleParagraphContext,
  fontSize: number,
) {
  const {
    runs,
    fontFamily,
    resolveRunStyle,
    plans,
    lineHeightPx,
    letterSpacingPx,
    wordBreak,
  } = context;
  const graphemes = measureStyledGraphemes(
    getTextMeasureContext(),
    runs,
    fontSize,
    fontFamily,
    resolveRunStyle,
  );
  let best: ReturnType<typeof measureBalancedBubbleParagraph> = null;
  let rejected = null;
  for (const slots of plans) {
    if (best && cannotImproveBreaks(best, slots.length)) break;
    const args = [
      graphemes,
      slots,
      lineHeightPx,
      letterSpacingPx,
      wordBreak,
    ] as const;
    let measured = measureBalancedBubbleParagraph(...args);
    if (!measured) continue;
    let lines = context.position(measured.lines);
    if (!lines) {
      rejected ??= { ...measured, fits: false };
      // Only retry the costlier, ink-constrained search when the best
      // advance-only break failed in these same slots.
      measured = measureBalancedBubbleParagraph(
        ...args,
        (line) => !!context.position([line]),
      );
      if (!measured) continue;
      lines = context.position(measured.lines);
    }
    if (lines && (!best || compareBalancedParagraphs(measured, best) < 0))
      best = { ...measured, lines };
  }
  return best ?? rejected;
}

function measureBubbleTextPlan(
  context: BubbleParagraphContext,
  slots: BubbleParagraphContext["plans"][number],
  block: TranslationBlock,
  fontSize: number,
) {
  const {
    runs,
    renderDirection,
    lineHeightPx,
    letterSpacingPx,
    wordBreak,
    resolveRunStyle,
    fontFamily,
  } = context;
  return renderDirection === "vertical"
    ? measureVerticalStyledTextInSlots(
        runs,
        slots,
        lineHeightPx,
        fontSize,
        letterSpacingPx,
        wordBreak,
        block,
        resolveRunStyle,
      )
    : measureStyledWrappedTextInSlots(
        getTextMeasureContext(),
        runs,
        slots,
        lineHeightPx,
        fontSize,
        fontFamily,
        letterSpacingPx,
        wordBreak,
        resolveRunStyle,
      );
}

function resolveMaximumTextSlotCount(plainText: string): number {
  return Math.max(1, Array.from(plainText.replace(/\r\n?/g, "\n")).length);
}

function measureVerticalStyledTextInSlots(
  runs: Parameters<typeof measureUniformStyledWrappedTextInSlots>[0],
  slots: Parameters<typeof measureUniformStyledWrappedTextInSlots>[1],
  lineHeightPx: number,
  fontSize: number,
  letterSpacingPx: number,
  wordBreak: Parameters<typeof measureUniformStyledWrappedTextInSlots>[4],
  block: TranslationBlock,
  resolveRunStyle: TextRunStyleResolver,
): ReturnType<typeof measureUniformStyledWrappedTextInSlots> {
  const defaultAdvancePx = resolveDefaultVerticalGraphemeAdvancePx(
    fontSize,
    lineHeightPx,
    letterSpacingPx,
  );
  return measureUniformStyledWrappedTextInSlots(
    runs,
    slots,
    lineHeightPx,
    defaultAdvancePx,
    wordBreak,
    (grapheme, style) =>
      resolveStyledVerticalGraphemeAdvancePx(
        grapheme,
        style,
        block.lineHeight,
        block.letterSpacing ?? 0,
      ),
    resolveRunStyle,
    (text) => segmentVerticalTextGraphemes(text),
  );
}

function measureInlineBubblePlan(
  context: BubbleParagraphContext,
  original: BubbleParagraphContext["plans"][number],
  block: TranslationBlock,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
) {
  let slots = original;
  const hasLeading = context.runs.some((run) => run.lineHeight !== undefined);
  for (let pass = 0; pass < (hasLeading ? 8 : 1); pass++) {
    const measured = measureBubbleTextPlan(context, slots, block, fontSize);
    if (!hasLeading) return measured;
    if (!measured.consumedAll || measured.lines.length !== slots.length)
      return null;
    const vertical = context.renderDirection === "vertical";
    const next = resolveInlineBubbleSlots(
      measured.lines,
      original,
      block.bubbleLayout,
      context.lineHeightPx,
      fontSize,
      vertical ? innerWidth : innerHeight,
      vertical ? innerHeight : innerWidth,
      resolveFontWidthScale(block.fontWidthScale),
      context.renderDirection,
    );
    if (!next) return null;
    if (JSON.stringify(next) === JSON.stringify(slots)) {
      measured.totalHeight = applyInlineLineMetrics(
        measured.lines,
        context.lineHeightPx,
        fontSize,
      );
      return measured;
    }
    slots = next;
  }
  return null;
}
