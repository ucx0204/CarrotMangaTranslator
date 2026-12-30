import type {
  RenderedTextStyleRun,
  BlockTextLine,
  WrappedTextMeasurement,
} from "./textLineTypes";
/* eslint-disable max-lines -- one wrapping module owns the shared styled-grapheme measurement and line-break contract */
import { applyInlineLineMetrics } from "./inlineLineMetrics";
import { resolveFontWeight } from "../../../shared/blockFontWeight";
import type { TextStyleRun } from "../../../shared/richTextMarkup";
import {
  allowsLongTokenFallback,
  keepsWordsTogether,
  resolveTextWordBreak,
  type TextWordBreak,
} from "../../../shared/textWrapping";
import {
  resolveNaturalWordBreakOffsets,
  segmentGraphemes,
  shouldBreakNaturally,
} from "./overlayTextSegmentation";
import type {
  TextRunRenderStyle,
  TextRunStyleResolver,
} from "./textStyleRunResolution";

export type StyledGrapheme = TextStyleRun & {
  width: number;
  spacingPx?: number;
  renderedFontSizePx?: number;
  renderedFontFamily?: string;
  renderedOpacity?: number;
};

export type TextMeasurementContext = Pick<
  CanvasRenderingContext2D,
  "font" | "measureText"
>;

/**
 * Measure and deterministically wrap rich text. The returned lines are also
 * rendered verbatim, which keeps editor layout independent from browser zoom.
 */
export function measureStyledWrappedText(
  context: TextMeasurementContext,
  runs: TextStyleRun[],
  maxWidth: number,
  lineHeightPx: number,
  fontSize: number,
  fontFamily: string,
  letterSpacingPx: number,
  wordBreak: TextWordBreak,
  resolveRunStyle?: TextRunStyleResolver,
  trimLineEnds = false,
): WrappedTextMeasurement {
  const graphemes = measureStyledGraphemes(
    context,
    runs,
    fontSize,
    fontFamily,
    resolveRunStyle,
  );
  const effectiveLineHeightPx = resolveEffectiveLineHeightPx(
    graphemes,
    lineHeightPx,
    fontSize,
  );
  return measureWrappedGraphemes(
    graphemes,
    maxWidth,
    effectiveLineHeightPx,
    letterSpacingPx,
    resolveTextWordBreak(wordBreak),
    trimLineEnds,
    fontSize,
  );
}

export function measureUniformStyledWrappedText(
  runs: TextStyleRun[],
  maxWidth: number,
  lineHeightPx: number,
  graphemeAdvancePx: number,
  wordBreak: TextWordBreak,
  resolveGraphemeAdvancePx?: (
    grapheme: string,
    style: TextRunRenderStyle,
  ) => number,
  resolveRunStyle?: TextRunStyleResolver,
  segmentText?: (text: string, run: TextStyleRun) => string[],
): WrappedTextMeasurement {
  const graphemes = measureUniformStyledGraphemes(
    runs,
    graphemeAdvancePx,
    resolveGraphemeAdvancePx,
    resolveRunStyle,
    segmentText,
  );
  return measureWrappedGraphemes(
    graphemes,
    maxWidth,
    lineHeightPx,
    0,
    resolveTextWordBreak(wordBreak),
    false,
    graphemeAdvancePx,
  );
}

