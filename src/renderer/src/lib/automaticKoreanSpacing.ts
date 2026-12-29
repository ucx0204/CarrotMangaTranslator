import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../../shared/blockFormat";
import { resolveFontWeight } from "../../../shared/blockFontWeight";
import { MIN_READABLE_FONT_SIZE_PX } from "../../../shared/readableTextBox";
import { resolveBlockFontFamily } from "./fonts";
import {
  getTextMeasureContext,
  resolveHorizontalTextContentWidth,
} from "./blockTextMeasurement";
import { resolveBubbleWrappedText } from "./bubbleBlockTextLayout";
import {
  canReflowKoreanParagraph,
  koreanBreaks,
  resolveHorizontalParagraph,
  type HorizontalParagraph,
} from "./bubbleFontSizeFitting";
import { measureRenderedHangulInk } from "./renderedGlyphEvidence";
import { resolveUsableSourceFacePx } from "./sourceFontSizeMatching";
import type { BlockTextLine } from "./textLineTypes";

export type FittedSpacing = { lineHeight: number; fontWidthScale: number };
type Paragraph = HorizontalParagraph & {
  fitInnerWidth: number;
  pageSize: { width: number; height: number };
};
type Baseline = {
  fontSizePx: number;
  lines: BlockTextLine[] | null;
  overflow: boolean;
};
type Ink = NonNullable<ReturnType<typeof measureRenderedHangulInk>>;

const DEFAULT = DEFAULT_BLOCK_FORMAT_DEFAULTS;
const MIN_WIDTH_SCALE = 0.86;
const SLENDER_WIDTH_SCALE = 0.92;
const MIN_PITCH = 0.84;

function canFitSpacing(input: Paragraph) {
  const { block } = input;
  return (
    block.fontSizeIntent === "source-match" &&
    block.renderDirection === "horizontal" &&
    Boolean(block.sourceFontFacePx) &&
    block.lineHeight === DEFAULT.lineHeight &&
    (block.fontWidthScale ?? 1) === DEFAULT.fontWidthScale &&
    !block.letterSpacing &&
    block.textAlign === "center" &&
    canReflowKoreanParagraph(input, Boolean(block.bubbleLayout))
  );
}

// The highest stroke and the lowest stroke can be on different syllables.
// Measure the full string, including punctuation, before closing a line gap.
function minimumPitch(input: Paragraph, size: number) {
  const { block, fontCatalog, text } = input;
  const context = getTextMeasureContext();
  const family = resolveBlockFontFamily(block.fontFamily, fontCatalog);
  context.font = `${block.italic ? "italic " : ""}${resolveFontWeight(block)} ${size}px ${family}`;
  const metrics = context.measureText(text);
  const height =
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  if (!(height > 0)) return null;
  const pitch =
    Math.ceil(((height + Math.max(2, size * 0.12)) / size) * 100) / 100;
  return pitch <= DEFAULT.lineHeight ? Math.max(MIN_PITCH, pitch) : null;
}

function preservesWords(
  before: ReturnType<typeof koreanBreaks>,
  after: ReturnType<typeof koreanBreaks>,
) {
  return (
    after.punctuation <= before.punctuation &&
    after.edges <= before.edges &&
    after.single <= before.single &&
    after.bare <= before.bare &&
    after.broken <= before.broken &&
    after.splits.length <= before.splits.length
  );
}

function measureCandidate(
  input: Paragraph,
  size: number,
  spacing: FittedSpacing,
  before: ReturnType<typeof koreanBreaks>,
  existingRectangle = false,
) {
  const { text, fitInnerWidth, fitInnerHeight, fontCatalog } = input;
  const block = { ...input.block, ...spacing };
  const shape = block.bubbleLayout
    ? resolveBubbleWrappedText(
        block,
        text,
        size,
        fitInnerWidth,
        fitInnerHeight,
        fontCatalog,
        block.bubbleLayout.regions.length === 1,
      )
    : null;
  // Never give up a contour to enlarge text. Only retain a rectangle when
  // repairing an existing overflow that was already rendered without slots.
  if (block.bubbleLayout && !shape && !existingRectangle) return null;
  const result = resolveHorizontalParagraph(
    { ...input, block },
    size,
    resolveHorizontalTextContentWidth(block, fitInnerWidth),
    shape ? (px) => (px === size ? shape : null) : null,
  );
  if (
    result.overflow ||
    result.fontSizePx !== size ||
    !preservesWords(before, koreanBreaks(text, result.lines))
  )
    return null;
  return { ...result, fittedSpacing: spacing };
}

