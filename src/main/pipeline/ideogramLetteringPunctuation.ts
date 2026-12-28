import { resolveEffectiveTextColor } from "../../shared/textOutline";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { PenBox } from "./ideogramLetteringPen";
import { contain, type LetteringLayout } from "./ideogramLetteringPlacement";

type Corner = NonNullable<LetteringLayout["balloon"]>;
type Projection = { x: number; y: number };
type Pair = { head: PenBox; marks: PenBox };
type Run = { start: number; width: number; gap: number; point: boolean };
const points = ".·・⋅∙•";

function symbols(text: string) {
  return text.normalize("NFKC").replaceAll("⋯", "...");
}
export function automaticSoundStyle(block: TranslationBlock) {
  return (
    block.textRole === "sound" &&
    block.autoFitText !== false &&
    (block.autoFitText || block.fontSizeIntent !== "manual") &&
    !block.bubbleLayout &&
    block.bubbleLayoutPaddingRatio === undefined &&
    !block.textBackgroundEnabled &&
    block.textAlign === "center" &&
    resolveEffectiveTextColor(block).toLowerCase() ===
      resolveEffectiveTextColor({})
  );
}

export function automaticPunctuation(block: TranslationBlock) {
  const chars = symbols(block.translatedText);
  return (
    block.renderDirection === "horizontal" &&
    automaticSoundStyle(block) &&
    chars.length > 0 &&
    Array.from(chars).every((c) => points.includes(c) || stem(c))
  );
}

// A long oval can clear a neighbor by translation and still be much
// larger than the observed ink. Refit only displaced automatic marks.
// Leave the previous stem-only path in charge of non-point layouts.
export function punctuationPlacement(
  block: TranslationBlock,
  obstructed: boolean,
) {
  const chars = Array.from(symbols(block.translatedText));
  const single = chars.length === 1 && stem(chars[0]);
  if (!single && !chars.some((c) => points.includes(c))) return;
  if (!chars.every((c) => points.includes(c) || stem(c))) return;
  if (!automaticSoundStyle(block)) return single ? undefined : "keep";
  if (obstructed) return "refit";
}

function stem(c: string) {
  return c === "!" || c === "?";
}

function matchesShape(
  char: string,
  peak: number,
  width: number,
  height: number,
) {
  if (!char || width < 3) return false;
  if (points.includes(char)) return peak >= 0.7 * width && peak <= 1.3 * width;
  return stem(char) && peak >= 0.18 * height;
}

// Count separated template silhouettes, not Unicode code points. A stem
// and its dot share columns, and must stay together when the run tilts.
function glyphs(chars: string, height: number, columns: Uint32Array) {
  const runs: Run[] = [];
  for (let i = 0; i < columns.length;) {
    const start = i;
    let peak = 0;
    while (columns[i]) peak = Math.max(peak, columns[i++]);
    const width = i - start;
    const char = chars[runs.length];
    if (!matchesShape(char, peak, width, height)) return;
    const point = points.includes(char);
    const end = i;
    while (i < columns.length && !columns[i]) i++;
    if (i < columns.length && i - end < 3) return;
    runs.push({ start, width, gap: i - end, point });
  }
  if (runs.length === chars.length) return runs;
}

export function pointSequence(
  layout: LetteringLayout,
  box: InkFrame,
  columns: Uint32Array,
  includeStems = false,
) {
  if (!layout.brush?.auto || layout.brush.ink !== undefined || layout.vertical)
    return;
  const chars = symbols(layout.text);
  if (!includeStems && !Array.from(chars).some((c) => points.includes(c)))
    return;
  const runs = glyphs(chars, box.h, columns);
  if (!runs) return;
  const mixed = runs.some((r) => !r.point);
  return { runs, width: mixed ? compactGaps(runs, box) : box.w, mixed };
}
function compactGaps(runs: Run[], box: InkFrame) {
  let width = box.w;
  // Respect full-width bearings. Only shorten a conspicuous outlier
  // between stems when the other clearances establish a smaller rhythm.
  if (runs.length >= 4) {
    const gaps = runs
      .slice(0, -1)
      .map((r) => r.gap)
      .sort((a, b) => a - b);
    const typical = gaps[Math.floor(gaps.length / 2)];
    for (let i = 0; i < runs.length - 1; i++) {
      const r = runs[i];
      if (
        r.point ||
        runs[i + 1].point ||
        r.gap <= Math.max(2.3 * typical, 0.45 * box.h)
      )
        continue;
      const gap = Math.max(1.7 * typical, 0.6 * r.gap);
      width -= r.gap - gap;
      r.gap = gap;
    }
  }
  return width;
}

