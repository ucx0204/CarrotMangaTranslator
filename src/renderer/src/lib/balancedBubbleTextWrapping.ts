import {
  CLOSING_PUNCTUATION,
  OPENING_PUNCTUATION,
} from "../../../shared/naturalTextLayoutSegmentation";
import {
  allowsLongTokenFallback,
  type TextWordBreak,
} from "../../../shared/textWrapping";
import type { TextLineSlot } from "./textLineTypes";
import {
  buildNaturalUnits,
  resolveGraphemeSpacing,
  toBlockTextLine,
  type StyledGrapheme,
} from "./overlayTextWrapping";
import type { SlottedWrappedTextMeasurement } from "./bubbleTextWrapping";

type ParagraphPath = {
  cost: number;
  splits: number;
  fragments: number;
  ends: number[];
};
type ParagraphRank = {
  layoutCost: number;
  wordSplitCount: number;
  fragmentLineCount: number;
  lineCount: number;
};
type BalancedParagraph = SlottedWrappedTextMeasurement & ParagraphRank;
const CONTENT_GLYPH = /[\p{Letter}\p{Number}]/u;
const WORD_GLYPH = /[\p{Letter}\p{Number}\p{Mark}]/u;
const SPACE_GLYPH = /^\s+$/u;

export function compareBalancedParagraphs(
  left: ParagraphRank,
  right: ParagraphRank,
): number {
  return (
    left.wordSplitCount - right.wordSplitCount ||
    left.fragmentLineCount - right.fragmentLineCount ||
    left.lineCount - right.lineCount ||
    left.layoutCost - right.layoutCost
  );
}

/** Compare a whole paragraph using the loaded font's measured graphemes. */
export function measureBalancedBubbleParagraph(
  graphemes: StyledGrapheme[],
  slots: readonly TextLineSlot[],
  lineHeightPx: number,
  letterSpacingPx: number,
  wordBreak: TextWordBreak,
  attachPunctuation = false,
  protectedOffsets?: ReadonlySet<number>,
): BalancedParagraph | null {
  if (
    !graphemes.length ||
    graphemes.length > 256 ||
    !slots.length ||
    slots.length > graphemes.length ||
    graphemes.some((g) => g.text === "\n")
  )
    return null;
  return new BalancedParagraphSolver(
    graphemes,
    slots,
    lineHeightPx,
    letterSpacingPx,
    wordBreak,
    attachPunctuation,
  ).measure(protectedOffsets);
}

class BalancedParagraphSolver {
  private readonly boundaries: ReadonlySet<number>;
  private readonly wordBoundaries: ReadonlySet<number>;
  private readonly allowsEmergencyBreak: boolean;
  private readonly content = [0];
  private readonly visible = [0];
  private readonly prefix = [0];
  // End of the visible prefix. Keep trailing spaces in the source range.
  private readonly lastInk = [0];
  private readonly breakable: boolean[] = [];
  private readonly idealWidth: number;
  private readonly memo = new Map<number, ParagraphPath | null>();

  constructor(
    private readonly graphemes: StyledGrapheme[],
    private readonly slots: readonly TextLineSlot[],
    private readonly lineHeightPx: number,
    private readonly letterSpacingPx: number,
    private readonly wordBreak: TextWordBreak,
    private readonly attachPunctuation: boolean,
  ) {
    this.wordBoundaries = wordBoundaries(graphemes);
    // Only normal wrapping needs a second set of CJK break opportunities.
    // Emergency and eager modes already admit every legal glyph boundary.
    this.boundaries =
      wordBreak === "normal"
        ? unitBoundaries(graphemes, true)
        : this.wordBoundaries;
    this.allowsEmergencyBreak = allowsLongTokenFallback(wordBreak);
    for (const glyph of graphemes) {
      const i = this.prefix.length - 1;
      this.prefix.push(
        this.prefix[i] +
          glyph.width +
          resolveGraphemeSpacing(glyph, letterSpacingPx),
      );
      this.content.push(
        this.content[i] + Number(CONTENT_GLYPH.test(glyph.text)),
      );
      const blank = SPACE_GLYPH.test(glyph.text);
      this.visible.push(this.visible[i] + Number(!blank));
      this.lastInk.push(blank ? this.lastInk[i] : i + 1);
    }
    this.idealWidth = this.width(0, graphemes.length) / slots.length;
  }

  measure(protectedOffsets?: ReadonlySet<number>): BalancedParagraph | null {
    if (protectedOffsets) {
      // Editable source offsets count UTF-16 code units, unlike the solver's
      // grapheme indices. A protected boundary can only remove a break.
      let offset = 0;
      for (const [i, glyph] of this.graphemes.entries()) {
        offset += glyph.text.length;
        if (protectedOffsets.has(offset)) this.breakable[i + 1] = false;
      }
    }
    const selected = this.solve(0, 0);
    if (!selected) return null;
    let start = 0;
    const lines = selected.ends.map((end, index) => {
      const line = {
        ...toBlockTextLine(
          this.graphemes.slice(start, end),
          this.width(start, end),
          true,
        ),
        slot: this.slots[index],
      };
      start = end;
      return line;
    });
    return {
      lines,
      fits: true,
      consumedAll: true,
      lineCount: lines.length,
      totalHeight: lines.length * this.lineHeightPx,
      maxLineWidth: Math.max(...lines.map((line) => line.width)),
      wordSplitCount: selected.splits,
      fragmentLineCount: selected.fragments,
      layoutCost: selected.cost,
    };
  }

