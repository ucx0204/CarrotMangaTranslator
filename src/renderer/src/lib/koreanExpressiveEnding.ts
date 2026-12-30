import { koreanBreaks } from "./bubbleFontSizeFitting";
import {
  MIN_WIDTH_SCALE,
  measureCandidate,
  measureRejoinedEnding,
  type Baseline,
  type Paragraph,
} from "./koreanSpacingMeasurement";
import { measureRenderedHangulInk } from "./renderedGlyphEvidence";

type Wrapped = Baseline & { lines: NonNullable<Baseline["lines"]> };

// A run of one upright syllable per row uses its last row for the entire
// exclamation, as on the printed page. Do not detach a particle in prose.
function syllableColumn(input: Paragraph, base: Wrapped) {
  const { lines } = base;
  return (
    input.block.sourceDirection === "vertical" &&
    lines.length >= 4 &&
    /^[가-힣][!?！？~〜～]+$/u.test(lines[lines.length - 2].runs[0].text) &&
    lines.slice(0, -2).every((l) => /^[가-힣]$/u.test(l.runs[0].text))
  );
}

function eligible(input: Paragraph, base: Wrapped, marks: string) {
  const { block } = input,
    { lines } = base,
    origin = block.workflowOrigin;
  return (
    lines.length >= 3 &&
    !block.bubbleLayout &&
    !block.renderBbox &&
    !block.italic &&
    origin?.sizeApplied &&
    origin.fontApplied &&
    origin.initialFontSize === block.fontSizePx &&
    /^[!?！？~〜～]+$/u.test(marks) &&
    lines.every((l) => l.runs.length === 1 && !l.slot)
  );
}

function readableWidth(input: Paragraph, size: number, width: number) {
  const { block, text, fontCatalog } = input;
  const ink = measureRenderedHangulInk(block, text, size, fontCatalog);
  return (
    ink &&
    ink.medianHeight >= 18 &&
    ink.medianWidth * width >= Math.max(14, 0.79 * ink.medianHeight)
  );
}

// Try just one same-height fit after ordinary tracking and spacing have
// failed. Keep every earlier row and the final word intact.
export function fitExpressiveEnding(
  input: Paragraph,
  base: Wrapped,
  marks: string,
) {
  const { block, text } = input,
    { lines, fontSizePx: size } = base;
  if (!eligible(input, base, marks)) return;
  if (syllableColumn(input, base))
    return measureRejoinedEnding(input, base, marks, undefined, 1);
  const a = lines[lines.length - 2],
    b = lines[lines.length - 1];
  if (
    !/^[가-힣]{2,}[!?！？~〜～]*$/u.test(a.runs[0].text) ||
    !/^[!?！？~〜～]+$/u.test(b.runs[0].text)
  )
    return;
  const width =
    Math.floor((100 * base.textContentWidth) / (a.width + b.width)) / 100;
  if (!(width >= MIN_WIDTH_SCALE && width < 1)) return;
  if (!readableWidth(input, size, width)) return;
  const fit = measureCandidate(
    input,
    size,
    { lineHeight: block.lineHeight, fontWidthScale: width },
    koreanBreaks(text, lines),
  );
  if (!fit || fit.lines.length !== lines.length - 1) return;
  const prior = lines.slice(0, -1).map((l) => l.runs[0].text);
  prior[prior.length - 1] += b.runs[0].text;
  if (
    fit.lines.every(
      (line, i) => line.runs.length === 1 && line.runs[0].text === prior[i],
    )
  )
    return fit;
}
