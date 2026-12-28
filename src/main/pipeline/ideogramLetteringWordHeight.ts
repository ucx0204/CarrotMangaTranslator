import { measureSoundRun } from "./ideogramLetteringBrushSpacing";
import { printedGlow } from "./ideogramLetteringEffects";
import { spread } from "./ideogramLetteringWeight";
import type { PNG } from "pngjs";
import { colorBoundary, inkBands } from "./ideogramLetteringColors";
import { drawCell } from "./ideogramLetteringLayout";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { difference, toneAt, unpack } from "./ideogramLetteringEdges";
import { percentile, bounds } from "./ideogramLetteringPixels";

type Ink = LetteringPalette["inks"][number];
type Range = { top: number; bottom: number };
type Size = { levels: Range[]; top: number; bottom: number };
function flanked(src: PNG, start: number, end: number, ink: Ink) {
  return shade(src, start, -1, ink) && shade(src, end, 1, ink);
}
function shade(src: PNG, i: number, sign: number, ink: Ink) {
  for (let n = 1; n <= 4; n++)
    if (difference(toneAt(src.data, i + sign * n), ink.surround) < 86)
      return true;
  return false;
}
// A bright stroke in the title needs both flanks. This avoids counting
// the bright illustration below or behind the word as a descender.
function measure(
  src: PNG,
  p: LetteringPalette,
  color: number,
  lo: number,
  hi: number,
  count: number,
) {
  const ink = p.inks.find((g) => g.color === color);
  if (!ink) return;
  const f = p.frame,
    w = src.width;
  const bins = Array.from({ length: count }, () => new Uint32Array(f.h));
  const hit = (i: number) => difference(toneAt(src.data, i), color) < 24;
  function sampleRow(y: number, ink: Ink) {
    for (let x = 6; x < f.w - 6; x++) {
      const row = (f.y + y) * w + f.x;
      if (!hit(row + x)) continue;
      const start = x;
      while (x < f.w - 6 && hit(row + x)) x++;
      const size = x - start,
        at = (start + x) / 2;
      if (size < 12 || size > 64 || at / f.w < lo || at / f.w >= hi) continue;
      const i = row + Math.floor(at);
      if (!hit(i - 2 * w) || !hit(i + 2 * w)) continue;
      if (!flanked(src, row + start, row + x - 1, ink)) continue;
      const slot = Math.min(
        count - 1,
        Math.floor((count * (at / f.w - lo)) / (hi - lo)),
      );
      bins[slot][y]++;
    }
  }
  for (let y = 2; y < f.h - 2; y++) sampleRow(y, ink);
  const out: Range[] = [];
  for (const b of bins) {
    if (b.reduce((a, k) => a + k) < 64) return;
    out.push({ top: percentile(b, 0.03), bottom: percentile(b, 0.97) });
  }
  return out;
}
// Take the inner extent of each color. Ignore a small tail of stray
// ornaments and highlights crossing the boundary of the actual words.
export function sourceGap(p: LetteringPalette, at: number) {
  const border = colorBoundary(p, "x");
  if (
    !border ||
    border.first !== p.inks[0].color ||
    Math.abs(at - border.boundary) > 0.11
  )
    return;
  const { frame: f } = p;
  const a = new Uint32Array(f.w),
    b = new Uint32Array(f.w);
  for (const s of p.samples) {
    const left =
      difference(s.color, border.first) < difference(s.color, border.second);
    const offset = s.step === 1 ? s.width * 0.5 : 0;
    const x = s.x - f.x + (left ? offset : -offset);
    if (x < 0 || x >= f.w) continue;
    if (left) {
      if (x / f.w < border.boundary + 0.15) a[Math.floor(x)]++;
    } else if (x / f.w > border.boundary - 0.15) b[Math.floor(x)]++;
  }
  return Math.max(0, (percentile(b, 0.1) - percentile(a, 0.9)) / f.w);
}
export function titleHeights(
  src: PNG,
  p: LetteringPalette,
  text: string,
): Size | undefined {
  const m = colorBoundary(p, "x");
  if (!m) return;
  const [a, b] = text.split(" ");
  if (!a || !b) return;
  const left = measure(src, p, m.first, 0, m.boundary, a.length);
  const right = measure(src, p, m.second, m.boundary, 1, b.length);
  if (!left || !right) return;
  const levels = [...left, ...right];
  const top = Math.min(...levels.map((g) => g.top)),
    bottom = Math.max(...levels.map((g) => g.bottom));
  const h = bottom - top;
  if (h < p.frame.h * 0.58) return;
  const min = Math.min(...levels.map((g) => g.bottom - g.top));
  if (min < h * 0.52 || min > h * 0.83) return;
  return { levels, top, bottom };
}