// eslint-disable-next-line complexity -- run-boundary traversal and styled grapheme measurement must stay in one ordered pass
export function measureStyledGraphemes(
  context: TextMeasurementContext,
  runs: TextStyleRun[],
  fontSize: number,
  fontFamily: string,
  resolveRunStyle?: TextRunStyleResolver,
): StyledGrapheme[] {
  const normalizedRuns = runs.map((run) => ({
    ...run,
    text: normalizeNewlines(run.text),
  }));
  const combinedText = normalizedRuns.map((run) => run.text).join("");
  const graphemes: StyledGrapheme[] = [];
  let runIndex = 0;
  let runEnd = normalizedRuns[0]?.text.length ?? 0;
  let textOffset = 0;
  // Resolve at the first grapheme in each run, after cross-run segmentation.
  let measuredRun: TextStyleRun | undefined;
  let style: ReturnType<TextRunStyleResolver> | undefined;
  for (const segment of segmentGraphemes(combinedText)) {
    while (runIndex < normalizedRuns.length - 1 && textOffset >= runEnd) {
      runIndex += 1;
      runEnd += normalizedRuns[runIndex]?.text.length ?? 0;
    }
    const run = normalizedRuns[runIndex] ?? {
      text: "",
      bold: false,
      italic: false,
    };
    if (measuredRun !== run || !style) {
      measuredRun = run;
      style = resolveRunStyle?.(run) ?? {
        fontSizePx: fontSize,
        fontFamily,
        opacity: 1,
      };
      context.font = buildFontForStyle(
        style.fontSizePx,
        style.fontFamily,
        run.bold,
        run.italic,
        run.fontWeight,
      );
    }
    graphemes.push({
      ...run,
      text: segment,
      ...(run.letterSpacing === undefined
        ? {}
        : { spacingPx: run.letterSpacing * style.fontSizePx }),
      width:
        segment === "\n"
          ? 0
          : context.measureText(segment).width * (run.widthScale ?? 1),
      ...(resolveRunStyle
        ? {
            renderedFontSizePx: style.fontSizePx,
            renderedFontFamily: style.fontFamily,
            renderedOpacity: style.opacity,
          }
        : {}),
    });
    textOffset += segment.length;
  }
  return graphemes;
}

export function measureUniformStyledGraphemes(
  runs: TextStyleRun[],
  graphemeAdvancePx: number,
  resolveGraphemeAdvancePx?: (
    grapheme: string,
    style: TextRunRenderStyle,
  ) => number,
  resolveRunStyle?: TextRunStyleResolver,
  segmentText: (text: string, run: TextStyleRun) => string[] = segmentGraphemes,
): StyledGrapheme[] {
  return runs.flatMap((run) => {
    const style = resolveRunStyle?.(run) ?? {
      fontSizePx: graphemeAdvancePx,
      fontFamily: "sans-serif",
      opacity: 1,
    };
    return segmentText(normalizeNewlines(run.text), run).map((text) => ({
      ...run,
      text,
      width:
        text === "\n"
          ? 0
          : (resolveGraphemeAdvancePx?.(text, style) ?? graphemeAdvancePx),
      ...(resolveRunStyle
        ? {
            renderedFontSizePx: style.fontSizePx,
            renderedFontFamily: style.fontFamily,
            renderedOpacity: style.opacity,
          }
        : {}),
    }));
  });
}

function measureWrappedGraphemes(
  graphemes: StyledGrapheme[],
  maxWidth: number,
  lineHeightPx: number,
  letterSpacingPx: number,
  wordBreak: TextWordBreak,
  trimLineEnds = false,
  fontSizePx = lineHeightPx,
): WrappedTextMeasurement {
  const lines: BlockTextLine[] = [];
  let paragraph: StyledGrapheme[] = [];

  const flushParagraph = (): void => {
    lines.push(
      ...wrapParagraph(
        paragraph,
        maxWidth,
        letterSpacingPx,
        wordBreak,
        trimLineEnds,
      ),
    );
    paragraph = [];
  };

  for (const grapheme of graphemes) {
    if (grapheme.text === "\n") {
      const empty = paragraph.length === 0;
      flushParagraph();
      if (empty && grapheme.lineHeight !== undefined) {
        lines[lines.length - 1].leadingRuns = [
          createRenderedTextStyleRun(grapheme),
        ];
      }
    } else {
      paragraph.push(grapheme);
    }
  }
  flushParagraph();

  const maxLineWidth = lines.reduce(
    (largest, line) => Math.max(largest, line.width),
    0,
  );
  return {
    lines,
    lineCount: lines.length,
    totalHeight: applyInlineLineMetrics(lines, lineHeightPx, fontSizePx),
    maxLineWidth,
  };
}

function wrapParagraph(
  graphemes: StyledGrapheme[],
  maxWidth: number,
  letterSpacingPx: number,
  wordBreak: TextWordBreak,
  trimLineEnds: boolean,
): BlockTextLine[] {
  if (graphemes.length === 0) {
    return [{ runs: [], width: 0 }];
  }
  if (wordBreak === "break-all") {
    return wrapEagerly(graphemes, maxWidth, letterSpacingPx, trimLineEnds);
  }

  const units = buildNaturalUnits(graphemes, !keepsWordsTogether(wordBreak));
  return wrapNaturalUnits(
    units,
    maxWidth,
    letterSpacingPx,
    allowsLongTokenFallback(wordBreak),
    trimLineEnds,
  );
}

