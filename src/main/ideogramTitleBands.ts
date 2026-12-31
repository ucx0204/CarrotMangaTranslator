import type { BBox } from "../shared/textTypes";
import { tryTitleProjection } from "./runtimeSupport/nativeTitlePrint";

type Span = BBox & { count: number };
type Raster = { width: number; data: Buffer };
export type TitleBand = Span & { plate: boolean; headline: boolean };

// Native pixels are BGRA, while the lettering reference is RGBA. Chroma
// and the projection are invariant to that channel order. All spans below
// are relative to the selected frame, never to the inference canvas.
function titlePigment({ width, data }: Raster, frame: BBox) {
  const { w, h } = frame;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = (frame.y + y) * width + frame.x;
    for (let x = 0; x < w; x++) {
      const k = (row + x) * 4;
      const a = data[k],
        g = data[k + 1],
        b = data[k + 2];
      const high = Math.max(a, g, b);
      if (data[k + 3] === 255 && high > 100 && high - Math.min(a, g, b) >= 27)
        ink[y * w + x] = 1;
    }
  }
  return ink;
}

function projectedBands(ink: Uint8Array, { w, h }: BBox) {
  const spans: Span[] = [];
  const gap = Math.max(2, Math.round(h * 0.006));
  for (let y = 0; y < h; y++) {
    let left = w,
      right = 0,
      count = 0;
    for (let x = 0; x < w; x++) {
      if (!ink[y * w + x]) continue;
      left = Math.min(left, x);
      right = x + 1;
      count++;
    }
    if (count < Math.max(3, w * 0.005)) continue;
    const prev = spans.at(-1);
    if (!prev || y - prev.y - prev.h > gap) {
      spans.push({ x: left, y, w: right - left, h: 1, count });
      continue;
    }
    const start = Math.min(prev.x, left);
    prev.w = Math.max(prev.x + prev.w, right) - start;
    prev.x = start;
    prev.h = y + 1 - prev.y;
    prev.count += count;
  }
  return spans.filter((s) => s.h >= Math.max(5, h * 0.018) && s.w >= w * 0.16);
}

function isFurigana(above: Span | undefined, main: Span) {
  return (
    above &&
    above.h < main.h * 0.21 &&
    main.y - above.y - above.h < main.h * 0.25 &&
    above.count < above.w * above.h * 0.14
  );
}

function classifyBands(spans: Span[], frame: BBox, lines: number) {
  if (spans.length < 2 || spans.length > 9) return;
  const [main, second] = [...spans].sort((a, b) => b.h - a.h);
  if (
    main.h < frame.h * 0.25 ||
    main.h < 1.8 * second.h ||
    main.w < frame.w * 0.5 ||
    main.w < 1.25 * main.h
  )
    return;
  // Sparse furigana immediately over the headline is part of its removal
  // mask. It must not consume a translated row unless explicitly transcribed.
  const above = spans[spans.indexOf(main) - 1];
  const ruby = lines !== spans.length && isFurigana(above, main);
  const rows = spans
    .filter((s) => !ruby || s !== above)
    .map((s) => ({
      ...s,
      plate: s.count >= 0.6 * s.w * s.h,
      headline: s === main,
    }));
  if (rows.length < 2 || (lines > 1 && rows.length !== lines)) return;
  return rows;
}

// A solid stripe through a logo can occupy the same overall area as
// lettering. Look for sustained colour across most of the row, allowing
// an occasional long crossbar, rule or underline.
function solidStripe(ink: Uint8Array, width: number, band: Span) {
  let run = 0;
  for (let y = band.y; y < band.y + band.h; y++) {
    const start = y * width + band.x;
    let marked = 0;
    for (let i = start; i < start + band.w; i++) marked += ink[i];
    run = marked > band.w * 0.78 ? run + 1 : 0;
    if (run > Math.max(4, band.h * 0.14)) return true;
  }
  return false;
}

function confirmedRows(rows: TitleBand[], frame: BBox, ink: Uint8Array) {
  if (rows.filter((r) => r.plate).length > 1) return false;
  return rows.every((r) => {
    const density = r.count / (r.w * r.h);
    if (r.plate) return !r.headline && r.w >= 2.25 * r.h;
    return (
      density >= 0.026 &&
      density < 0.53 &&
      r.w > r.h * 1.2 &&
      r.w >= frame.w * 0.23 &&
      !solidStripe(ink, frame.w, r)
    );
  });
}

function selectBands(ink: Uint8Array, spans: Span[], w: number) {
  const selected = new Uint8Array(ink.length);
  for (const s of spans)
    for (let y = s.y; y < s.y + s.h; y++) {
      const start = y * w + s.x;
      selected.set(ink.subarray(start, start + s.w), start);
    }
  const total = selected.reduce((n, v) => n + v, 0);
  if (total <= ink.length * 0.34 && total >= ink.length * 0.023)
    return selected;
}

function outsideTitleRange({ w, h }: BBox, text: string) {
  return (
    w < 212 ||
    h < 110 ||
    w < h ||
    w * h > 1_800_000 ||
    text.replace(/\s/gu, "").length < 6
  );
}

/** Locate a large coloured title with separately printed smaller lines on
 * monochrome art. A colour illustration, uniform caption or uncertain line
 * count keeps the normal detector and authored layout. */
export function colourTitleBands(image: Raster, frame: BBox, text: string) {
  if (outsideTitleRange(frame, text)) return;
  const native = tryTitleProjection(image, frame);
  if (native === null) return;
  const ink = native?.ink ?? titlePigment(image, frame);
  const spans = native?.spans ?? projectedBands(ink, frame);
  const rows = classifyBands(spans, frame, text.trim().split(/\r?\n/u).length);
  if (!rows || !confirmedRows(rows, frame, ink)) return;
  const selected = native?.ink ?? selectBands(ink, spans, frame.w);
  if (selected) return { ink: selected, rows };
}