type Sequence = NonNullable<ReturnType<typeof pointSequence>>;
export function splitPointTemplate(
  cell: ReturnType<typeof contain>,
  { runs, width }: Sequence,
) {
  const zoom = cell.width / width;
  const pointScale = cell.height / cell.box.h;
  if (width === cell.box.w) return [{ ...cell, pointScale }];
  let left = -width / 2;
  return runs.map((r) => {
    const offset = (left + r.width / 2) * zoom;
    left += r.width + r.gap;
    const w = r.width * zoom;
    const delta = (cell.width - w) / 2;
    return {
      ...cell,
      x: cell.x + offset * cell.c,
      y: cell.y + offset * cell.s,
      width: w,
      ex: cell.ex - delta * cell.c,
      ey: cell.ey - delta * cell.s,
      box: { ...cell.box, x: cell.box.x + r.start, w: r.width },
      pointScale,
    };
  });
}

export function pointTemplate(
  box: InkFrame,
  p: LetteringPalette,
  scale: Projection,
  corner: Corner,
  { head, marks }: Pair,
  sequence: Sequence,
) {
  const f = p.frame;
  const min = Math.min(f.w, f.h),
    pad = min * 0.04;
  const left = corner.left / scale.x - pad,
    bottom = corner.bottom / scale.y + pad;
  const { mixed, width } = sequence;
  const slope = Math.atan2(
    (marks.y - head.y) / scale.y,
    (marks.x - head.x) / scale.x,
  );
  const angle = Math.min(slope, ((mixed ? 14 : 32) * Math.PI) / 180);
  const diameter = Math.min(p.inks[0].width * 5, min * 0.115);
  // Leave enough height under the balloon for both a stem and its
  // detached dot, plus room at the panel edge for the measured outline.
  const cap = mixed
    ? Math.min((marks.h / scale.y) * 0.82, min * 0.3)
    : diameter;
  const height = Math.min(cap, (0.86 * min * box.h) / width);
  const size = { width: (height * width) / box.h, height };
  const cell = contain(f, 0, 0, angle, size, box);
  const { c, s, ex, ey } = cell;
  const maxY = f.h - (mixed ? 2.75 : 2.2) * pad - ey;
  // Keep the rotated top edge below the shoulder. Slide the run left
  // when the lower edge of the crop leaves too little room.
  const limit = left + ((maxY - bottom) * c - cell.height / 2) / s;
  const first = head.x / scale.x;
  const x = Math.min(
    limit,
    f.w - pad - ex,
    (head.x * 0.64 + marks.x * 0.36) / scale.x,
  );
  const y = Math.min(
    maxY,
    Math.max(
      (head.y * 0.64 + marks.y * 0.36) / scale.y,
      ey + pad,
      bottom + (cell.height / 2 + (x - left) * s) / c,
    ),
  );
  if (y < pad + ey || x < pad + ex || x < first || cell.height < 0.75 * box.h)
    return;
  cell.x = x - f.w / 2;
  cell.y = y - f.h / 2;
  return splitPointTemplate(cell, sequence);
}

// Enlarge the original coverage, then narrow the gray fringe to the
// destination pixel scale. A smooth cubic filter avoids a stair-step
// through the broad gray rim of an enlarged low-resolution point.
function cubic(a: number, b: number, c: number, d: number, t: number) {
  const v = 1 - t;
  return (
    (a * v * v * v +
      b * (4 - 6 * t * t + 3 * t * t * t) +
      c * (4 - 6 * v * v + 3 * v * v * v) +
      d * t * t * t) /
    6
  );
}
export function samplePoint(
  mask: Uint8Array,
  w: number,
  x: number,
  y: number,
  zoom: number,
  box: InkFrame,
) {
  const i = Math.floor(x),
    j = Math.floor(y);
  if (
    i < box.x - 1 ||
    j < box.y - 1 ||
    i >= box.x + box.w ||
    j >= box.y + box.h
  )
    return 0;
  const row = (k: number) =>
    cubic(mask[k - 1], mask[k], mask[k + 1], mask[k + 2], x - i);
  const a = w * j + i;
  const alpha = cubic(row(a - w), row(a), row(a + w), row(a + 2 * w), y - j);
  return Math.max(
    0,
    Math.min(255, Math.round(127.5 + (alpha - 127.5) * Math.min(4, zoom))),
  );
}
