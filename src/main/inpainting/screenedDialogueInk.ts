import type { PixelRect } from "./maskGeometry";
import { measurePaperInk } from "./flatDialoguePaper";

type Component = ReturnType<typeof measurePaperInk>["parts"][number];
export type ScreenReading = {
  bounds: PixelRect;
  gray: Uint8Array;
  prediction: Uint8Array;
  text: Uint8Array;
  print: Uint8Array;
  allowed: Uint8Array;
};

function index(w: number, r: PixelRect, i: number) {
  return (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
}

function sample(
  s: ScreenReading,
  { rect, area, data }: Component,
  ink: Uint8Array,
) {
  let hits = 0,
    black = 0,
    peak = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const p = index(s.bounds.w, rect, i);
    if (!s.print[p]) return;
    ink[p] = 1;
    hits += s.text[p];
    black += Number(s.gray[p] < 150);
    peak = Math.max(peak, s.prediction[p] - s.gray[p]);
  }
  return { rect, area, hits, black, peak, size: Math.max(rect.w, rect.h) };
}

type Mark = NonNullable<ReturnType<typeof sample>>;

function validBody({ hits, rect, area }: Mark, em: number) {
  return (
    hits >= 0.65 * area &&
    area >= 0.02 * em * em &&
    area <= 0.78 * em * em &&
    Math.min(rect.w, rect.h) >= 0.14 * em &&
    Math.max(rect.w, rect.h) <= 1.3 * em &&
    area <= 0.92 * rect.w * rect.h
  );
}

function smallMark({ size, area, black }: Mark, em: number) {
  return (
    size <= 0.49 * em &&
    area <= 0.09 * em * em &&
    area >= 3 &&
    black >= 0.15 * area
  );
}

// Small readings can lose individual characters in the detector. Require a
// narrow row or column with native support, close to the registered print.
function smallReading(marks: Mark[], em: number, area: number) {
  const span = (a: number[]) => Math.max(...a) - Math.min(...a);
  const dx = span(marks.map(({ rect: r }) => r.x + r.w / 2));
  const dy = span(marks.map(({ rect: r }) => r.y + r.h / 2));
  const mass = marks.reduce((sum, mark) => sum + mark.area, 0);
  const hits = marks.reduce((sum, mark) => sum + mark.hits, 0);
  return (
    marks.length >= 4 &&
    Math.min(dx, dy) <= 0.42 * em &&
    Math.max(dx, dy) >= em &&
    hits >= 0.15 * mass &&
    mass <= 0.15 * area
  );
}

function supported(
  s: ScreenReading,
  parts: Component[],
  ink: Uint8Array,
  em: number,
) {
  const small: Mark[] = [];
  let dark = 0,
    hits = 0;
  for (const part of parts) {
    const mark = sample(s, part, ink);
    if (!mark) return;
    dark += mark.area;
    hits += mark.hits;
    if (mark.peak >= 235 || mark.size >= 0.5 * em) {
      if (!validBody(mark, em)) return;
    } else {
      if (!smallMark(mark, em)) return;
      small.push(mark);
    }
  }
  if (dark < 0.06 * ink.length || dark > 0.32 * ink.length || hits < 0.8 * dark)
    return;
  if (small.length && !smallReading(small, em, dark)) return;
  return dark;
}

function bodySize(parts: Component[]) {
  const bodies = parts.filter(
    ({ area, rect }) => area >= 64 && Math.min(rect.w, rect.h) >= 9,
  );
  if (bodies.length < 4) return;
  const sizes = bodies.map(({ rect }) => Math.max(rect.w, rect.h));
  const em = sizes.sort((a, b) => a - b)[sizes.length >> 1];
  if (em >= 12 && em <= 60) return em;
}

/** A dark screen dot alone cannot start a stroke. Use connected original
 * pigment only where some of it lies far below the expected paper level. */
export function screenPrint(s: ScreenReading) {
  const { bounds, gray, prediction } = s;
  const ink = gray.map((v) => Number(v < 190));
  const grid = measurePaperInk(bounds, ink, 1);
  const parts = grid.parts.filter(({ rect, data }) =>
    data.some((on, i) => {
      const p = index(bounds.w, rect, i);
      return on && prediction[p] - gray[p] > 100;
    }),
  );
  if (parts.length < 5 || parts.length > 160) return;
  const em = bodySize(parts);
  if (
    !em ||
    grid.distance(gray.map((v) => Number(v >= 120))).some((v) => v > 0.16 * em)
  )
    return;
  ink.fill(0);
  const dark = supported(s, parts, ink, em);
  if (!dark) return;
  const near = grid.distance(s.text);
  if (ink.some((on, i) => on && near[i] > 0.36 * em)) return;
  return {
    distance: grid.distance(ink),
    radius: Math.min(8, Math.ceil(0.28 * em)),
    dark,
  };
}
