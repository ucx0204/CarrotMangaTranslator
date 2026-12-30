import { isAutomaticFontSize } from "./sourceFontSizeMatching";
import type { TranslationBlock } from "../../../shared/textTypes";
import { parseRichText } from "../../../shared/richTextMarkup";
import { isGeneratedBubbleLayout } from "../../../shared/bubbleLayout";
import { MIN_READABLE_FONT_SIZE_PX } from "../../../shared/readableTextBox";
import {
  CLOSING_PUNCTUATION,
  OPENING_PUNCTUATION,
} from "../../../shared/naturalTextLayoutSegmentation";
import { allowsLongTokenFallback } from "../../../shared/textWrapping";
import {
  measureBalancedHorizontalText,
  measureFixedHorizontalText,
} from "./blockTextMeasurement";
import { measureRenderedHangulInk } from "./renderedGlyphEvidence";
import type { BlockFontCatalog } from "./fonts";
import type { BlockTextLine, WrappedTextMeasurement } from "./textLineTypes";
import { assessWrappedTextQuality } from "./bubbleTextQuality";
import type { SlottedWrappedTextMeasurement } from "./bubbleTextWrapping";

type ParagraphDamage = { splits: number; punctuation: number; orphans: number };

/** The nearest readable size with fewer damaged boundaries wins; equal quality keeps size. */
export function selectSourceMatchedParagraphSize(
  plainText: string,
  preferred: number,
  measure: (size: number) => SlottedWrappedTextMeasurement | null,
): number {
  let best = preferred;
  let bestDamage = measureDamage(plainText, measure(best));
  while (!bestDamage && best > MIN_READABLE_FONT_SIZE_PX) {
    best = Math.max(MIN_READABLE_FONT_SIZE_PX, Math.floor(best) - 1);
    bestDamage = measureDamage(plainText, measure(best));
  }
  if (!bestDamage || isUndamaged(bestDamage)) return best;
  // Korean emergency syllable wrapping is preferable to tiny dialogue.
  // Allow a larger adjustment only to reattach a punctuation-only row.
  const tolerance =
    bestDamage.punctuation > 0 ? 0.85 : bestDamage.splits > 0 ? 0.92 : 0.96;
  const minimum = Math.max(
    MIN_READABLE_FONT_SIZE_PX,
    Math.ceil(best * tolerance),
  );
  for (let size = Math.floor(best) - 1; size >= minimum; size--) {
    const damage = measureDamage(plainText, measure(size));
    if (
      damage &&
      damage.punctuation <= bestDamage.punctuation &&
      compareDamage(damage, bestDamage) < 0
    ) {
      best = size;
      bestDamage = damage;
      if (isUndamaged(damage)) break;
    }
  }
  return best;
}

function measureDamage(
  text: string,
  measured: SlottedWrappedTextMeasurement | null,
): ParagraphDamage | null {
  if (!measured) return null;
  if (measured.lines.length === 1)
    return { splits: 0, punctuation: 0, orphans: 0 };
  const quality = assessWrappedTextQuality(text, measured.lines);
  const contentCount = Array.from(text).filter((g) =>
    /[\p{Letter}\p{Number}]/u.test(g),
  ).length;
  return {
    splits: quality.intraWordSplitCount,
    punctuation:
      contentCount === 0
        ? 0
        : measured.lines.filter(
            (line) =>
              !line.runs.some((run) =>
                /[\p{Letter}\p{Number}\p{Mark}]/u.test(run.text),
              ),
          ).length,
    orphans: contentCount > 4 ? quality.orphanLineCount : 0,
  };
}

function compareDamage(left: ParagraphDamage, right: ParagraphDamage): number {
  return (
    left.splits - right.splits ||
    left.punctuation - right.punctuation ||
    left.orphans - right.orphans
  );
}

function isUndamaged(value: ParagraphDamage): boolean {
  return value.splits === 0 && value.punctuation === 0 && value.orphans === 0;
}

export function resolveSourceMatchedBubbleFontSize(
  block: TranslationBlock,
  text: string,
  preferred: number,
  measure: ((size: number) => SlottedWrappedTextMeasurement | null) | null,
): number {
  if (
    !measure ||
    !isAutomaticFontSize(block) ||
    !isGeneratedBubbleLayout(block.bubbleLayout) ||
    block.renderDirection !== "horizontal" ||
    /[\r\n]/u.test(text)
  )
    return preferred;
  const { plainText } = parseRichText(
    text,
    Boolean(block.bold),
    Boolean(block.italic),
  );
  return selectSourceMatchedParagraphSize(plainText, preferred, measure);
}

