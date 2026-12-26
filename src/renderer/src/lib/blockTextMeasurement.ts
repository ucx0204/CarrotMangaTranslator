import { segmentGraphemes } from "./overlayTextSegmentation";
import { resolveColumnFontSizePx } from "./inlineLineMetrics";
import {
  normalizeRenderDirection,
  resolveFontWidthScale,
} from "../../../shared/geometry";
import { parseRichText } from "../../../shared/richTextMarkup";
import { resolveBlockTextWordBreak } from "../../../shared/textWrapping";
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
  tokenizeVerticalTextSpacing,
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

export function measureBlockText(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  fontCatalog: BlockFontCatalog,
) {
  if (!text.trim()) return { lines: null, fits: true };
  const vertical = resolveFixedVerticalTextLines(
    block,
    text,
    fontSize,
    innerWidth,
    innerHeight,
    fontCatalog,
  );
  if (vertical) {
    const positioned = fitLineInk(vertical, block, fontSize, innerWidth);
    return {
      lines: positioned ?? vertical,
      fits:
        !!positioned &&
        vertical.length <= MAX_VERTICAL_COLUMNS &&
        vertical.every((line) => line.width <= innerHeight),
    };
  }
  const effectiveWidth = resolveHorizontalTextContentWidth(block, innerWidth);
  const { runs } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
    block.fontWeight,
  );
  const measured = measureStyledWrappedText(
    getTextMeasureContext(),
    runs,
    effectiveWidth,
    fontSize * block.lineHeight,
    fontSize,
    resolveBlockFontFamily(block.fontFamily, fontCatalog),
    resolveLetterSpacingPx(block, fontSize),
    resolveBlockTextWordBreak(block.wordBreak, "horizontal"),
    createTextRunStyleResolver(block, fontSize, fontCatalog),
    block.fontSizeIntent === "source-match" && !/[\r\n]/u.test(text),
  );
  const positioned = fitLineInk(measured.lines, block, fontSize, innerWidth);
  return {
    lines: positioned ?? measured.lines,
    fits:
      !!positioned &&
      measured.totalHeight <= innerHeight &&
      measured.maxLineWidth <= effectiveWidth,
  };
}

export function resolveFixedVerticalTextLines(
  block: TranslationBlock,
  text: string,
  fontSize: number,
  _innerWidth: number,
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
    fontSize * block.lineHeight,
    resolveLetterSpacingPx(block, fontSize),
  );
  const measured = measureUniformStyledWrappedText(
    runs,
    innerHeight,
    maximumFontSizePx * block.lineHeight,
    defaultAdvancePx,
    resolveBlockTextWordBreak(block.wordBreak, "vertical"),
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
  return measured.lines;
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
  return extent === -8 ? Math.min(0, Math.ceil(metric)) : extent;
}

function horizontalSpans(
  line: BlockTextLine,
  block: TranslationBlock,
  baseSize: number,
) {
  const ctx = getTextMeasureContext();
  const spans = [];
  let advance = 0;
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
    const scale = run.widthScale ?? 1;
    const spacing =
      run.letterSpacing === undefined
        ? resolveLetterSpacingPx(block, scale === 1 ? baseSize : size)
        : run.letterSpacing * size;
    // CSS includes trailing tracking in alignment. Scaled spans also advance per glyph.
    for (const text of spacing || scale !== 1
      ? segmentGraphemes(run.text)
      : [run.text]) {
      const m = ctx.measureText(text);
      if (paintsText(text, m))
        spans.push({
          text,
          origin: advance,
          font: ctx.font,
          size,
          scale,
          left: m.actualBoundingBoxLeft * scale,
          right: m.actualBoundingBoxRight * scale,
        });
      advance += m.width * scale + spacing;
    }
  }
  return { spans, advance };
}

function paintsText(text: string, m: TextMetrics) {
  return (
    /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text) &&
    Number.isFinite(m.actualBoundingBoxLeft) &&
    Number.isFinite(m.actualBoundingBoxRight)
  );
}

