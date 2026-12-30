import {
  normalizeRenderDirection,
  resolveFontWidthScale,
} from "../../../shared/geometry";
import { parseRichText } from "../../../shared/richTextMarkup";
import {
  resolveBlockTextWordBreak,
  type TextWordBreak,
} from "../../../shared/textWrapping";
import type { TranslationBlock } from "../../../shared/textTypes";
import { resolveBlockFontFamily, type BlockFontCatalog } from "./fonts";
import type { BlockTextLine, WrappedTextMeasurement } from "./textLineTypes";
import { measureBalancedBubbleParagraph } from "./balancedBubbleTextWrapping";
import {
  measureStyledGraphemes,
  measureStyledWrappedText,
  measureUniformStyledWrappedText,
} from "./overlayTextWrapping";
import {
  resolveDefaultVerticalGraphemeAdvancePx,
  resolveStyledVerticalGraphemeAdvancePx,
  segmentVerticalTextGraphemes,
} from "./verticalTextSpacing";
import {
  createTextRunStyleResolver,
  resolveMaximumTextRunFontSizePx,
} from "./textStyleRunResolution";

const MAX_VERTICAL_COLUMNS = 2;

let measureCanvas: HTMLCanvasElement | null = null;

export function resolveHorizontalTextContentWidth(
  block: TranslationBlock,
  innerWidth: number,
): number {
  return normalizeRenderDirection(block.renderDirection, "horizontal") ===
    "vertical"
    ? innerWidth
    : innerWidth / resolveFontWidthScale(block.fontWidthScale);
}

export function measureFixedHorizontalText(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  contentWidth: number,
  fontCatalog: BlockFontCatalog,
): WrappedTextMeasurement {
  const { runs } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  const resolveRunStyle = createTextRunStyleResolver(
    block,
    fontSize,
    fontCatalog,
  );
  return measureStyledWrappedText(
    getTextMeasureContext(),
    runs,
    contentWidth,
    fontSize * block.lineHeight,
    fontSize,
    resolveBlockFontFamily(block.fontFamily, fontCatalog),
    resolveLetterSpacingPx(block, fontSize),
    resolveBlockTextWordBreak(block.wordBreak, "horizontal"),
    resolveRunStyle,
    block.fontSizeIntent === "source-match" && !/[\r\n]/u.test(text),
  );
}

/** Keep the same number of lines and the exact contour intervals, if present. */
export function measureBalancedHorizontalText(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  contentWidth: number,
  fontCatalog: BlockFontCatalog,
  lines: BlockTextLine[],
): BlockTextLine[] | null {
  const { runs } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  const glyphs = measureStyledGraphemes(
    getTextMeasureContext(),
    runs,
    fontSize,
    resolveBlockFontFamily(block.fontFamily, fontCatalog),
    createTextRunStyleResolver(block, fontSize, fontCatalog),
  );
  const slots = lines.map(
    (line) =>
      line.slot ?? {
        availableWidth: contentWidth,
        blockOffsetPx: 0,
        inlineOffsetPx: 0,
        regionIndex: 0,
      },
  );
  const alternative = measureBalancedBubbleParagraph(
    glyphs,
    slots,
    fontSize * block.lineHeight,
    resolveLetterSpacingPx(block, fontSize),
    resolveBlockTextWordBreak(block.wordBreak, "horizontal"),
    true,
  );
  if (!alternative) return null;
  // Rectangular lines use normal flow. Synthetic widths must never become
  // absolute positions or appear in exported contour evidence.
  if (!lines[0].slot) for (const line of alternative.lines) delete line.slot;
  return alternative.lines;
}

export function doesBlockTextFit(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
): boolean {
  const scaleX = resolveFontWidthScale(block.fontWidthScale);
  if (
    normalizeRenderDirection(block.renderDirection, "horizontal") === "vertical"
  ) {
    const { runs } = parseRichText(
      text,
      Boolean(block.bold),
      Boolean(block.italic),
      block.fontWeight,
    );
    return measureVerticalText(
      runs,
      block,
      fontCatalog,
      fontSize,
      innerWidth,
      innerHeight,
      fontSize * block.lineHeight,
      resolveLetterSpacingPx(block, fontSize),
      scaleX,
      resolveBlockTextWordBreak(block.wordBreak, "vertical"),
    ).fits;
  }

  const effectiveWidth = innerWidth / scaleX;
  const measured = measureFixedHorizontalText(
    block,
    text,
    fontSize,
    effectiveWidth,
    fontCatalog,
  );
  return (
    measured.totalHeight <= innerHeight &&
    measured.maxLineWidth <= effectiveWidth
  );
}