export function letterCells(mask: Uint8Array, w: number, count: number) {
  const cols = new Uint32Array(w);
  for (let i = 0; i < mask.length; i++) if (mask[i] > 8) cols[i % w] += mask[i];
  return inkBands(cols, count);
}

export function placeHeight(
  mask: Uint8Array,
  w: number,
  text: string,
  size: Size,
) {
  const h = mask.length / w,
    { levels, top, bottom } = size;
  if (levels.length !== text.length - 1 || bottom <= top) return;
  const cells = letterCells(mask, w, levels.length);
  if (!cells) return;
  const run = bounds(mask, w, h, 8),
    out = new Uint8Array(mask.length);
  const split = text.indexOf(" ");
  // Carry the original height rhythm without changing either word's total
  // width. Every syllable and every word retains its own ink gap.
  for (const [a, b] of [
    [0, split],
    [split, cells.length],
  ]) {
    let weighted = 0,
      total = 0;
    const factors = cells.slice(a, b).map((c, i) => {
      const g = levels[a + i];
      const factor = 1 + ((g.bottom - g.top) / (bottom - top) - 1) * 0.52;
      total += c.end - c.start;
      weighted += factor * (c.end - c.start);
      return factor;
    });
    let offset = 0;
    for (let i = a; i < b; i++) {
      const { start, end } = cells[i],
        g = levels[i],
        box = { x: start, y: run.y, w: end - start, h: run.h };
      const height =
        run.h * (0.1 + (0.9 * (g.bottom - g.top)) / (bottom - top));
      const width = (box.w * factors[i - a] * total) / weighted;
      const x = start + offset + width / 2 - w / 2;
      const y =
        run.y +
        run.h / 2 -
        h / 2 +
        (0.45 * (g.top + g.bottom - top - bottom) * run.h) / (bottom - top);
      drawCell(
        {
          x,
          y,
          width,
          height,
          box,
          ex: width / 2,
          ey: height / 2,
          c: 1,
          s: 0,
          angle: 0,
        },
        mask,
        out,
        w,
        h,
        { x: 1, y: 1 },
      );
      offset += width - box.w;
    }
  }
  return out;
}

// A bright title can place a small final syllable on another colored
// glow. Discard the decorative top margin and require the same hue on
// both sides of many bright strokes before estimating its extent.
function tintedEdge(s: LetteringPalette["samples"][number], ink: Ink) {
  if (difference(s.flank, s.opposite) > 36) return false;
  if (
    Math.min(
      difference(s.flank, ink.surround),
      difference(s.opposite, ink.surround),
    ) < 48
  )
    return false;
  const rgb = unpack(s.flank);
  return Math.max(...rgb) - Math.min(...rgb) >= 75;
}
function tintOf(rays: LetteringPalette["samples"]) {
  const colors = [
    new Uint32Array(256),
    new Uint32Array(256),
    new Uint32Array(256),
  ];
  for (const s of rays) {
    const rgb = unpack(s.flank);
    for (let j = 0; j < 3; j++) colors[j][rgb[j]] += Math.round(s.weight * 255);
  }
  const [r, g, b] = colors.map((h) => percentile(h, 0.5));
  return (r << 16) | (g << 8) | b;
}
function accentProfile(p: LetteringPalette) {
  const {
    frame: f,
    samples,
    inks: [ink],
  } = p;
  const xs = new Uint32Array(f.w),
    ys = new Uint32Array(f.h);
  let vertical = 0,
    horizontal = 0;
  const rays = samples.filter(
    (s) => s.y - f.y >= f.h * 0.3 && tintedEdge(s, ink),
  );
  if (rays.length < 80) return;
  const accent = tintOf(rays);
  for (const s of rays) {
    const x = s.x - f.x,
      y = s.y - f.y;
    if (difference(s.flank, accent) > 30) continue;
    const weight = Math.round(255 * s.weight);
    xs[x] += weight;
    ys[y] += weight;
    if (s.step === 1) vertical++;
    else horizontal++;
  }
  if (
    Math.min(vertical, horizontal) < 18 ||
    vertical + horizontal < Math.max(80, rays.length * 0.68)
  )
    return;
  return accentBounds(xs, ys);
}
function accentBounds(xs: Uint32Array, ys: Uint32Array) {
  const width = xs.length,
    height = ys.length;
  const start = percentile(xs, 0.06),
    span = percentile(xs, 0.94) - start;
  const top = percentile(ys, 0.06),
    bottom = percentile(ys, 0.94);
  if (
    start < width * 0.74 ||
    span < width * 0.06 ||
    start + span < width * 0.89
  )
    return;
  if (
    top < height * 0.54 ||
    bottom < height * 0.8 ||
    bottom - top < height * 0.18
  )
    return;
  return { start, top, bottom };
}
export function lowerAccent(src: PNG, p: LetteringPalette, text: string) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  if (
    !/^[가-힣]{2,} [가-힣]{2,}$/u.test(text) ||
    f.w < 2 * f.h ||
    f.w < 70 * (text.length - 1) ||
    f.h < 150
  )
    return;
  if (
    ink.hue !== -1 ||
    !ink.light ||
    ink.width < 8 ||
    ink.purity < 0.86 ||
    ink.rim < 0.82
  )
    return;
  const a = accentProfile(p);
  if (!a) return;
  const halo = printedGlow(src, p);
  if (!halo) return;
  // Measure the dominant stems away from decorative rules along the
  // frame. An isolated hairline there can dominate a harmonic mean.
  const frame = {
    x: f.x,
    y: f.y + Math.ceil(f.h * 0.06),
    w: a.start - Math.ceil(f.w * 0.02),
    h: Math.floor(f.h * 0.85),
  };
  const scale = (a.bottom - a.top + ink.width) / frame.h;
  const height = Math.min(0.72, Math.max(0.53, scale));
  return { frame, height, halo };
}