  private width(start: number, end: number): number {
    end = this.lastInk[end];
    return end <= start
      ? 0
      : this.prefix[end] -
          this.prefix[start] -
          resolveGraphemeSpacing(this.graphemes[end - 1], this.letterSpacingPx);
  }

  private canEnd(start: number, end: number, finalRow: boolean) {
    // Only the boundary check is independent of the path and slot.
    return (
      this.visible[start] !== this.visible[end] &&
      (!finalRow || end === this.graphemes.length) &&
      (this.breakable[end] ??= this.allowsBreak(end))
    );
  }

  private allowsBreak(end: number): boolean {
    if (end === this.graphemes.length) return true;
    if (
      this.wordBreak !== "break-all" &&
      !this.boundaries.has(end) &&
      !this.allowsEmergencyBreak
    )
      return false;
    const previous = this.graphemes[end - 1].text;
    const next = this.graphemes[end].text;
    if (
      this.attachPunctuation &&
      (CLOSING_PUNCTUATION + "~〜～⋯‥").includes(next)
    )
      return false;
    return (
      (!CLOSING_PUNCTUATION.includes(next) ||
        this.canSplitPunctuationTail(end, previous)) &&
      !OPENING_PUNCTUATION.includes(previous) &&
      !SPACE_GLYPH.test(next)
    );
  }

  private canSplitPunctuationTail(end: number, previous: string) {
    if (!this.allowsEmergencyBreak || !WORD_GLYPH.test(previous)) return false;
    for (let index = end; index < this.graphemes.length; index++) {
      if (!CLOSING_PUNCTUATION.includes(this.graphemes[index].text))
        return false;
    }
    return true;
  }

  private splitsWord(end: number): boolean {
    return (
      end < this.graphemes.length &&
      !this.wordBoundaries.has(end) &&
      WORD_GLYPH.test(this.graphemes[end - 1].text) &&
      WORD_GLYPH.test(this.graphemes[end].text)
    );
  }

  private isFragment(start: number, end: number): boolean {
    const contentLength = this.content[this.graphemes.length];
    if (this.slots.length <= 1 || contentLength === 0) return false;
    const contentInLine = this.content[end] - this.content[start];
    return (
      contentInLine === 0 ||
      (contentLength > (this.attachPunctuation ? 1 : 4) && contentInLine <= 1)
    );
  }

  private extend(
    tail: ParagraphPath,
    start: number,
    end: number,
    measuredWidth: number,
  ): ParagraphPath {
    return {
      splits: tail.splits + Number(this.splitsWord(end)),
      fragments: tail.fragments + Number(this.isFragment(start, end)),
      cost:
        tail.cost +
        ((measuredWidth - this.idealWidth) / Math.max(1, this.lineHeightPx)) **
          2,
      ends: [end, ...tail.ends],
    };
  }

  private solve(row: number, start: number): ParagraphPath | null {
    if (row === this.slots.length)
      return start === this.graphemes.length
        ? { cost: 0, splits: 0, fragments: 0, ends: [] }
        : null;
    const remaining = this.slots.length - row;
    if (this.visible[this.graphemes.length] - this.visible[start] < remaining)
      return null;
    const key = row * (this.graphemes.length + 1) + start;
    const cached = this.memo.get(key);
    if (cached !== undefined) return cached;
    let best: ParagraphPath | null = null;
    const lastEnd = this.graphemes.length - remaining + 1;
    for (let end = start + 1; end <= lastEnd; end++) {
      const measuredWidth = this.width(start, end);
      if (measuredWidth > this.slots[row].availableWidth + 1e-6) break;
      if (!this.canEnd(start, end, remaining === 1)) continue;
      const tail = this.solve(row + 1, end);
      if (!tail) continue;
      const candidate = this.extend(tail, start, end, measuredWidth);
      if (!best || comparePaths(candidate, best) < 0) best = candidate;
    }
    this.memo.set(key, best);
    return best;
  }
}

function comparePaths(left: ParagraphPath, right: ParagraphPath): number {
  return (
    left.splits - right.splits ||
    left.fragments - right.fragments ||
    left.cost - right.cost
  );
}

function unitBoundaries(
  graphemes: StyledGrapheme[],
  allowCjkBreaks: boolean,
): Set<number> {
  let end = 0;
  return new Set(
    buildNaturalUnits(graphemes, allowCjkBreaks).map(
      (unit) => (end += unit.length),
    ),
  );
}

// Each contour plan for a paragraph uses the same measured glyph array.
// Only cache the non-CJK break set. Widths, styles and slot choices are
// evaluated on every pass. Match the shared segmenter's default-locale key.
const wordBoundariesByGlyphs = new WeakMap<
  StyledGrapheme[],
  {
    text: string[];
    segmenter: typeof Intl.Segmenter | undefined;
    breaks: ReadonlySet<number>;
  }
>();

function wordBoundaries(graphemes: StyledGrapheme[]) {
  const entry = wordBoundariesByGlyphs.get(graphemes);
  const segmenter = globalThis.Intl?.Segmenter;
  if (
    entry &&
    entry.segmenter === segmenter &&
    entry.text.length === graphemes.length &&
    graphemes.every((glyph, i) => entry.text[i] === glyph.text)
  )
    return entry.breaks;
  const breaks = unitBoundaries(graphemes, false);
  wordBoundariesByGlyphs.set(graphemes, {
    text: graphemes.map((glyph) => glyph.text),
    segmenter,
    breaks,
  });
  return breaks;
}
