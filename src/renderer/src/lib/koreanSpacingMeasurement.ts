import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../../shared/blockFormat";
import { resolveFontWeight } from "../../../shared/blockFontWeight";
import { resolveBlockFontFamily } from "./fonts";
import {
  getTextMeasureContext,
  measureFixedHorizontalText,
  resolveHorizontalTextContentWidth,
  trimBracketSpace,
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

export type FittedSpacing = {
  lineHeight: number;
  fontWidthScale: number;
  letterSpacing?: number;
};
export type Paragraph = HorizontalParagraph & {
  fitInnerWidth: number;
  pageSize: { width: number; height: number };
};
export type Baseline = {
  fontSizePx: number;
  fittedSpacing?: FittedSpacing;
  textContentWidth: number;
  lines: BlockTextLine[] | null;
  overflow: boolean;
};
export type Ink = NonNullable<ReturnType<typeof measureRenderedHangulInk>>;

const DEFAULT = DEFAULT_BLOCK_FORMAT_DEFAULTS;
export const MIN_WIDTH_SCALE = 0.86;
export const SLENDER_WIDTH_SCALE = 0.92;
export const MIN_PITCH = 0.84;

export function canFitSpacing(input: Paragraph, allowMixedWords = false) {
  const { block } = input;
  return (
    block.fontSizeIntent === "source-match" &&
    block.renderDirection === "horizontal" &&
    Boolean(block.sourceFontFacePx) &&
    block.lineHeight === DEFAULT.lineHeight &&
    (block.fontWidthScale ?? 1) === DEFAULT.fontWidthScale &&
    !block.letterSpacing &&
    block.textAlign === "center" &&
    canReflowKoreanParagraph(
      input,
      Boolean(block.bubbleLayout),
      allowMixedWords,
    )
  );
}

export function canMeasureReading(input: Paragraph, base: Baseline) {
  const b = input.block;
  return (
    !base.overflow &&
    !b.layoutIntentSuppressed &&
    (!b.layoutIntent || b.layoutIntent === "auto") &&
    Number(b.sourceFontSizeConfidence) >= 0.5 &&
    !b.generatedLettering &&
    !b.textEffect &&
    !b.textGlow &&
    !b.textBackgroundEnabled &&
    canFitSpacing(input, true)
  );
}

export function measureBracketRuns(input: Paragraph, base: Baseline) {
  const { block, text } = input;
  if (
    !/[〉》」』】][가-힣]/u.test(text) ||
    !base.lines ||
    base.fittedSpacing?.letterSpacing ||
    !block.workflowOrigin?.sizeApplied ||
    block.workflowOrigin.initialFontSize !== block.fontSizePx ||
    block.italic ||
    !canMeasureReading(input, base)
  )
    return;
  const context = inkContext(input, base.fontSizePx);
  return base.lines.map((line) =>
    trimBracketSpace(line, base.fontSizePx, context),
  );
}

export function inkContext(input: Paragraph, size: number) {
  const { block, fontCatalog } = input;
  const context = getTextMeasureContext();
  const family = resolveBlockFontFamily(block.fontFamily, fontCatalog);
  context.font = `${block.italic ? "italic " : ""}${resolveFontWeight(block)} ${size}px ${family}`;
  return context;
}

// The highest and lowest strokes can come from different syllables.
export function minimumPitch(input: Paragraph, size: number) {
  const metrics = inkContext(input, size).measureText(input.text);
  const height =
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  if (!(height > 0)) return null;
  const pitch =
    Math.ceil(((height + Math.max(2, size * 0.12)) / size) * 100) / 100;
  return pitch <= DEFAULT.lineHeight ? Math.max(MIN_PITCH, pitch) : null;
}

export function preservesWords(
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

export function measureCandidate(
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

export function minimumWidth(ink: Ink, allowBroadFit = false) {
  // A very wide face can retain an almost square printed syllable even
  // when squeezed a little further to keep a complete ending on the line.
  if (allowBroadFit && ink.medianWidth >= ink.medianHeight * 1.15) {
    return Math.max(
      0.82,
      Math.ceil((95 * ink.medianHeight) / ink.medianWidth) / 100,
    );
  }
  // Broad syllables have more horizontal room to spare than tall strokes.
  const proportional =
    Math.ceil((88 * ink.medianHeight) / ink.medianWidth) / 100;
  return Math.max(MIN_WIDTH_SCALE, Math.min(SLENDER_WIDTH_SCALE, proportional));
}

export function improvesInk(before: Ink, after: Ink | null, scale: number) {
  return Boolean(
    after &&
    after.medianHeight > before.medianHeight &&
    after.medianWidth * scale >= before.medianWidth - 0.5 &&
    (scale >= SLENDER_WIDTH_SCALE ||
      after.medianWidth * scale >= after.medianHeight * MIN_WIDTH_SCALE),
  );
}

export function undersizedInk(input: Paragraph, original: number) {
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

export function relaxedTextWidth(
  fit: NonNullable<ReturnType<typeof measureCandidate>>,
  maximum = 1,
) {
  const scale = fit.fittedSpacing.fontWidthScale;
  const room = Math.min(
    ...fit.lines.map(
      (line) =>
        (line.slot?.availableWidth ?? fit.textContentWidth) / line.width,
    ),
  );
  return Math.max(
    scale,
    Math.min(maximum, Math.floor(100 * scale * room) / 100),
  );
}

// One upright syllable per row. The descent of the previous syllable and
// ascent of the next are the only strokes that meet at a given break.
// All other paragraphs retain the conservative whole-run pitch.
function measureColumnPitch(input: Paragraph, size: number, glyphs: string) {
  const context = inkContext(input, size);
  const boxes = Array.from(glyphs, (c) => context.measureText(c));
  const first = boxes[0],
    last = boxes[boxes.length - 1];
  // A fallback font can shift the baseline in just one row. The pairwise
  // clearances below require a shared baseline and visible ink in every row.
  if (
    boxes.some(
      (box) =>
        box.fontBoundingBoxAscent !== first.fontBoundingBoxAscent ||
        box.fontBoundingBoxDescent !== first.fontBoundingBoxDescent ||
        !(box.actualBoundingBoxAscent + box.actualBoundingBoxDescent > 0),
    )
  )
    return;
  const baseline =
    (first.fontBoundingBoxAscent - first.fontBoundingBoxDescent) / 2;
  const head = first.actualBoundingBoxAscent - baseline;
  const tail = last.actualBoundingBoxDescent + baseline;
  const gap = Math.max(2.5, 0.12 * size);
  const base = Math.ceil(Math.max(0.67 * size, 2 * Math.max(head, tail) + 2));
  const advances = boxes
    .slice(1)
    .map((box, i) =>
      Math.ceil(
        Math.max(
          0.65 * size,
          boxes[i].actualBoundingBoxDescent + box.actualBoundingBoxAscent + gap,
        ),
      ),
    );
  const available = input.fitInnerHeight - 1;
  const extent = base + advances.reduce((sum, value) => sum + value, 0);
  const spare = (available - extent) / boxes.length;
  // A canvas without real font ascent/descent cannot prove the end insets.
  if (!(spare >= 0)) return;
  const width = Math.max(
    ...boxes.map((box) =>
      Math.max(
        box.width,
        box.width + 2 * box.actualBoundingBoxLeft,
        2 * box.actualBoundingBoxRight - box.width,
      ),
    ),
  );
  const scale = Math.min(
    1,
    Math.floor((100 * input.fitInnerWidth) / (width + 1)) / 100,
  );
  if (!(scale >= SLENDER_WIDTH_SCALE)) return;
  const spacing = {
    fontWidthScale: scale,
    lineHeight: Math.floor((100 * available) / (boxes.length * size)) / 100,
  };
  return {
    spacing,
    lineHeightPx: base + spare,
    offsets: [0, ...advances.map((px) => px - base)],
  };
}
export function measureColumnFit(
  input: Paragraph,
  size: number,
  glyphs: string,
  before: ReturnType<typeof koreanBreaks>,
  ink: Ink,
) {
  const flow = measureColumnPitch(input, size, glyphs);
  if (!flow) return;
  const next = measureCandidate(input, size, flow.spacing, before);
  if (!next || next.lines.length !== glyphs.length) return;
  const after = measureRenderedHangulInk(
    input.block,
    input.text,
    size,
    input.fontCatalog,
  );
  if (!after || !improvesInk(ink, after, flow.spacing.fontWidthScale)) return;
  return {
    gain: after.medianHeight,
    result: {
      ...next,
      lines: next.lines.map((line, index) => ({
        ...line,
        lineBoxHeightPx: flow.lineHeightPx,
        leadingOffsetPx: flow.offsets[index],
      })),
    },
  };
}

type WrappedBaseline = Baseline & { lines: BlockTextLine[] };

// Reuse the current line count, region ownership and exact source characters.
// If the contour narrows at the bottom, verify the same breaks at the closest
// measured pitch. A neighbouring region may belong to another speaker.
function fitEndingSlots(
  input: Paragraph,
  base: WrappedBaseline,
  rows: BlockTextLine[],
  spacing?: FittedSpacing,
) {
  const pitch = minimumPitch(input, base.fontSizePx);
  if (!pitch || pitch >= (spacing?.lineHeight ?? input.block.lineHeight))
    return;
  const fit = measureCandidate(
    input,
    base.fontSizePx,
    {
      ...spacing,
      lineHeight: pitch,
      fontWidthScale: spacing?.fontWidthScale ?? 1,
    },
    koreanBreaks(input.text, base.lines),
  );
  if (!fit || fit.lines.length !== rows.length) return;
  if (
    rows.every((row, i) => {
      const line = fit.lines[i];
      return (
        line.slot?.regionIndex === row.slot?.regionIndex &&
        line.runs.length === 1 &&
        line.runs[0].text === row.runs[0]?.text
      );
    })
  )
    return fit;
}

function beforeSplitMarks(base: WrappedBaseline, marks: string) {
  const a = base.lines[base.lines.length - 2],
    b = base.lines[base.lines.length - 1];
  if (
    a.runs.length !== 1 ||
    b.runs.length !== 1 ||
    a.slot?.regionIndex !== b.slot?.regionIndex
  )
    return;
  const left = a.runs[0].text,
    right = b.runs[0].text,
    cut = marks.length - right.length;
  if (cut <= 0 || left.length - cut < 1 || left.slice(-cut) + right !== marks)
    return;
  const word = left.slice(0, -cut);
  if (/[가-힣」』]$/u.test(word)) return { a, b, word };
}
export function measureRejoinedEnding(
  input: Paragraph,
  base: WrappedBaseline,
  marks: string,
  spacing?: FittedSpacing,
  minimumWordLength: 1 | 2 = 2,
) {
  const { lines, fontSizePx, textContentWidth } = base;
  const ending = beforeSplitMarks(base, marks);
  if (!ending || ending.word.length < minimumWordLength) return;
  const { a, b, word } = ending;
  const block = { ...input.block, ...spacing };
  const row = (line: BlockTextLine, text: string) => {
    const result = measureFixedHorizontalText(
      block,
      text,
      fontSizePx,
      Infinity,
      input.fontCatalog,
    );
    return { ...line, width: result.maxLineWidth, runs: result.lines[0].runs };
  };
  const pair = [row(a, word), row(b, marks)];
  const next = [...lines.slice(0, -2), ...pair];
  if (
    pair.every(
      (line) =>
        line.width <= (line.slot?.availableWidth ?? textContentWidth) - 0.5,
    )
  )
    return { ...base, lines: next, fittedSpacing: spacing };
  if (b.slot) return fitEndingSlots(input, base, next, spacing);
}

export function measureWordBounds(
  input: Paragraph,
  size: number,
  spacing?: FittedSpacing,
) {
  if (size < 14) return;
  const { block, text, fontCatalog } = input;
  const ink = measureRenderedHangulInk(block, text, size, fontCatalog);
  if (!ink || ink.medianHeight < 14 || ink.medianWidth < 13) return;
  const { fontWidthScale: current, lineHeight: leading } = spacing ?? {
    fontWidthScale: 1,
    lineHeight: input.block.lineHeight,
  };
  // Retain at least 12 pixels of width at the smallest eligible ink height.
  const width = Math.min(
    current,
    Math.max(0.88, minimumWidth(ink), Math.ceil(1200 / ink.medianWidth) / 100),
  );
  const pitch = input.block.bubbleLayout
    ? Math.min(leading, minimumPitch(input, size) ?? leading)
    : leading;
  if (width === current && pitch === leading) return;
  return { width, pitch, current, leading, ink };
}
