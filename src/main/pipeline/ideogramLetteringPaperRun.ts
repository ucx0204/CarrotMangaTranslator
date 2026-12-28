import type { measurePaperRim } from "./ideogramLetteringPaperRim";
import type { PNG } from "pngjs";
import type { TranslationBlock } from "../../shared/textTypes";
import { estimateLetteringStyle } from "./ideogramLetteringStyle";
import { inkBands } from "./ideogramLetteringColors";
import { contain } from "./ideogramLetteringPlacement";
import { drawCell } from "./ideogramLetteringLayout";
import type { InkFrame } from "./ideogramLetteringEdges";
import { longShadow } from "./ideogramLetteringPaperShadow";

type Axis = { x: number; slope: number; start: number; end: number };
type Band = { count: number; mass: Uint32Array };
type Shape = {
  vertical: boolean;
  axis: Axis;
  rim?: ReturnType<typeof measurePaperRim>;
  display?: ReturnType<typeof longShadow>;
};
type Size = { width: number; height: number };

// Give each slice the same vote. A dense neighboring word at one end
// should not decide the angle of the whole column.
function votes(bands: Band[], x: number, slope: number, ratio: number) {
  let sum = 0,
    covered = 0;
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    if (b.count < 30) continue;
    const at = x + slope * ratio * ((i + 0.5) / bands.length - 0.5);
    let hit = 0;
    for (let j = 0; j < b.mass.length; j++) {
      const d = ((j + 0.5) / b.mass.length - at) / 0.23;
      hit += b.mass[j] * Math.max(0, 1 - d * d);
    }
    const share = hit / b.count;
    sum += share;
    if (share > 0.27) covered++;
  }
  return { sum, covered };
}
function axis(bands: Band[], ratio: number) {
  let best = 0,
    selected: { x: number; slope: number } | undefined;
  for (let j = -12; j <= 12; j++)
    for (let i = 18; i <= 32; i++) {
      const x = i / 50,
        slope = j / 40;
      const { sum, covered } = votes(bands, x, slope, ratio);
      const score = sum - 0.4 * Math.abs(slope) - 0.5 * Math.abs(x - 0.5);
      if (covered >= 7 && score > best) {
        best = score;
        selected = { x, slope };
      }
    }
  if (best >= 5) return selected;
}
// A sampled cross excludes thin panel rules and isolated screen dots.
function darkCross(data: Uint8Array, i: number, w: number, r: number) {
  const dark = (j: number) => data[j * 4] < 80;
  return (
    dark(i) && dark(i - r) && dark(i + r) && dark(i - r * w) && dark(i + r * w)
  );
}
function centralInk(src: PNG) {
  const { width: w, height: h, data } = src;
  const bands: Band[] = Array.from({ length: 12 }, () => ({
    count: 0,
    mass: new Uint32Array(48),
  }));
  const r = Math.max(1, Math.round(h * 0.005));
  const rows = new Uint32Array(h),
    totals = new Uint32Array(h);
  let count = 0;
  for (let y = Math.ceil(h * 0.085); y < 0.915 * h; y++)
    for (let x = Math.ceil(0.15 * w); x < 0.85 * w; x++) {
      const i = y * w + x;
      if (!darkCross(data, i, w, r)) continue;
      const band = bands[Math.floor((12 * y) / h)];
      band.count++;
      band.mass[Math.floor((x * 48) / w)]++;
      count++;
      rows[y]++;
      totals[y] += x;
    }
  if (count < w * h * 0.009 || count > w * h * 0.07) return;
  const line = axis(bands, h / w);
  if (!line) return;
  return extremes(w, rows, totals, count, line);
}
function extremes(
  w: number,
  rows: Uint32Array,
  totals: Uint32Array,
  count: number,
  line: { x: number; slope: number },
) {
  const h = rows.length;
  const slope = Math.abs(line.slope) < 0.06 ? 0 : line.slope;
  let a = 0,
    b = h - 1;
  let n = count * 0.018;
  while (n > 0) n -= rows[a++];
  n = count * 0.018;
  while (n > 0) n -= rows[b--];
  if (b - a < h * 0.58) return;
  return endpoints(w, rows, totals, line.x, slope, a, b);
}
function endpoints(
  w: number,
  rows: Uint32Array,
  totals: Uint32Array,
  mid: number,
  slope: number,
  a: number,
  b: number,
) {
  const h = rows.length;
  let dx = 0,
    weight = 0;
  for (let y = a; y <= b; y++) {
    if (!rows[y] || Math.min(y - a, b - y) > (b - a) * 0.15) continue;
    const center = totals[y] / rows[y] - slope * (y - h * 0.5);
    if (Math.abs(center - w * mid) > w * 0.18) continue;
    dx += center;
    weight++;
  }
  const x =
    slope && weight > 8
      ? (0.48 * dx) / weight + 0.52 * mid * w + (b - a) * slope * 0.081
      : w * 0.458;
  return {
    x,
    slope,
    start: Math.max(0.08 * h, a - (slope && slope < 0.2 ? 16 : 42)),
    end: Math.min(0.92 * h, b + 34),
  };
}
function monochrome(src: PNG) {
  let gray = 0,
    bright = 0;
  const { data: p } = src;
  for (let i = 0; i < p.length; i += 16) {
    const lo = Math.min(p[i], p[i + 1], p[i + 2]);
    if (Math.max(p[i], p[i + 1], p[i + 2]) - lo > 18) gray++;
    if (lo >= 230) bright++;
  }
  return bright > (p.length * 0.62) / 16 && gray < (p.length * 0.002) / 16;
}
function intended(b: TranslationBlock, target: Size) {
  const text = b.translatedText,
    n = text.replaceAll(" ", "").length;
  if (n < 4 || n > 10 || !/^[가-힣]+(?: [가-힣]+)*[?!？！]{0,3}$/u.test(text))
    return;
  if (
    Math.min(target.width, target.height) < 32 ||
    Math.min(target.width, target.height) > 124
  )
    return;
  return direction(b.sourceDirection, text, target.height / target.width);
}
function direction(
  source: TranslationBlock["sourceDirection"],
  text: string,
  ratio: number,
) {
  if (
    source === "vertical" &&
    ratio > 2.17 &&
    ratio < 3.5 &&
    /^[가-힣 ]+[?？!！]?$/u.test(text)
  )
    return "column";
  if (
    source === "horizontal" &&
    ratio < 0.18 &&
    ratio > 0.083 &&
    /^[가-힣 ]+[!！]{1,3}$/u.test(text)
  )
    return "line";
}
function measure(src: PNG, kind: string, target: Size): Shape | undefined {
  if (kind === "column") {
    const axis = centralInk(src);
    if (axis) return { vertical: true, axis };
    return;
  }
  const display = longShadow(src, target);
  if (display)
    return {
      vertical: false,
      axis: { x: 0, slope: 0, start: 0, end: 0 },
      display,
    };
}
export function paperSound(b: TranslationBlock, src: PNG, target: Size) {
  const kind = intended(b, target);
  if (!kind || Math.min(src.width, src.height) < 128 || !monochrome(src))
    return;
  const geometry = measure(src, kind, target);
  if (!geometry) return;
  const style = estimateLetteringStyle(src);
  const { stats: s } = style;
  if (
    !s.clear ||
    s.chroma ||
    s.invert ||
    s.noise > 16 ||
    Math.min(...s.paper) < 232 ||
    Math.max(...style.body) > 35 ||
    s.ink.length !== 1
  )
    return;
  return { ...geometry, style, text: b.translatedText };
}
export type PaperSound = NonNullable<ReturnType<typeof paperSound>>;