export type HorizontalParagraph = {
  block: TranslationBlock;
  text: string;
  fitInnerHeight: number;
  fontCatalog: BlockFontCatalog;
  allowReflow: boolean;
  scale: number;
  sourceFontFaceFallbackPx?: number;
  dialogueFontSizePx?: number;
};

export function canReflowKoreanParagraph(
  { block, text, allowReflow }: HorizontalParagraph,
  shaped: boolean,
  allowMixedWords?: boolean,
) {
  if (
    !allowReflow ||
    block.textRole !== "ordinary" ||
    !isAutomaticFontSize(block)
  )
    return false;
  if (
    block.curveLayout ||
    block.rotationDeg ||
    block.warpTransform ||
    block.perspectiveTransform ||
    block.generatedLettering
  )
    return false;
  if (
    block.bubbleLayout &&
    !(shaped && isGeneratedBubbleLayout(block.bubbleLayout))
  )
    return false;
  return canBalanceKoreanText(block, text, Boolean(allowMixedWords));
}

function canBalanceKoreanText(
  block: TranslationBlock,
  text: string,
  allowMixedWords: boolean,
) {
  // A legacy source-matched line still permits character breaks. Explicit
  // character wrapping and strict word wrapping retain their original rules.
  const flexible =
    block.wordBreak === undefined
      ? block.fontSizeIntent === "source-match"
      : allowsLongTokenFallback(block.wordBreak);
  return (
    flexible &&
    text.length <= 128 &&
    /[가-힣]/u.test(text) &&
    (allowMixedWords || !/[0-9A-Za-z]/u.test(text)) &&
    !/[^0-9A-Za-z가-힣 \p{P}~〜～⋯‥]|^ | $| {2}/u.test(text)
  );
}

function forbiddenEdge(value: string, first: boolean, last: boolean) {
  return (
    (!first && CLOSING_PUNCTUATION.includes(value[0])) ||
    (!last && OPENING_PUNCTUATION.includes(value.slice(-1)))
  );
}

// The word-fit pass also counts letters and digits in mixed words. Count a
// clipped ending separately from a complete one-syllable utterance such as 왜?
export function koreanBreaks(text: string, lines: BlockTextLine[]) {
  let punctuation = 0,
    edges = 0,
    single = 0,
    broken = 0,
    bare = 0;
  let start = 0,
    splitBefore = false,
    endingMarks = false;
  const splits: number[] = [];
  for (const line of lines) {
    const value = line.runs.map((run) => run.text).join("");
    const end = start + (line.sourceTextLength ?? value.length);
    const visible = value.trim();
    const syllables = value.match(/[A-Za-z0-9가-힣]/gu)?.length ?? 0;
    const splitAfter = /^[가-힣a-zA-Z0-9]{2}$/u.test(
      text.slice(end - 1, end + 1),
    );
    if (splitAfter) splits.push(end);
    endingMarks = !syllables;
    if (endingMarks) punctuation++;
    if (forbiddenEdge(visible, start === 0, end === text.length)) edges++;
    if (visible.length === 1) bare++;
    if (syllables === 1) {
      single++;
      if (splitBefore || splitAfter) broken++;
    }
    splitBefore = splitAfter;
    start = end;
  }
  return {
    splits,
    punctuation,
    endingMarks,
    edges,
    single,
    broken,
    bare,
    fragments: punctuation + edges + broken,
  };
}

type KoreanBreaks = ReturnType<typeof koreanBreaks>;

function canAttachEnding(
  text: string,
  before: KoreanBreaks,
  after: KoreanBreaks,
) {
  if (
    !before.endingMarks ||
    after.punctuation ||
    after.single ||
    after.splits.length !== before.splits.length + 1
  )
    return false;
  const added = after.splits.filter(
    (offset) => !before.splits.includes(offset),
  );
  // Only divide the last word for a stranded group of end marks. Both
  // fragments must contain at least two consecutive Korean syllables.
  return (
    added.length === 1 &&
    /[가-힣]{2}$/u.test(text.slice(0, added[0])) &&
    /^[가-힣]{2,}[.!?…⋯‥。！？~〜～]+$/u.test(text.slice(added[0]))
  );
}