export function resolveFixedVerticalTextLines(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
): BlockTextLine[] | null {
  if (
    normalizeRenderDirection(block.renderDirection, "horizontal") !==
      "vertical" ||
    !text.trim()
  )
    return null;
  const { runs } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  return measureVerticalText(
    runs,
    block,
    fontCatalog,
    fontSize,
    innerWidth,
    innerHeight,
    fontSize * block.lineHeight,
    resolveLetterSpacingPx(block, fontSize),
    resolveFontWidthScale(block.fontWidthScale),
    resolveBlockTextWordBreak(block.wordBreak, "vertical"),
  ).lines;
}

export function resolveLetterSpacingPx(
  block: TranslationBlock,
  fontSize: number,
): number {
  const em = block.letterSpacing;
  return em && Number.isFinite(em) ? em * fontSize : 0;
}

// Some fonts leave a full half-em on the outside of a CJK closing mark.
// Keep the literal characters and the chosen line break. Tighten only the
// excess bearing before a Korean suffix on the same row.
export function trimBracketSpace(
  line: BlockTextLine,
  size: number,
  context: CanvasRenderingContext2D,
) {
  if (line.runs.length !== 1 || line.runs[0].letterSpacing !== undefined)
    return line;
  const [run] = line.runs;
  const text = run.text;
  const runs: BlockTextLine["runs"] = [];
  let start = 0,
    width = line.width;
  for (const match of text.matchAll(
    /(?<=[가-힣0-9])[〉》」』】](?=[가-힣])/gu,
  )) {
    const index = match.index;
    const mark = context.measureText(match[0]);
    const suffix = context.measureText(text[index + 1]);
    const space =
      mark.width -
      mark.actualBoundingBoxRight -
      Math.max(0, suffix.actualBoundingBoxLeft);
    const trim = Math.min(size * 0.4, space - size * 0.1);
    if (!(
      trim >= size * 0.15 &&
      mark.actualBoundingBoxRight > 0 &&
      trim < mark.width
    ))
      continue;
    runs.push(
      { ...run, text: text.slice(start, index) },
      { ...run, text: match[0], letterSpacing: -trim / size },
    );
    start = index + 1;
    width -= trim;
  }
  if (!start) return line;
  runs.push({ ...run, text: text.slice(start) });
  return { ...line, runs, width };
}

export function getTextMeasureContext(): CanvasRenderingContext2D {
  if (typeof document === "undefined") {
    throw new Error("Document is not available for canvas text measurement");
  }
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) throw new Error("Canvas context is not available");
  return context;
}

function measureVerticalText(
  runs: ReturnType<typeof parseRichText>["runs"],
  block: TranslationBlock,
  fontCatalog: BlockFontCatalog,
  fontSize: number,
  maxWidth: number,
  maxHeight: number,
  lineHeightPx: number,
  letterSpacingPx: number,
  fontWidthScale: number,
  wordBreak: TextWordBreak,
): { columnCount: number; fits: boolean; lines: BlockTextLine[] } {
  const plainText = runs.map((run) => run.text).join("");
  if (!plainText.trim()) return { columnCount: 0, fits: true, lines: [] };
  const resolveRunStyle = createTextRunStyleResolver(
    block,
    fontSize,
    fontCatalog,
  );
  const maximumFontSizePx = resolveMaximumTextRunFontSizePx(
    runs,
    block,
    fontSize,
  );
  const defaultAdvancePx = resolveDefaultVerticalGraphemeAdvancePx(
    fontSize,
    lineHeightPx,
    letterSpacingPx,
  );
  const measured = measureUniformStyledWrappedText(
    runs,
    maxHeight,
    maximumFontSizePx * block.lineHeight,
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
  const columnCount = Math.max(1, measured.lineCount);
  const occupiedWidth = measured.lines.some(
    (line) => line.lineBoxHeightPx !== undefined,
  )
    ? measured.totalHeight * fontWidthScale
    : columnCount * (maximumFontSizePx * block.lineHeight * fontWidthScale);
  return {
    lines: measured.lines,
    columnCount,
    fits:
      columnCount <= MAX_VERTICAL_COLUMNS &&
      occupiedWidth <= maxWidth &&
      measured.maxLineWidth <= maxHeight,
  };
}