function wrapNaturalUnits(
  units: StyledGrapheme[][],
  maxWidth: number,
  letterSpacingPx: number,
  emergencyBreak: boolean,
  trimLineEnds: boolean,
): BlockTextLine[] {
  const lines: BlockTextLine[] = [];
  let line: StyledGrapheme[] = [];
  let lineWidth = 0;

  const pushLine = (): void => {
    lines.push(
      toBlockTextLine(
        line,
        measureGraphemeSequence(line, letterSpacingPx, trimLineEnds),
        trimLineEnds,
      ),
    );
    line = [];
    lineWidth = 0;
  };

  for (const unit of units) {
    const unitWidth = measureGraphemeSequence(unit, letterSpacingPx);
    const visibleUnitWidth = measureGraphemeSequence(
      unit,
      letterSpacingPx,
      trimLineEnds,
    );
    const combinedWidth =
      lineWidth +
      (line.length > 0
        ? resolveGraphemeSpacing(line.at(-1), letterSpacingPx)
        : 0) +
      visibleUnitWidth;
    if (line.length > 0 && combinedWidth > maxWidth) {
      pushLine();
    }

    if (emergencyBreak && visibleUnitWidth > maxWidth) {
      const emergencyLines = wrapEagerly(
        unit,
        maxWidth,
        letterSpacingPx,
        trimLineEnds,
      );
      lines.push(...emergencyLines.slice(0, -1));
      const finalLine = emergencyLines.at(-1);
      line = finalLine
        ? lineFromRuns(finalLine.runs, unit, finalLine.sourceTextLength)
        : [];
      lineWidth = measureGraphemeSequence(line, letterSpacingPx);
      continue;
    }

    if (line.length > 0) {
      lineWidth += resolveGraphemeSpacing(line.at(-1), letterSpacingPx);
    }
    line.push(...unit);
    lineWidth += unitWidth;
  }
  pushLine();
  return lines;
}

function wrapEagerly(
  graphemes: StyledGrapheme[],
  maxWidth: number,
  letterSpacingPx: number,
  trimLineEnds = false,
): BlockTextLine[] {
  const lines: BlockTextLine[] = [];
  let line: StyledGrapheme[] = [];
  let lineWidth = 0;

  const pushLine = (): void => {
    lines.push(
      toBlockTextLine(
        line,
        measureGraphemeSequence(line, letterSpacingPx, trimLineEnds),
        trimLineEnds,
      ),
    );
    line = [];
    lineWidth = 0;
  };

  for (const grapheme of graphemes) {
    const advance =
      grapheme.width +
      (line.length > 0
        ? resolveGraphemeSpacing(line.at(-1), letterSpacingPx)
        : 0);
    if (
      line.length > 0 &&
      lineWidth + advance > maxWidth &&
      !(trimLineEnds && /^\s+$/u.test(grapheme.text))
    ) {
      pushLine();
    }
    if (line.length > 0) {
      lineWidth += resolveGraphemeSpacing(line.at(-1), letterSpacingPx);
    }
    line.push(grapheme);
    lineWidth += grapheme.width;
  }
  pushLine();
  return lines;
}

export function buildNaturalUnits(
  graphemes: StyledGrapheme[],
  allowCjkBreaks: boolean,
): StyledGrapheme[][] {
  const units: StyledGrapheme[][] = [];
  const wordBreakOffsets = resolveNaturalWordBreakOffsets(graphemes);
  let unit: StyledGrapheme[] = [];
  let textOffset = 0;
  for (const grapheme of graphemes) {
    const previous = unit.at(-1);
    if (
      previous &&
      shouldBreakNaturally(
        previous.text,
        grapheme.text,
        allowCjkBreaks,
        wordBreakOffsets.has(textOffset),
      )
    ) {
      units.push(unit);
      unit = [];
    }
    unit.push(grapheme);
    textOffset += grapheme.text.length;
  }
  if (unit.length > 0) {
    units.push(unit);
  }
  return units;
}

export function measureGraphemeSequence(
  graphemes: StyledGrapheme[],
  letterSpacingPx: number,
  trimEndWhitespace = false,
): number {
  const measured = trimEndWhitespace
    ? graphemes.slice(0, visibleEnd(graphemes))
    : graphemes;
  return measured.reduce(
    (width, grapheme, index) =>
      width +
      grapheme.width +
      (index > 0
        ? resolveGraphemeSpacing(measured[index - 1], letterSpacingPx)
        : 0),
    0,
  );
}