function fitAtSize(
  input: Paragraph,
  size: number,
  original: number,
  before: ReturnType<typeof koreanBreaks>,
  minWidth: number,
) {
  const lineHeight = minimumPitch(input, size);
  if (!lineHeight) return null;
  // Preserve at least the nominal advance of the original fit.
  const fontWidthScale = Math.max(
    minWidth,
    Math.ceil((100 * original) / size) / 100,
  );
  const tight = measureCandidate(
    input,
    size,
    { lineHeight, fontWidthScale },
    before,
  );
  if (!tight) return null;
  // Recover the widest face that keeps these exact breaks and contour slots.
  const room = Math.min(
    ...tight.lines.map(
      (line) =>
        (line.slot?.availableWidth ?? tight.textContentWidth) / line.width,
    ),
  );
  const width = Math.max(
    fontWidthScale,
    Math.min(1, Math.floor(100 * fontWidthScale * room) / 100),
  );
  const pitch = input.block.bubbleLayout
    ? DEFAULT.lineHeight
    : Math.min(
        DEFAULT.lineHeight,
        Math.floor((100 * input.fitInnerHeight) / (size * tight.lines.length)) /
          100,
      );
  if (pitch > lineHeight) {
    const relaxed = measureCandidate(
      input,
      size,
      { lineHeight: pitch, fontWidthScale: width },
      before,
    );
    if (relaxed) return relaxed;
  }
  return width > fontWidthScale
    ? (measureCandidate(
        input,
        size,
        { lineHeight, fontWidthScale: width },
        before,
      ) ?? tight)
    : tight;
}

function minimumWidth(ink: Ink) {
  // Broad syllables have more horizontal room to spare than tall strokes.
  const proportional =
    Math.ceil((88 * ink.medianHeight) / ink.medianWidth) / 100;
  return Math.max(MIN_WIDTH_SCALE, Math.min(SLENDER_WIDTH_SCALE, proportional));
}

function recoverOverflow(
  input: Paragraph,
  baseline: Baseline,
  ink: Ink,
  before: ReturnType<typeof koreanBreaks>,
) {
  const { lines, fontSizePx } = baseline;
  if (
    fontSizePx !== MIN_READABLE_FONT_SIZE_PX ||
    !lines ||
    lines.some((line) => line.slot)
  )
    return null;
  const minimum = Math.max(minimumWidth(ink), 8 / ink.medianWidth);
  for (let percent = 99; percent >= Math.ceil(minimum * 100); percent--) {
    const result = measureCandidate(
      input,
      fontSizePx,
      {
        lineHeight: input.block.lineHeight,
        fontWidthScale: percent / 100,
      },
      before,
      true,
    );
    if (result && result.lines.length < lines.length) return result;
  }
  return null;
}

function improvesInk(before: Ink, after: Ink | null, scale: number) {
  return Boolean(
    after &&
    after.medianHeight > before.medianHeight &&
    after.medianWidth * scale >= before.medianWidth - 0.5 &&
    (scale >= SLENDER_WIDTH_SCALE ||
      after.medianWidth * scale >= after.medianHeight * MIN_WIDTH_SCALE),
  );
}

function undersizedInk(input: Paragraph, original: number) {
  const { block, text, fontCatalog } = input;
  const source = resolveUsableSourceFacePx(
    block,
    input.pageSize,
    input.sourceFontFaceFallbackPx,
  );
  if (!source) return null;
  const ink = measureRenderedHangulInk(block, text, original, fontCatalog);
  return ink &&
    ink.sampleCount >= 2 &&
    ink.medianHeight < source * input.scale * 0.9
    ? ink
    : null;
}

/** Only reclaim spacing for markedly undersized ordinary automatic lettering. */
export function resolveAutomaticKoreanSpacing(
  input: Paragraph,
  baseline: Baseline,
  cap: number,
) {
  const { block, text, fontCatalog } = input;
  const { fontSizePx: original, lines } = baseline;
  if (!lines?.length || original >= cap * 0.95 || !canFitSpacing(input))
    return null;
  const ink = undersizedInk(input, original);
  if (!ink) return null;
  const before = koreanBreaks(text, lines);
  if (baseline.overflow) return recoverOverflow(input, baseline, ink, before);
  const minWidth = minimumWidth(ink);
  const pitch = Math.max(MIN_PITCH, ink.maximumHeight / original + 0.12);
  const growth = Math.max(1 / minWidth, DEFAULT.lineHeight / pitch);
  const upper = Math.floor(Math.min(cap, original * growth + 2, original + 16));
  // Mask slots change discretely. Stop at the first verified larger face.
  for (let size = upper; size > original; size--) {
    const result = fitAtSize(input, size, original, before, minWidth);
    if (!result) continue;
    const after = measureRenderedHangulInk(block, text, size, fontCatalog);
    if (improvesInk(ink, after, result.fittedSpacing.fontWidthScale))
      return result;
  }
  return null;
}
