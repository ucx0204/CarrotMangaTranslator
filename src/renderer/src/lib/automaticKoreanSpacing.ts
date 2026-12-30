import { DEFAULT_BLOCK_FORMAT_DEFAULTS as DEFAULT } from "../../../shared/blockFormat";
import { MIN_READABLE_FONT_SIZE_PX } from "../../../shared/readableTextBox";
import { measureBalancedHorizontalText } from "./blockTextMeasurement";
import { koreanBreaks } from "./bubbleFontSizeFitting";
import { fitExpressiveEnding } from "./koreanExpressiveEnding";
import { centerKoreanRows, fitKoreanWordRows } from "./koreanWordFit";
import { measureRenderedHangulInk } from "./renderedGlyphEvidence";
import {
  measureColumnFit,
  measureRejoinedEnding,
  measureWordBounds,
  relaxedTextWidth,
  MIN_PITCH,
  SLENDER_WIDTH_SCALE,
  canFitSpacing,
  canMeasureReading,
  inkContext,
  minimumPitch,
  measureCandidate,
  minimumWidth,
  improvesInk,
  undersizedInk,
  type Baseline,
  type FittedSpacing,
  type Paragraph,
  type Ink,
} from "./koreanSpacingMeasurement";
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
  const width = relaxedTextWidth(tight);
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