export function toBlockTextLine(
  graphemes: StyledGrapheme[],
  width: number,
  trimEndWhitespace = false,
): BlockTextLine {
  const runs: RenderedTextStyleRun[] = [];
  const end = trimEndWhitespace ? visibleEnd(graphemes) : graphemes.length;
  for (const grapheme of graphemes.slice(0, end)) {
    const lastRun = runs.at(-1);
    if (
      lastRun &&
      haveSameRunStyle(lastRun, grapheme) &&
      lastRun.renderedFontSizePx === grapheme.renderedFontSizePx &&
      lastRun.renderedFontFamily === grapheme.renderedFontFamily &&
      lastRun.renderedOpacity === grapheme.renderedOpacity
    ) {
      lastRun.text += grapheme.text;
    } else {
      runs.push(createRenderedTextStyleRun(grapheme));
    }
  }
  return {
    runs,
    width,
    ...(end === 0 &&
    graphemes.some((grapheme) => grapheme.lineHeight !== undefined)
      ? { leadingRuns: graphemes.map(createRenderedTextStyleRun) }
      : {}),
    ...(end < graphemes.length
      ? {
          sourceTextLength: graphemes.reduce(
            (sum, g) => sum + g.text.length,
            0,
          ),
        }
      : {}),
  };
}

function visibleEnd(graphemes: readonly StyledGrapheme[]): number {
  let end = graphemes.length;
  while (end > 0 && /^\s+$/u.test(graphemes[end - 1].text)) end--;
  return end;
}

function createRenderedTextStyleRun(
  grapheme: StyledGrapheme,
): RenderedTextStyleRun {
  const { width: _width, spacingPx: _spacingPx, ...run } = grapheme;
  return {
    ...run,
  };
}

const RUN_STYLE_KEYS = [
  "bold",
  "fontWeight",
  "italic",
  "underline",
  "strikethrough",
  "emphasisMark",
  "sizePx",
  "fontFamily",
  "opacity",
  "widthScale",
  "lineHeight",
  "letterSpacing",
  "color",
  "backgroundColor",
  "backgroundOpacity",
  "outlineColor",
  "outlineWidthPx",
  "outerOutlineColor",
  "outerOutlineWidthPx",
  "glowColor",
  "glowBlurPx",
  "glowOpacity",
  "shadowEnabled",
  "shadowColor",
  "shadowOffsetXpx",
  "shadowOffsetYpx",
  "shadowBlurPx",
  "shadowOpacity",
] as const satisfies readonly (keyof TextStyleRun)[];

function haveSameRunStyle(left: TextStyleRun, right: TextStyleRun): boolean {
  return RUN_STYLE_KEYS.every((key) => left[key] === right[key]);
}

function lineFromRuns(
  runs: RenderedTextStyleRun[],
  candidates: StyledGrapheme[],
  sourceTextLength?: number,
): StyledGrapheme[] {
  const textLength =
    sourceTextLength ?? runs.reduce((total, run) => total + run.text.length, 0);
  let recoveredLength = 0;
  let start = candidates.length;
  while (start > 0 && recoveredLength < textLength) {
    start -= 1;
    recoveredLength += candidates[start]?.text.length ?? 0;
  }
  return candidates.slice(start);
}

function resolveEffectiveLineHeightPx(
  graphemes: readonly StyledGrapheme[],
  baseLineHeightPx: number,
  baseFontSizePx: number,
): number {
  const maximumFontSizePx = graphemes.reduce(
    (largest, grapheme) =>
      Math.max(largest, grapheme.renderedFontSizePx ?? baseFontSizePx),
    baseFontSizePx,
  );
  return (
    baseLineHeightPx *
    (maximumFontSizePx / Math.max(Number.EPSILON, baseFontSizePx))
  );
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function buildFontForStyle(
  fontSize: number,
  fontFamily: string,
  bold: boolean,
  italic: boolean,
  fontWeight?: number,
): string {
  const style = italic ? "italic " : "";
  const weight = resolveFontWeight({ bold, fontWeight });
  return `${style}${weight} ${fontSize}px ${fontFamily}`;
}

export function resolveGraphemeSpacing(
  grapheme: StyledGrapheme | undefined,
  fallback: number,
): number {
  return grapheme?.spacingPx ?? fallback;
}
