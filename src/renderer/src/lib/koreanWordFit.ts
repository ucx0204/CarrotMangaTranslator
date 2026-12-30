import { separateDialoguePause } from "../../../shared/textWrapping";
import { resolveBubbleWrappedText } from "./bubbleBlockTextLayout";
import { koreanBreaks } from "./bubbleFontSizeFitting";
import { resolveOutputLineRanges } from "./inlineLineMetrics";
import {
  inkContext,
  minimumWidth,
  measureCandidate,
  measureWordBounds,
  preservesWords,
  relaxedTextWidth,
  type Baseline,
  type Paragraph,
} from "./koreanSpacingMeasurement";
import { measureRenderedHangulInk } from "./renderedGlyphEvidence";
import { resolveUsableSourceFacePx } from "./sourceFontSizeMatching";

type Plan = NonNullable<ReturnType<typeof measureCandidate>>;

function canAdjust(input: Paragraph) {
  const { block } = input;
  const origin = block.workflowOrigin;
  return (
    origin?.sizeApplied &&
    origin.fontApplied &&
    origin.initialFontSize === block.fontSizePx &&
    !input.dialogueFontSizePx &&
    !block.italic &&
    !block.outlineWidthPx &&
    !block.outerOutlineWidthPx &&
    (block.outlineWidthScale ?? 1) === 1
  );
}

function singleContour(input: Paragraph) {
  return input.block.bubbleLayout?.regions.length === 1;
}

// Shape fitting measures advances. A heavy typeface can paint beyond either
// side of that advance, especially when the last syllable has a final.
function fitsRowInk(
  input: Paragraph,
  plan: Pick<Plan, "lines" | "fontSizePx">,
  rectangleWidth?: number,
) {
  const ctx = inkContext(input, plan.fontSizePx);
  return plan.lines.every(({ slot, runs }) => {
    const available =
      slot?.availableWidth ?? (!input.block.bubbleLayout && rectangleWidth);
    if (!available || runs.length !== 1) return false;
    const ink = ctx.measureText(runs[0].text);
    return (
      Math.max(
        ink.width + 2 * ink.actualBoundingBoxLeft,
        2 * ink.actualBoundingBoxRight - ink.width,
      ) <= available
    );
  });
}

const closingQuote: Record<string, string> = {
  "'": "'",
  '"': '"',
  "‘": "’",
  "“": "”",
  "「": "」",
  "『": "』",
  "〈": "〉",
  "《": "》",
  "【": "】",
};