function marks(p: Uint32Array, count: number) {
  const ends: { start: number; end: number }[] = [];
  let i = p.length;
  for (let n = 0; n < count; n++) {
    while (i && !p[i - 1]) i--;
    const end = i;
    while (i && p[i - 1]) i--;
    if (!i || end - i < 4) return;
    ends.unshift({ start: i, end });
  }
  return ends;
}
function bands(mask: Uint8Array, w: number, run: PaperSound) {
  const p = new Uint32Array(run.vertical ? mask.length / w : w);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] > 44) p[run.vertical ? Math.floor(i / w) : i % w]++;
  const n = run.text.replaceAll(" ", "").length;
  const tail = marks(
    p,
    run.vertical ? 0 : (run.text.match(/[!！]+$/u)?.[0].length ?? 0),
  );
  if (!tail) return;
  const chars = inkBands(p.subarray(0, tail[0]?.start), n - tail.length);
  if (!chars) return;
  // Reject split syllables or punctuation that the raster did not
  // separate. Only whole, independently bounded glyphs can move.
  const result = [...chars, ...tail];
  if (result.some((b, i) => i > 0 && b.start - result[i - 1].end < 3)) return;
  return result;
}
function tight(mask: Uint8Array, w: number, run: PaperSound) {
  const parts = bands(mask, w, run);
  if (!parts) return;
  const h = mask.length / w;
  return parts.map(({ start, end }) => {
    let l = w,
      r = 0,
      t = h,
      b = 0;
    for (let j = start; j < end; j++)
      for (let a = 0; a < (run.vertical ? w : h); a++) {
        const x = run.vertical ? a : j,
          y = run.vertical ? j : a;
        if (mask[y * w + x] < 40) continue;
        l = Math.min(x, l);
        t = Math.min(y, t);
        r = Math.max(x + 1, r);
        b = Math.max(y + 1, b);
      }
    return { x: l, y: t, w: r - l, h: b - t };
  });
}
function sizes(run: PaperSound, frame: InkFrame, n: number) {
  const spaces = run.text.length - n,
    { axis: a } = run;
  if (run.vertical) {
    const step = (a.end - a.start) / (n + spaces * 0.22 - 0.15);
    const width = Math.min(
      frame.w * 0.58,
      step * (a.slope ? (step > 100 ? 0.821 : 1.109) : 0.923),
    );
    return {
      width,
      height: step * (a.slope ? 0.851 : 0.801),
      gap: step * (a.slope ? 0.149 : 0.199),
      extra: step * 0.22,
      start: a.start,
    };
  }
  const f = run.display;
  if (!f) return;
  const stem = run.text.replace(/[!！]/gu, "").replaceAll(" ", "").length;
  const height = f.h * 0.739,
    width = height * 1.216;
  const occupied = width * (stem + (n - stem) * 0.21);
  const extra = height * 0.32;
  const length = Math.min(
    f.w * 0.85,
    occupied + (n - 1) * height * 0.615 + spaces * extra,
  );
  return {
    width,
    height,
    gap: (length - occupied - spaces * extra) / (n - 1),
    extra,
    start: (f.w - length) / 2,
  };
}
export function paperMask(src: Uint8Array, w: number, run: PaperSound) {
  const boxes = tight(src, w, run);
  if (!boxes) return;
  const frame = { x: 0, y: 0, w, h: src.length / w };
  const size = sizes(run, frame, boxes.length);
  if (!size || size.gap < 4) return;
  const { width, height, gap, extra, start } = size;
  const dst = new Uint8Array(src.length);
  let cursor = start,
    i = 0;
  for (const c of run.text) {
    if (c === " ") {
      cursor += extra;
      continue;
    }
    const box = boxes[i++],
      mark = /[!?！？]/u.test(c);
    const dw = mark ? width * (run.vertical ? 0.65 : 0.21) : width;
    const dy = run.vertical ? cursor + height / 2 - frame.h / 2 : -4;
    const { angle, dx } = advance(run, i, dy, width, w, cursor, dw);
    const cell = contain(
      frame,
      dx,
      dy,
      angle,
      { width: dw, height },
      box,
      0.475,
    );
    drawCell(cell, src, dst, w, frame.h, { x: 1, y: 1 });
    cursor += (run.vertical ? height : dw) + gap;
  }
  return { dst, height };
}

function advance(
  run: PaperSound,
  i: number,
  dy: number,
  width: number,
  w: number,
  cursor: number,
  dw: number,
) {
  const dx = run.vertical
    ? run.axis.x +
      run.axis.slope * dy -
      w / 2 +
      (run.axis.slope === 0 ? (i % 2 ? -0.046 : 0.046) * width : 0)
    : cursor + dw / 2 - w / 2;
  const angle = run.vertical
    ? -Math.atan(0.63 * run.axis.slope) -
      0.132 +
      (run.axis.slope === 0 ? (i % 2 ? 0.027 : -0.04) : 0)
    : -0.048;
  // A descending column occupies less space toward its open side.
  const offset =
    run.vertical && run.axis.slope ? Math.min(0, dy) * 0.4 * run.axis.slope : 0;
  return { dx: dx + offset, angle };
}