function improvesBreaks(
  text: string,
  before: KoreanBreaks,
  lines: BlockTextLine[],
  sameSize: boolean,
) {
  const after = koreanBreaks(text, lines);
  if (
    after.punctuation > Math.max(0, before.punctuation - 1) ||
    after.edges > before.edges ||
    after.single > before.single ||
    after.bare > before.bare ||
    after.broken > before.broken
  )
    return false;
  if (after.splits.length > before.splits.length)
    return sameSize && canAttachEnding(text, before, after);
  return (
    after.punctuation < before.punctuation ||
    after.edges < before.edges ||
    after.broken < before.broken ||
    after.splits.length < before.splits.length
  );
}

function minimumReflowSize(
  input: HorizontalParagraph,
  preferred: number,
  shaped: boolean,
) {
  if (
    input.dialogueFontSizePx ||
    !input.block.wordBreak ||
    (shaped && !input.block.sourceFontFacePx)
  )
    return preferred;
  return Math.max(
    MIN_READABLE_FONT_SIZE_PX,
    Math.ceil(preferred * 0.9),
    preferred - 4,
  );
}

function keepsSourceHeight(input: HorizontalParagraph, size: number) {
  const { block, text, fontCatalog } = input;
  const fallback =
    block.sourceFontFaceFallbackPx === undefined
      ? input.sourceFontFaceFallbackPx
      : block.sourceFontFaceFallbackPx;
  const source = block.sourceFontFacePx ?? fallback;
  if (!source) return true;
  const ink = measureRenderedHangulInk(block, text, size, fontCatalog);
  return ink && ink.medianHeight >= source * input.scale * 0.96;
}

function tryReflow(
  input: HorizontalParagraph,
  width: number,
  size: number,
  current: WrappedTextMeasurement,
  before: KoreanBreaks,
  sameSize: boolean,
) {
  const { block, text, fontCatalog } = input;
  if (!sameSize && improvesBreaks(text, before, current.lines, sameSize))
    return current.lines;
  // Existing shape plans already minimize word splits for this slot count.
  if (current.lines[0].slot && !before.fragments) return null;
  const candidate = measureBalancedHorizontalText(
    block,
    text,
    size,
    width,
    fontCatalog,
    current.lines,
  );
  return candidate && improvesBreaks(text, before, candidate, sameSize)
    ? candidate
    : null;
}

/** Resolve the final display lines and overflow from the same measurement. */
export function resolveHorizontalParagraph(
  input: HorizontalParagraph,
  fontSizePx: number,
  textContentWidth: number,
  measure: ((size: number) => SlottedWrappedTextMeasurement | null) | null,
) {
  const { block, text, fitInnerHeight, fontCatalog } = input;
  const fixed = (size: number) =>
    measureFixedHorizontalText(
      block,
      text,
      size,
      textContentWidth,
      fontCatalog,
    );
  const fits = (m: WrappedTextMeasurement) =>
    m.maxLineWidth <= textContentWidth && m.totalHeight <= fitInnerHeight;
  const shaped = measure?.(fontSizePx);
  const base = shaped ?? fixed(fontSizePx);
  const output = {
    fontSizePx,
    textContentWidth,
    lines: base.lines,
    overflow: !shaped && !fits(base),
  };
  if (
    output.overflow ||
    base.lineCount < 2 ||
    !canReflowKoreanParagraph(input, Boolean(shaped))
  )
    return output;
  const smaller = shaped && measure ? measure : fixed;
  return reflowParagraph(input, output, base, Boolean(shaped), smaller, fits);
}

function reflowParagraph(
  input: HorizontalParagraph,
  output: {
    fontSizePx: number;
    textContentWidth: number;
    lines: BlockTextLine[];
    overflow: boolean;
  },
  base: WrappedTextMeasurement,
  shaped: boolean,
  smaller: (size: number) => WrappedTextMeasurement | null,
  fits: (measurement: WrappedTextMeasurement) => boolean,
) {
  const { fontSizePx, textContentWidth } = output;
  const before = koreanBreaks(input.text, base.lines);
  if (!before.fragments && !before.splits.length) return output;
  const minimum = minimumReflowSize(input, fontSizePx, shaped);
  for (let size = fontSizePx; size >= minimum; size--) {
    if (size < fontSizePx && !keepsSourceHeight(input, size)) break;
    const current = size === fontSizePx ? base : smaller(size);
    if (!current || current.lineCount > base.lineCount || !fits(current))
      continue;
    const lines = tryReflow(
      input,
      textContentWidth,
      size,
      current,
      before,
      size === fontSizePx,
    );
    if (lines) return { ...output, lines, fontSizePx: size };
  }
  return output;
}
