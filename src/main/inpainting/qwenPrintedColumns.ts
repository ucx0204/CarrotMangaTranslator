import type { PixelRect } from "./maskGeometry";
import { visitMaskRuns } from "../maskRowRuns";
import { isStandaloneEllipsis } from "./qwenBalloonEllipsis";
import { tryPrintedColumns } from "../runtimeSupport/nativeSourcePaper";
type Component = { rect: PixelRect; area: number };

// Only the size and position matter for column alignment. Avoid a bitmap per mark.
function columnMarks(ink: Uint8Array, w: number, h: number, minimum: number) {
  const marks: Component[] = [];
  visitMaskRuns(ink, w, h, 8, minimum, (_runs, area, rect) =>
    marks.push({ area, rect }),
  );
  return marks;
}
/** A multi-lobed speech balloon can extend beyond the crop, leaving its text
 * without an enclosure label. Independently aligned columns establish that the
 * existing paper measurement may inspect the small reading marks beside them. */
export function hasPrintedText(
  source: Buffer,
  mask: Uint8Array,
  width: number,
  height: number,
) {
  const native = tryPrintedColumns(source, mask, width, height);
  if (native !== undefined) return native;
  const ink = mask.map((v, i) => Number(v && source[4 * i + 1] < 172));
  const parts = columnMarks(ink, width, height, 1);
  if (isStandaloneEllipsis(parts)) return true;
  const glyphs = parts
    .filter((p) => p.area >= 18)
    .map((p) => p.rect)
    .filter(
      ({ w, h }) =>
        w >= 6 && w <= 43 && h >= 8 && h <= 50 && w > 0.35 * h && w < 1.6 * h,
    )
    .sort((a, b) => a.y - b.y);
  if (singleHandwrittenColumn(glyphs) || hasAlignedColumns(glyphs)) return true;
  if (parts.length < 4 || parts.length > 70) return false;
  // The antialiasing of a hand-inked voicing mark can touch its syllable. The
  // solid cores still show the two separate strokes and their original spacing.
  const cores = ink.map((on, i) => Number(on && source[4 * i + 1] < 122));
  return hasDetachedKanaAccent(columnMarks(cores, width, height, 4));
}

function hasDetachedKanaAccent(parts: Component[]) {
  const marks = parts.filter(
    ({ rect: { w, h }, area }) =>
      w >= 2 && h >= 7 && h <= 29 && w < 0.59 * h && area >= 0.43 * w * h,
  );
  const letters = parts.filter(
    ({ rect: { w, h }, area }) => w >= 11 && h >= 14 && area >= 30,
  );
  if (letters.length < 2 || marks.length > 25) return false;
  return marks.some(({ rect: a }) =>
    marks.some(({ rect: b }) => {
      const gap = b.x - a.x - a.w;
      const paired =
        gap >= 0 &&
        gap < a.w &&
        Math.abs(b.y - a.y) <= 0.32 * a.h &&
        Math.abs(b.h - a.h) < 0.38 * a.h;
      if (!paired) return false;
      return letters.some(
        ({ rect: body }) =>
          body.h > 1.6 * a.h &&
          body.x < a.x &&
          Math.abs(body.x + body.w - a.x) < 0.52 * body.w &&
          body.y > a.y - 0.24 * body.h &&
          body.y < a.y + 0.57 * body.h,
      );
    }),
  );
}

function hasAlignedColumns(glyphs: PixelRect[]) {
  if (glyphs.length < 6 || glyphs.length > 240) return false;
  const columns: { center: number; width: number }[] = [];
  for (const letter of glyphs) {
    const center = letter.x + letter.w / 2;
    let previous = -Infinity;
    let count = 0;
    for (const other of glyphs) {
      const y = other.y + other.h / 2;
      if (
        Math.abs(other.x + other.w / 2 - center) >=
          Math.max(2.5, 0.24 * letter.w) ||
        other.h <= 0.52 * letter.h ||
        other.h >= 1.8 * letter.h ||
        y - previous <= 0.68 * letter.h
      )
        continue;
      previous = y;
      count++;
    }
    if (count < 3) continue;
    if (
      columns.some(
        (p) =>
          Math.abs(p.center - center) >
          Math.max(11, 0.78 * (p.width + letter.w)),
      )
    )
      return true;
    columns.push({ center, width: letter.w });
  }
  return false;
}

/** A short, unenclosed aside may also have a single slightly inclined
 * baseline. Every measured letter must agree with its pitch and direction. */
function singleHandwrittenColumn(glyphs: PixelRect[]) {
  if (glyphs.length < 4 || glyphs.length > 20) return false;
  const cy = (p: PixelRect) => p.y + p.h / 2;
  const cx = (p: PixelRect) => p.x + p.w / 2;
  const first = glyphs[0],
    last = glyphs[glyphs.length - 1];
  const height = glyphs.reduce((total, p) => total + p.h, 0) / glyphs.length;
  const extent = cy(last) - cy(first);
  if (extent < 2.65 * height) return false;
  const slope = (cx(last) - cx(first)) / extent;
  if (Math.abs(slope) > 0.26) return false;
  return glyphs.every((p, i) => {
    const step = i ? (cy(p) - cy(glyphs[i - 1])) / height : 1;
    const axis = cx(first) + (cy(p) - cy(first)) * slope;
    return (
      step >= 0.55 &&
      step <= 2.65 &&
      p.h >= 0.52 * height &&
      p.h <= 1.7 * height &&
      Math.abs(cx(p) - axis) <= Math.max(2, 0.29 * p.w)
    );
  });
}