function enlargeSmallInk(input: Paragraph, baseline: Baseline, cap: number) {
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

// Measure actual side bearings, including the ending marks. Wide handwriting
// often has space to spare, but a face with touching strokes must not tighten.
function availableTracking(input: Paragraph, size: number) {
  const context = inkContext(input, size);
  let room = 0.04 * size,
    trailing = Infinity;
  const minimum = Math.max(1.5, size * 0.055);
  for (const c of input.text) {
    if (c === " ") {
      trailing = Infinity;
      continue;
    }
    const bounds = context.measureText(c);
    room = Math.min(room, trailing - bounds.actualBoundingBoxLeft - minimum);
    if (!(room >= 0.01 * size)) return;
    trailing = bounds.width - bounds.actualBoundingBoxRight;
  }
  return -Math.floor((100 * room) / size) / 100;
}

function shareEnding(
  input: Paragraph,
  baseline: Baseline,
  before: ReturnType<typeof koreanBreaks>,
  spacing?: FittedSpacing,
) {
  if (
    !baseline.lines ||
    !before.endingMarks ||
    // An ellipsis may intentionally sit on a pause line. Preserve the
    // speaker's whole word unless the mark is an expressive ending.
    !/[가-힣]{3,}[!?！？~〜～]+$/u.test(input.text)
  )
    return;
  const lines = measureBalancedHorizontalText(
    { ...input.block, ...spacing },
    input.text,
    baseline.fontSizePx,
    baseline.textContentWidth,
    input.fontCatalog,
    baseline.lines,
  );
  if (!lines) return;
  const after = koreanBreaks(input.text, lines);
  if (
    after.punctuation ||
    after.edges > before.edges ||
    after.bare > before.bare ||
    after.single > before.single + 1 ||
    after.broken > before.broken + 1
  )
    return;
  // Do not turn a common Korean particle into a standalone fragment.
  const added = after.splits.filter((i) => !before.splits.includes(i));
  const tail = added.length === 1 ? input.text.slice(added[0]) : "";
  if (!/^(?![이가은는을를도와과만의로에])[가-힣][!?！？~〜～]+$/u.test(tail))
    return;
  return { ...baseline, lines, fittedSpacing: spacing };
}

function endingSpacing(
  input: Paragraph,
  size: number,
  allowBroadFit: boolean,
  spacing?: FittedSpacing,
) {
  const { lineHeight, fontWidthScale: width } = spacing ?? {
    lineHeight: input.block.lineHeight,
    fontWidthScale: 1,
  };
  const tracking = availableTracking(input, size);
  const candidates: FittedSpacing[] = [];
  if (tracking)
    candidates.push({
      lineHeight,
      fontWidthScale: width,
      letterSpacing: tracking,
    });
  const pitch = input.block.bubbleLayout ? minimumPitch(input, size) : null;
  // Only broad, clearly legible syllables can spare extra width to keep an
  // ending mark with its word. The face ratio leaves at least 12px of ink
  // at a 14px height. A preceding size recovery already spent the available
  // width on larger text. Keep its verified fit instead of narrowing twice.
  const ink = spacing
    ? null
    : measureRenderedHangulInk(
        input.block,
        input.text,
        size,
        input.fontCatalog,
      );
  const minimum =
    ink && ink.medianHeight >= 14
      ? minimumWidth(ink, allowBroadFit)
      : SLENDER_WIDTH_SCALE;
  for (
    let percent = Math.floor(width * 100);
    percent >= Math.ceil(100 * minimum);
    percent -= 2
  ) {
    if (percent < width * 100)
      candidates.push({ lineHeight, fontWidthScale: percent / 100 });
    if (pitch && pitch < lineHeight)
      candidates.push({
        lineHeight: pitch,
        fontWidthScale: percent / 100,
        ...(tracking ? { letterSpacing: tracking } : {}),
      });
  }
  return candidates;
}

function attachStrandedMarks(
  input: Paragraph,
  baseline: Baseline,
  spacing?: FittedSpacing,
) {
  const { lines, fontSizePx: size } = baseline;
  if (
    !lines ||
    lines.length < 2 ||
    baseline.overflow ||
    !lines.some((l) => l.runs.every((r) => !/[가-힣]/u.test(r.text)))
  )
    return;
  if (
    !canFitSpacing(input) ||
    !(Number(input.block.sourceFontSizeConfidence) >= 0.5)
  )
    return;
  const before = koreanBreaks(input.text, lines);
  const candidates = endingSpacing(
    input,
    size,
    before.endingMarks && automaticReading(input, baseline),
    spacing,
  );
  for (const candidate of candidates) {
    const result = measureCandidate(input, size, candidate, before);
    if (
      result &&
      result.lines.length <= lines.length &&
      koreanBreaks(input.text, result.lines).punctuation < before.punctuation
    )
      return result;
  }
  return shareEnding(input, baseline, before, spacing);
}

function automaticReading(input: Paragraph, base: Baseline) {
  return Boolean(
    base.lines && base.lines.length >= 2 && canMeasureReading(input, base),
  );
}

function singleColumn(input: Paragraph, base: Baseline) {
  const b = input.block;
  return (
    !b.bubbleLayout &&
    b.renderBbox &&
    b.sourceDirection === "vertical" &&
    b.workflowOrigin?.sizeApplied &&
    !b.italic &&
    b.outlineWidthPx === undefined &&
    (b.outlineWidthScale ?? 1) === 1 &&
    !b.outerOutlineWidthPx &&
    base.lines?.every(
      (l) => l.runs.length === 1 && /^[가-힣]$/u.test(l.runs[0].text.trim()),
    )
  );
}

function recoverColumn(input: Paragraph, base: Baseline, cap: number) {
  if (!base.lines || !singleColumn(input, base)) return;
  const glyphs = input.text.replaceAll(" ", "");
  if (
    glyphs.length < 3 ||
    glyphs.length > 6 ||
    glyphs.length !== base.lines.length
  )
    return;
  const ink = undersizedInk(input, base.fontSizePx);
  if (!ink) return;
  const before = koreanBreaks(input.text, base.lines);
  const upper = Math.floor(
    Math.min(
      cap,
      base.fontSizePx + 16,
      (input.fitInnerHeight - 1) / (0.65 * glyphs.length),
    ),
  );
  let best,
    gain = ink.medianHeight;
  for (let size = upper; size > base.fontSizePx; size--) {
    // Hinting can give the next smaller nominal size a taller ink face.
    if (best && size < best.fontSizePx - 1) break;
    const fit = measureColumnFit(input, size, glyphs, before, ink);
    if (fit && fit.gain > gain) {
      gain = fit.gain;
      best = fit.result;
    }
  }
  return best;
}

// Offer the loaded font a little horizontal room to keep a Korean word
// together. Accept only a strict subset of existing word-internal cuts.
function recoverWords(
  input: Paragraph,
  base: Baseline,
  spacing?: FittedSpacing,
) {
  const { text } = input;
  const { lines, fontSizePx: size } = base;
  if (!lines || !text.includes(" ")) return;
  const before = koreanBreaks(text, lines);
  if (!before.splits.length || before.punctuation || before.edges) return;
  const limits = measureWordBounds(input, size, spacing);
  if (!limits) return;
  const { width, pitch, current, leading } = limits;
  const limit = lines.length;
  function fit(fontWidthScale: number, lineHeight: number) {
    const next = measureCandidate(
      input,
      size,
      { lineHeight, fontWidthScale },
      before,
    );
    if (!next || next.lines.length > limit) return;
    const after = koreanBreaks(text, next.lines);
    if (
      after.splits.length < before.splits.length &&
      after.splits.every((i) => before.splits.includes(i))
    )
      return next;
  }
  const compact = fit(width, pitch);
  if (!compact) return;
  const widest = relaxedTextWidth(compact, current);
  if (widest > width || leading > pitch) {
    const relaxed = fit(widest, leading);
    if (relaxed && relaxed.lines.length <= compact.lines.length) return relaxed;
  }
  return compact;
}

function reuniteEnding(
  input: Paragraph,
  base: Baseline,
  spacing?: FittedSpacing,
) {
  // Check the Korean text apart from its terminal cluster. A paired
  // horizontal line ── is a symbol, unlike paired punctuation such as ——.
  if (!base.lines || base.lines.length < 2 || input.text.length > 128) return;
  const tail = /[.!?…⋯‥。！？~〜～—―─]{2,}$/u.exec(input.text);
  if (
    !tail ||
    !automaticReading({ ...input, text: input.text.slice(0, tail.index) }, base)
  )
    return;
  const wrapped = { ...base, lines: base.lines };
  const expressive = !spacing && fitExpressiveEnding(input, wrapped, tail[0]);
  if (expressive) return expressive;
  return measureRejoinedEnding(input, wrapped, tail[0], spacing);
}

/** Keep source height and caller-selected geometry even when an orphan
 * punctuation row can be reclaimed from the font's own spacing. */
export function resolveAutomaticKoreanSpacing(
  input: Paragraph,
  baseline: Baseline,
  cap: number,
) {
  const larger = enlargeSmallInk(input, baseline, cap);
  const base = larger ?? baseline;
  const spacing = larger?.fittedSpacing;
  const marks =
    attachStrandedMarks(input, base, spacing) ??
    reuniteEnding(input, base, spacing);
  if (marks) return marks;
  if (!automaticReading(input, base)) return larger;
  const fit =
    recoverColumn(input, base, cap) ??
    recoverWords(input, base, spacing) ??
    larger ??
    fitKoreanWordRows(input, base) ??
    null;
  return centerKoreanRows(input, fit ?? base) ?? fit;
}
