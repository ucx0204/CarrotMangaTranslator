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
import type { BlockTextLine } from "./textLineTypes";
import {
  buildFontForStyle,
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

export function resolveFixedHorizontalTextLines(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  contentWidth: number,
  fontCatalog: BlockFontCatalog,
): BlockTextLine[] | null {
  if (
    !text.trim() ||
    normalizeRenderDirection(block.renderDirection, "horizontal") === "vertical"
  ) {
    return null;
  }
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
  ).lines;
}

export function doesBlockTextFit(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
): boolean {
  const letterSpacingPx = resolveLetterSpacingPx(block, fontSize);
  const scaleX = resolveFontWidthScale(block.fontWidthScale);
  const { runs } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  if (
    normalizeRenderDirection(block.renderDirection, "horizontal") === "vertical"
  ) {
    const measured = measureVerticalText(
      runs,
      block,
      fontCatalog,
      fontSize,
      innerWidth,
      innerHeight,
      fontSize * block.lineHeight,
      letterSpacingPx,
      scaleX,
      resolveBlockTextWordBreak(block.wordBreak, "vertical"),
    );
    return (
      measured.fits && fitLineInk(measured.lines, block, fontSize, innerWidth)
    );
  }

  const effectiveWidth = innerWidth / scaleX;
  const measured = measureStyledWrappedText(
    getTextMeasureContext(),
    runs,
    effectiveWidth,
    fontSize * block.lineHeight,
    fontSize,
    resolveBlockFontFamily(block.fontFamily, fontCatalog),
    letterSpacingPx,
    resolveBlockTextWordBreak(block.wordBreak, "horizontal"),
    createTextRunStyleResolver(block, fontSize, fontCatalog),
    block.fontSizeIntent === "source-match" && !/[\r\n]/u.test(text),
  );
  return (
    measured.totalHeight <= innerHeight &&
    measured.maxLineWidth <= effectiveWidth &&
    fitLineInk(measured.lines, block, fontSize, innerWidth)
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

export function getTextMeasureContext(): CanvasRenderingContext2D {
  if (typeof document === "undefined") {
    throw new Error("Document is not available for canvas text measurement");
  }
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) throw new Error("Canvas context is not available");
  return context;
}

// TextMetrics can include an antialiasing fringe even when it paints no pixels.
// Probe only the narrow band at a threatened edge, at the actual subpixel origin.
let edgeCanvas: HTMLCanvasElement | undefined;

function edgeExtent(
  font: string,
  text: string,
  origin: number,
  metric: number,
  right: boolean,
  size: number,
): number {
  // Keep readback bounded. Use conservative metrics outside the probe area.
  if (Math.abs(metric) >= 8 || size > 128) return Math.ceil(metric);
  if (!edgeCanvas) {
    edgeCanvas = document.createElement("canvas");
    edgeCanvas.width = 16;
    edgeCanvas.height = 512;
  }
  const ctx = edgeCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx?.getImageData) return Math.ceil(metric);
  ctx.font = font;
  const height = Math.ceil(size * 4);
  ctx.clearRect(0, 0, 16, height);
  ctx.fillText(text, 8 + origin, Math.floor(height / 2));
  const { data } = ctx.getImageData(0, 0, 16, height);
  let extent = -8;
  for (let i = 3; i < data.length; i += 4) {
    if (!data[i]) continue;
    const column = (i >> 2) % 16;
    extent = Math.max(extent, right ? column - 7 : 8 - column);
  }
  return extent;
}

function horizontalInk(
  line: BlockTextLine,
  block: TranslationBlock,
  width: number,
) {
  const room = (line.slot?.availableWidth ?? width) - line.width;
  const start =
    block.textAlign === "right"
      ? room
      : block.textAlign === "center"
        ? room / 2
        : 0;
  const ctx = getTextMeasureContext();
  const edges = [false, true].map((right) => {
    const run = right ? line.runs.at(-1) : line.runs[0];
    if (!run?.renderedFontFamily || !run.renderedFontSizePx) return null;
    const size = run.renderedFontSizePx;
    ctx.font = buildFontForStyle(
      size,
      run.renderedFontFamily,
      run.bold,
      run.italic,
      run.fontWeight,
    );
    const metric = ctx.measureText(run.text);
    const scale = run.widthScale ?? 1;
    const excess = right
      ? metric.actualBoundingBoxRight - metric.width
      : metric.actualBoundingBoxLeft;
    const space = right ? room - start : start;
    if (!Number.isFinite(excess)) return null;
    const over = excess * scale - space;
    const origin = right ? -space - metric.width : space;
    return { over, origin, size, font: ctx.font, text: run.text, scale };
  });
  if (!edges.some((edge) => edge && edge.over > 0)) return 0;
  const [left, right] = edges.map((edge, i) =>
    !edge
      ? 0
      : edge.scale === 1
        ? edgeExtent(
            edge.font,
            edge.text,
            edge.origin,
            edge.over,
            i === 1,
            edge.size,
          )
        : Math.ceil(edge.over),
  );
  // Each edge bounds the same translation. Keep the alignment if zero fits.
  if (left + right > 0) return null;
  return Math.max(left, Math.min(0, -right));
}

// Upright cells are centered in one em at the right of each vertical line box.
function verticalInk(line: BlockTextLine, right: number, width: number) {
  if (typeof document === "undefined") return 0;
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx?.measureText) return 0;
  let leftLimit = -Infinity;
  let rightLimit = Infinity;
  for (const run of line.runs) {
    const size = run.renderedFontSizePx;
    if (!size || !run.renderedFontFamily) continue;
    ctx.font = buildFontForStyle(
      size,
      run.renderedFontFamily,
      run.bold,
      run.italic,
      run.fontWeight,
    );
    for (const glyph of segmentVerticalTextGraphemes(run.text)) {
      const m = ctx.measureText(glyph);
      const origin = right - (size + m.width) / 2;
      if (Number.isFinite(m.actualBoundingBoxLeft))
        leftLimit = Math.max(
          leftLimit,
          Math.ceil(m.actualBoundingBoxLeft - origin),
        );
      if (Number.isFinite(m.actualBoundingBoxRight))
        rightLimit = Math.min(
          rightLimit,
          Math.floor(width - origin - m.actualBoundingBoxRight),
        );
    }
  }
  return leftLimit > rightLimit
    ? null
    : Math.max(leftLimit, Math.min(0, rightLimit));
}

export function fitLineInk(
  lines: BlockTextLine[],
  block: TranslationBlock,
  size: number,
  innerWidth: number,
): boolean {
  const width = innerWidth / resolveFontWidthScale(block.fontWidthScale);
  const columnWidth = size * block.lineHeight;
  return lines.every((line, index) => {
    const right = line.slot
      ? line.slot.blockOffsetPx + columnWidth
      : (width + lines.length * columnWidth) / 2 - index * columnWidth;
    const offset =
      block.renderDirection === "vertical"
        ? verticalInk(line, right, width)
        : horizontalInk(line, block, width);
    if (offset === null) return false;
    if (offset) line.inkOffsetPx = offset;
    return true;
  });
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