// Redistribute existing whitespace without resizing the glyphs or line.
// A pronounced authored gap is required before moving any syllable.
function spaceAccent(mask: Uint8Array, w: number, text: string) {
  const n = text.length - 1,
    cells = letterCells(mask, w, n);
  if (!cells) return;
  const split = text.indexOf(" ");
  const span = cells[n - 1].end - cells[0].start;
  const available = span - cells.reduce((s, c) => s + c.end - c.start, 0);
  const step = available / (n - 2 + 2.5);
  if (step < 3 || cells[split].start - cells[split - 1].end < step * 1.7)
    return;
  const out = new Uint8Array(mask.length);
  let x = cells[0].start;
  for (let i = 0; i < n; i++) {
    const { start, end } = cells[i],
      move = Math.round(x) - start;
    for (let at = start; at < mask.length; at += w)
      out.set(mask.subarray(at, at + end - start), at + move);
    x += end - start + step * (i + 1 === split ? 2.5 : 1);
  }
  return out;
}
export function placeAccent(
  mask: Uint8Array,
  w: number,
  text: string,
  height: number,
  contrast: number,
) {
  const cells = letterCells(mask, w, text.length - 1);
  if (!cells) return;
  const levels = cells.map(() => ({ top: 0, bottom: 1 }));
  levels[levels.length - 1].top = 1 - height;
  const strength = Math.min(0.86, 0.5 * contrast);
  const next = spread(mask, w, [strength, strength], 0, true);
  const lowered = placeHeight(next, w, text, { levels, top: 0, bottom: 1 });
  if (lowered) return spaceAccent(lowered, w, text);
}

// Confirm both scan directions at the trailing ink before fitting its size.
export function terminalInk(p: LetteringPalette) {
  const {
    inks: [ink, tail],
    frame,
  } = p;
  if (p.inks.some((g) => Math.min(...unpack(g.surround)) < 144)) return;
  if (difference(ink.color, tail.color) < 115) return;
  const split = colorBoundary(p, "x");
  if (!split || split.score < 0.9 || split.first !== ink.color) return;
  const end = p.samples.filter(
    (s) =>
      s.x >= frame.x + frame.w * split.boundary &&
      difference(s.color, tail.color) < 40,
  );
  const along = end.filter((s) => s.step === 1).length;
  if (end.length < 80 || Math.min(along, end.length - along) < 20) return;
  const main = measureSoundRun(ink.samples, ink.width),
    last = measureSoundRun(end, tail.width);
  return { main, last, split };
}

// Measure the ending independently of the taller body after pressure.
// Reuse the temporary mask for the unchanged body and the resized ending.
export function resizeSuffix(
  a: Uint8Array,
  w: number,
  edge: number,
  size: { width: number; height: number },
  press: (height: number) => { ink: Uint8Array; out: Uint8Array } | undefined,
) {
  const h = a.length / w,
    run = bounds(a, w, h, 8);
  const printed = press(run.h);
  if (!printed) return;
  const { ink, out } = printed;
  out.fill(0);
  for (let row = 0; row < a.length; row += w)
    out.set(ink.subarray(row + edge, row + w), row + edge);
  const box = bounds(out, w, h, 8);
  const width = size.width * run.h,
    height = size.height * run.h;
  if (
    width > box.w ||
    height > box.h ||
    width < box.w * 0.46 ||
    height < box.h * 0.46
  )
    return;
  for (let row = 0; row < a.length; row += w) {
    out.set(ink.subarray(row, row + edge), row);
    out.fill(0, row + edge, row + w);
  }
  const x = box.x + width / 2 - w / 2,
    y = run.y + run.h / 2 - h / 2;
  drawCell(
    {
      x,
      y,
      width,
      height,
      box,
      ex: width / 2,
      ey: height / 2,
      c: 1,
      s: 0,
      angle: 0,
    },
    ink,
    out,
    w,
    h,
    { x: 1, y: 1 },
  );
  return out;
}