// An ASCII quote has no inherent direction. Only matched Korean phrases
// give us enough evidence to attach both marks and the suffix, if present.
function quoteBoundaries(text: string) {
  const keep = new Set<number>();
  for (const m of text.matchAll(
    /(?<!\S)(["'「『〈《【‘“])[가-힣][가-힣 .,!?…]*(["'」』〉》】’”])/gu,
  )) {
    if (closingQuote[m[1]] !== m[2]) continue;
    const end = m.index + m[0].length;
    keep.add(m.index + 1);
    keep.add(end - 1);
    if (/[가-힣]/u.test(text[end])) keep.add(end);
  }
  return keep;
}

function keepTogether(
  input: Paragraph,
  base: Baseline,
  keep: ReadonlySet<number>,
) {
  return resolveBubbleWrappedText(
    input.block,
    input.text,
    base.fontSizePx,
    input.fitInnerWidth,
    input.fitInnerHeight,
    input.fontCatalog,
    true,
    keep,
  );
}
function fitQuotes(input: Paragraph, base: Baseline, lines: Plan["lines"]) {
  const { text } = input;
  if (!/["'」』〉》】’”]/u.test(text)) return;
  const keep = quoteBoundaries(text);
  if (!resolveOutputLineRanges(lines, text).some(({ end }) => keep.has(end)))
    return;
  const replacement = keepTogether(input, base, keep);
  if (!replacement || replacement.lines.length > lines.length + 1) return;
  const before = koreanBreaks(text, lines);
  const after = koreanBreaks(text, replacement.lines);
  const result = { ...base, lines: replacement.lines };
  if (
    preservesWords(before, after) &&
    after.splits.every((i) => before.splits.includes(i)) &&
    fitsRowInk(input, result)
  )
    return result;
}

function wholeRows(
  input: Paragraph,
  plan: Plan | null,
  count: number,
): plan is Plan {
  if (!plan || plan.lines.length >= count) return false;
  const after = koreanBreaks(input.text, plan.lines);
  return !after.bare && !after.splits.length && fitsRowInk(input, plan);
}

function tryWholeRows(
  input: Paragraph,
  size: number,
  count: number,
  before: ReturnType<typeof koreanBreaks>,
  floor: number,
  orphan: boolean,
) {
  // A single dangling word can need up to four pixels of rounding room.
  // For an internal split, only allow the next smaller nominal size.
  const minimum = size - (orphan ? 4 : 1);
  for (let px = size; px >= minimum; px--) {
    const limits = measureWordBounds(input, px);
    if (!limits || limits.ink.medianHeight < floor) return;
    // Retry the same height only for a broad face that can stay nearly
    // square below the usual 88% width. Never tighten the letter spacing.
    const broad = !orphan && px === size;
    const width = broad ? minimumWidth(limits.ink) : limits.width;
    if (broad && width >= limits.width) continue;
    const tight = measureCandidate(
      input,
      px,
      { fontWidthScale: width, lineHeight: limits.pitch },
      before,
    );
    if (!wholeRows(input, tight, count)) continue;
    const relaxed = measureCandidate(
      input,
      px,
      { fontWidthScale: relaxedTextWidth(tight), lineHeight: limits.leading },
      before,
    );
    return wholeRows(input, relaxed, count) ? relaxed : tight;
  }
}

// A curved balloon can leave one syllable on each side of a diagonal.
// Use a single row only if the two slots do not overlap horizontally and
// the complete ink fits the same contour at the original type size.
function fitSlantedPair(input: Paragraph, size: number, lines: Plan["lines"]) {
  if (lines.length !== 2 || !/^[가-힣]{2}$/u.test(input.text)) return;
  const a = lines[0].slot,
    b = lines[1].slot;
  if (
    !a ||
    !b ||
    a.regionIndex !== b.regionIndex ||
    Math.max(a.inlineOffsetPx, b.inlineOffsetPx) <
      Math.min(
        a.inlineOffsetPx + a.availableWidth,
        b.inlineOffsetPx + b.availableWidth,
      )
  )
    return;
  const limits = measureWordBounds(input, size);
  if (!limits) return;
  const tight = measureCandidate(
    input,
    size,
    { lineHeight: limits.pitch, fontWidthScale: limits.width },
    koreanBreaks(input.text, lines),
  );
  if (wholeRows(input, tight, 2)) return tight;
}

// Only spend height on a complete, shorter layout inside the same contour.
function fitWholeWords(input: Paragraph, size: number, lines: Plan["lines"]) {
  if (lines.length < 3 || size < 25 || !input.text.includes(" ")) return;
  const before = koreanBreaks(input.text, lines);
  if (before.edges || before.punctuation) return;
  const orphan = !before.splits.length;
  if (orphan && before.bare !== 1) return;
  const source = resolveUsableSourceFacePx(
    input.block,
    input.pageSize,
    input.sourceFontFaceFallbackPx,
  );
  if (!source) return;
  const floor = Math.max(24, source * input.scale * (orphan ? 0.9 : 0.96));
  return tryWholeRows(input, size, lines.length, before, floor, orphan);
}

// On a low-resolution page the smallest legible face can still have wide
// syllables. Keep its height and give the tallest ink at least one pixel
// of breathing room before testing the original contour again.
function smallWordSpacing(input: Paragraph, size: number) {
  if (size < 12 || !input.block.bubbleLayout) return;
  const ink = measureRenderedHangulInk(
    input.block,
    input.text,
    size,
    input.fontCatalog,
  );
  if (!ink || ink.medianHeight < 12 || ink.medianWidth < 12) return;
  const m = inkContext(input, size).measureText(input.text);
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const pitch = Math.max(
    input.block.lineHeight,
    Math.ceil((100 * (height + 1)) / size) / 100,
  );
  if (!(height > 0 && pitch <= 1.3)) return;
  return { width: Math.max(0.88, minimumWidth(ink)), pitch };
}

// A mixed word may be split while its sentence-ending punctuation is
// stranded on a different row. Repair both or leave the paragraph alone.
function unbrokenWordBounds(
  input: Paragraph,
  size: number,
  before: ReturnType<typeof koreanBreaks>,
) {
  if (size < 14) {
    if (!before.splits.length || before.punctuation || before.edges) return;
    return smallWordSpacing(input, size);
  }
  if (before.endingMarks && before.punctuation === 1 && before.edges <= 1)
    return measureWordBounds(input, size);
}

function fitUnbrokenReading(
  input: Paragraph,
  size: number,
  lines: Plan["lines"],
) {
  const { text } = input;
  if (
    lines.length < 3 ||
    !text.includes(" ") ||
    (size >= 14 && !/[a-zA-Z0-9]/u.test(text))
  )
    return;
  const before = koreanBreaks(text, lines);
  const bounds = unbrokenWordBounds(input, size, before);
  if (!bounds) return;
  const result = measureCandidate(
    input,
    size,
    { fontWidthScale: bounds.width, lineHeight: bounds.pitch },
    before,
  );
  if (!result || result.lines.length > lines.length - before.punctuation)
    return;
  const after = koreanBreaks(text, result.lines);
  if (
    !after.splits.length &&
    !after.punctuation &&
    !after.edges &&
    fitsRowInk(input, result, result.textContentWidth)
  )
    return result;
}

// Keep both words on their own lines when a long pause originally occupied
// two full cells and splitting the second word would not save a row.
function terminalPauseOffset(input: Paragraph, lines: Plan["lines"]) {
  const { text, block } = input;
  if (
    lines.length !== 3 ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{4,18}(?:\.{6}|……)$/u.test(
      block.sourceText,
    )
  )
    return;
  const end = /^[가-힣]{2,6} [가-힣]{4,8}(\.{6}|……)$/u.exec(text);
  if (!end) return;
  return text.length - end[1].length;
}

function pauseBoundary(input: Paragraph, lines: Plan["lines"]) {
  const { text, block } = input;
  if (
    block.sourceDirection !== "vertical" ||
    block.bboxSpace === "pixels" ||
    (block.bbox.w * input.pageSize.width) / 1000 <
      1.75 * Number(block.sourceFontFacePx)
  )
    return;
  return lines.length === 2
    ? separateDialoguePause(block.sourceText, text)?.offset
    : terminalPauseOffset(input, lines);
}

function pauseRows(input: Paragraph, base: Baseline, lines: Plan["lines"]) {
  if (lines.length > 3) return;
  const offset = pauseBoundary(input, lines);
  const { text } = input;
  if (!offset || !koreanBreaks(text, lines).splits.length) return;
  const keep = new Set<number>();
  for (let i = 1; i < text.length; i++)
    if (i !== offset && text[i - 1] !== " ") keep.add(i);
  const next = keepTogether(input, base, keep);
  if (
    !next ||
    next.lines.length !== lines.length ||
    resolveOutputLineRanges(next.lines, text)[lines.length - 2].end !== offset
  )
    return;
  const result = { ...base, lines: next.lines };
  if (fitsRowInk(input, result)) return result;
}

export function fitKoreanWordRows(input: Paragraph, base: Baseline) {
  const { lines } = base;
  if (!lines || !canAdjust(input)) return;
  if (input.block.bubbleLayout && !singleContour(input)) return;
  const complete = fitUnbrokenReading(input, base.fontSizePx, lines);
  if (complete || !input.block.bubbleLayout) return complete;
  return (
    fitSlantedPair(input, base.fontSizePx, lines) ??
    pauseRows(input, base, lines) ??
    fitQuotes(input, base, lines) ??
    fitWholeWords(input, base.fontSizePx, lines)
  );
}

// A concave balloon can leave a short line centered far to one side of
// both its neighbours. Find a common axis by intersecting the centers each
// row can use. Never widen a slot or move a row into another speaker's area.
function alignedRows(lines: Plan["lines"], size: number) {
  const placed = [];
  let low = -Infinity,
    high = Infinity,
    first = Infinity,
    last = -Infinity;
  const gutter = Math.max(1, size * 0.08);
  for (const line of lines) {
    const { slot, width } = line;
    if (!slot || slot.regionIndex !== 0 || width > slot.availableWidth) return;
    const middle = slot.inlineOffsetPx + slot.availableWidth / 2;
    const travel = Math.min(
      size,
      Math.max(0, (slot.availableWidth - width) / 2 - gutter),
    );
    low = Math.max(low, middle - travel);
    high = Math.min(high, middle + travel);
    if (low > high) return;
    first = Math.min(first, middle);
    last = Math.max(last, middle);
    placed.push({ line, slot, middle });
  }
  if (last - first < size / 2) return;
  // The midpoint minimizes the largest displacement. Trim only the side
  // opposite the displacement so each new slot stays inside the old one.
  const center = Math.max(low, Math.min(high, (first + last) / 2));
  return placed.map(({ line, slot, middle }) => {
    const delta = center - middle;
    return {
      ...line,
      slot: {
        ...slot,
        inlineOffsetPx: slot.inlineOffsetPx + 2 * Math.max(delta, 0),
        availableWidth: slot.availableWidth - 2 * Math.abs(delta),
      },
    };
  });
}

export function centerKoreanRows(input: Paragraph, result: Baseline) {
  const { lines, fontSizePx } = result;
  if (
    !lines ||
    lines.length < 3 ||
    !canAdjust(input) ||
    !singleContour(input) ||
    result.fittedSpacing?.letterSpacing ||
    input.block.rotationDeg ||
    input.block.perspectiveTransform ||
    input.block.warpTransform
  )
    return;
  const aligned = alignedRows(lines, fontSizePx);
  if (aligned && fitsRowInk(input, { lines: aligned, fontSizePx }))
    return { ...result, lines: aligned };
}