function horizontalInk(
  line: BlockTextLine,
  block: TranslationBlock,
  width: number,
  baseSize: number,
  guard: number,
) {
  const available = line.slot?.availableWidth ?? width;
  const { spans, advance } = horizontalSpans(line, block, baseSize);
  const room = available - advance;
  const start =
    block.textAlign === "right"
      ? room
      : block.textAlign === "center"
        ? room / 2
        : 0;
  if (
    spans.every(
      (span) =>
        span.left + guard <= start + span.origin &&
        span.right + start + span.origin + guard <= available,
    )
  )
    return 0;
  let left = -Infinity;
  let right = -Infinity;
  for (const span of spans) {
    const x = start + span.origin;
    const l = span.left - x + guard;
    const r = span.right + x - available + guard;
    const probe = !guard && span.scale === 1;
    left = Math.max(
      left,
      probe
        ? edgeExtent(span.font, span.text, x, l, false, span.size)
        : Math.ceil(l),
    );
    right = Math.max(
      right,
      probe
        ? edgeExtent(span.font, span.text, x - available, r, true, span.size)
        : Math.ceil(r),
    );
  }
  if (left + right > 0) return null;
  return Math.max(left, Math.min(0, -right));
}

function verticalGlyphBounds(
  ctx: CanvasRenderingContext2D,
  glyph: string,
  size: number,
  scale = 1,
) {
  // Distances from the right edge of the upright cell. The centered SVG
  // dash stroke occupies at most 0.1em, regardless of the font's cmap.
  if (tokenizeVerticalTextSpacing(glyph)[0]?.presentation === "dash")
    return { left: size * 0.55 * scale, right: size * 0.45 * scale };
  const m = ctx.measureText(glyph);
  const center = (size + m.width) / 2;
  return {
    left: (center + m.actualBoundingBoxLeft) * scale,
    right: (center - m.actualBoundingBoxRight) * scale,
  };
}

// Upright cells are centered in one em at the right of each vertical line box.
function verticalInk(
  line: BlockTextLine,
  right: number,
  width: number,
  guard: number,
) {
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
      const ink = verticalGlyphBounds(ctx, glyph, size, run.widthScale);
      if (Number.isFinite(ink.left))
        leftLimit = Math.max(leftLimit, Math.ceil(ink.left - right + guard));
      if (Number.isFinite(ink.right))
        rightLimit = Math.min(
          rightLimit,
          Math.floor(width - right + ink.right - guard),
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
): BlockTextLine[] | null {
  const scale = resolveFontWidthScale(block.fontWidthScale);
  const width = innerWidth / scale;
  // Transformed glyphs can cover one extra device pixel at a fractional edge.
  const guard = scale === 1 ? 0 : 1 / scale;
  const vertical =
    normalizeRenderDirection(block.renderDirection, "horizontal") ===
    "vertical";
  const fixed = vertical
    ? resolveColumnFontSizePx(lines, size) * block.lineHeight
    : 0;
  const occupied = vertical
    ? lines.reduce(
        (sum, line) =>
          sum + (line.lineBoxHeightPx ?? fixed) + (line.leadingOffsetPx ?? 0),
        0,
      )
    : 0;
  if (!lines[0]?.slot && occupied > width) return null;
  let right = (width + occupied) / 2;
  const positioned: BlockTextLine[] = [];
  for (const line of lines) {
    right -= line.leadingOffsetPx ?? 0;
    const offset = vertical
      ? verticalInk(line, columnRight(line, block, size, right), width, guard)
      : horizontalInk(line, block, width, size, guard);
    if (offset === null) return null;
    positioned.push(withOffset(line, offset));
    right -= line.lineBoxHeightPx ?? fixed;
  }
  return positioned;
}
function columnRight(
  line: BlockTextLine,
  block: TranslationBlock,
  size: number,
  right: number,
) {
  return line.slot
    ? line.slot.blockOffsetPx +
        resolveColumnFontSizePx([line], size) * block.lineHeight
    : right;
}

function withOffset(line: BlockTextLine, offset: number) {
  return offset || line.inkOffsetPx !== undefined
    ? { ...line, inkOffsetPx: offset || undefined }
    : line;
}
