import { tryLetterEdges } from "../runtimeSupport/nativeLettering";
import type { PNG } from "pngjs";
import { border, percentile, type RGB } from "./ideogramLetteringPixels";

export type InkFrame = { x: number; y: number; w: number; h: number };
export type InkSample = {
  x: number;
  y: number;
  width: number;
  step: number;
  color: number;
  flank: number;
  opposite: number;
  hue: number;
  weight: number;
};

export type InkCluster = {
  hue: number;
  color: number;
  surround: number;
  samples: InkSample[];
  width: number;
  total: number;
  score: number;
  purity: number;
  spread: number;
  rim: number;
  light: boolean;
};

// Packed RGB keeps the two directional scans allocation-free except for accepted strokes.
export function toneAt(p: Uint8Array, i: number) {
  return (p[i * 4] << 16) | (p[i * 4 + 1] << 8) | p[i * 4 + 2];
}
export function unpack(tone: number): RGB {
  return [tone >>> 16, (tone >>> 8) & 255, tone & 255];
}
export function difference(a: number, b: number) {
  return Math.max(
    Math.abs((a >>> 16) - (b >>> 16)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs((a & 255) - (b & 255)),
  );
}
function contrast(p: Uint8Array, i: number, j: number) {
  // Keep the packed RGB comparison's zero for an out-of-frame sample.
  const a = i * 4,
    b = j * 4;
  return Math.max(
    Math.abs((p[a] | 0) - (p[b] | 0)),
    Math.abs((p[a + 1] | 0) - (p[b + 1] | 0)),
    Math.abs((p[a + 2] | 0) - (p[b + 2] | 0)),
  );
}
export function fraction(x: number) {
  return Math.max(0, Math.min(1, x));
}

// Hue has 36 circular bins. Keep achromatic highlights and black separate.
function hue(tone: number) {
  const r = tone >>> 16,
    g = (tone >> 8) & 255,
    b = tone & 255;
  const mx = Math.max(r, g, b),
    mn = Math.min(r, g, b),
    span = mx - mn;
  if (mn >= 200 && mx > 228) return -1;
  if (span < 38) return mx + mn > 425 ? -1 : mx + mn < 115 ? -2 : -3;
  const sector =
    mx === r
      ? (g - b) / span
      : mx === g
        ? 2 + (b - r) / span
        : 4 + (r - g) / span;
  return Math.round(sector * 6 + 36) % 36;
}

function matteColumns(
  w: number,
  top: number,
  bottom: number,
  changed: (i: number) => boolean,
) {
  let left = w,
    right = 0;
  for (let y = top; y < bottom; y++) {
    const row = y * w;
    for (let x = 0; x < left; x++)
      if (changed(row + x)) {
        left = x;
        break;
      }
    for (let x = w - 1; x >= right; x--)
      if (changed(row + x)) {
        right = x + 1;
        break;
      }
  }
  return { left, right };
}

// fitLetteringReference may have centered a crop on a constant matte. The outer
// matte itself cannot tell us whether the original has a uniform background.
function originalFrame({ width: w, height: h, data: p }: PNG) {
  // Stop at the first and last non-matte rows. A full-height silhouette
  // already excludes the centered crop, regardless of its horizontal bounds.
  const full = { x: 0, y: 0, w, h };
  const changed = (i: number) => contrast(p, i, 0) > 5;
  let start = 0,
    end = w * h;
  while (start < end && !changed(start)) start++;
  if (start === end) return full;
  while (end > start && !changed(end - 1)) end--;
  const top = Math.floor(start / w);
  const bottom = Math.ceil(end / w);
  if ((bottom - top) / h >= 0.91) return full;
  const { left, right } = matteColumns(w, top, bottom, changed);
  const centered =
    Math.abs(left + right - w) <= 4 && Math.abs(top + bottom - h) <= 4;
  const span = Math.max((right - left) / w, (bottom - top) / h);
  if (centered && span > 0.85 && span < 0.91)
    return { x: left, y: top, w: right - left, h: bottom - top };
  return full;
}

function artwork(
  { data: p, width: w }: PNG,
  f: InkFrame,
  paper: RGB,
  stride = 2,
) {
  const edge = Math.ceil(Math.min(f.w, f.h) * 0.045);
  const tone = (paper[0] << 16) | (paper[1] << 8) | paper[2];
  const distances = new Uint32Array(256);
  let varied = 0,
    sharp = 0,
    n = 0;
  for (let y = 0; y < f.h; y += stride)
    for (let x = 0; x < f.w; x += stride) {
      if (Math.min(x, y, f.w - 1 - x, f.h - 1 - y) >= edge) continue;
      const i = (y + f.y) * w + x + f.x;
      const delta = difference(toneAt(p, i), tone);
      distances[delta]++;
      n++;
      if (delta >= 32) varied++;
      if (x && y && Math.max(contrast(p, i, i - 1), contrast(p, i, i - w)) > 25)
        sharp++;
    }
  // Exclude flat balloons, regular paper grain, and smoothly varying paper.
  return varied > 0.26 * n && sharp > 0.035 * n
    ? percentile(distances, 0.92)
    : 0;
}

// A figure between two distant syllables can be surrounded by plain paper.
// This is only a second chance to scan. It must also pass the gap test.
function centralTexture(
  { data: p, width: w }: PNG,
  f: InkFrame,
  vertical: boolean,
) {
  const length = vertical ? f.h : f.w;
  const breadth = vertical ? f.w : f.h;
  if (length < 1.4 * breadth) return 0;
  const histogram = new Uint32Array(256);
  let n = 0,
    edges = 0,
    sharp = 0;
  for (let y = 1; y < f.h; y += 2)
    for (let x = 1; x < f.w; x += 2) {
      if (Math.abs((vertical ? y : x) / length - 0.5) > 0.15) continue;
      const i = (y + f.y) * w + f.x + x;
      const delta = Math.max(contrast(p, i, i - 1), contrast(p, i, i - w));
      histogram[delta]++;
      if (delta > 30) edges++;
      if (delta > 85) sharp++;
      n++;
    }
  return edges > n * 0.18 && sharp > n * 0.07 ? percentile(histogram, 0.95) : 0;
}

function agreement(
  p: Uint8Array,
  i: number,
  step: number,
  across: number,
  width: number,
) {
  const a = Math.floor(width * 0.23) * step,
    b = Math.floor(width * 0.31) * step;
  const inner = Math.max(contrast(p, i, i + a), contrast(p, i, i - a));
  const spread = Math.max(contrast(p, i, i + b), contrast(p, i, i - b));
  const tangent = Math.max(
    contrast(p, i, i + across),
    contrast(p, i, i - across),
  );
  return (
    fraction(1 - inner / 65) *
    fraction(1 - spread / 40) *
    fraction(1 - tangent / 32)
  );
}

function sample(
  img: PNG,
  rays: InkSample[],
  start: number,
  width: number,
  step: number,
  scale: number,
) {
  const { width: w, data: p } = img;
  const i = start + Math.floor(width / 2) * step;
  const lo = start - 2 * step,
    hi = start + (width + 2) * step;
  const left = toneAt(p, lo),
    right = toneAt(p, hi),
    color = toneAt(p, i);
  const depth = Math.min(difference(color, left), difference(color, right));
  const split = difference(left, right);
  if (depth <= 60 || split >= depth * 0.85) return;
  const opposite =
    fraction((depth - 1.15 * split) / 90) * fraction((depth - 40) / 92);
  const sharp = Math.min(
    contrast(p, lo, lo + 4 * step),
    contrast(p, hi, hi - 4 * step),
  );
  const flat = agreement(p, i, step, step === 1 ? w : 1, width);
  const support =
    Math.sqrt(Math.min(width / 8, 4)) * fraction((width - 2) / scale);
  const weight =
    opposite *
    flat *
    fraction((sharp - 44) / 115) *
    fraction(1 - split / 110) *
    support;
  if (weight <= 0.075) return;
  rays.push({
    x: i % w,
    y: Math.floor(i / w),
    width,
    step,
    color,
    flank: left,
    opposite: right,
    hue: hue(color),
    weight,
  });
}

// Adjacent strong transitions of opposite color with a coherent plateau between
// them vote for the ink AND its surround. A single strong edge gets no vote.
function scan(img: PNG, f: InkFrame, step: number, result: InkSample[]) {
  const w = img.width;
  const first = f.y * w + f.x;
  const short = Math.min(f.w, f.h);
  const lines = step === 1 ? f.h : f.w,
    len = step === 1 ? f.w : f.h;
  for (let line = 1; line < lines - 1; line++) {
    const base = first + line * (step === 1 ? w : 1);
    scanLine(img, result, base, len, step, short);
    // A dense screen pattern can otherwise dominate both memory and the vote.
    if (result.length > 12000) return false;
  }
  return true;
}

function scanLine(
  img: PNG,
  result: InkSample[],
  base: number,
  len: number,
  step: number,
  short: number,
) {
  const p = img.data;
  let peak = contrast(p, base, base + 2 * step),
    prev = 0,
    last = -1;
  for (let t = 2; t < len - 1; t++) {
    const pos = base + t * step,
      next = contrast(p, pos - step, pos + step);
    if (peak >= 40 && peak >= next && peak > prev) {
      const width = t - 1 - last;
      if (last >= 2 && width >= 3 && width <= short * 0.28)
        sample(
          img,
          result,
          base + last * step,
          width,
          step,
          Math.min(5, 0.03 * short),
        );
      last = t - 1;
    }
    prev = peak;
    peak = next;
  }
}

// Flat margins on pale artwork can be brighter and more colorful than the
// glyphs. Only pay for the full scan when there are darker colored strokes.
function tintedStock({ data, width }: PNG, f: InkFrame, paper: RGB) {
  if (Math.min(...paper) < 170 || Math.max(f.w, f.h) < 2 * Math.min(f.w, f.h))
    return false;
  let colored = 0;
  for (let y = f.y; y < f.y + f.h; y += 4)
    for (let x = f.x; x < f.x + f.w; x += 4) {
      const i = (y * width + x) * 4;
      const hi = Math.max(data[i], data[i + 1], data[i + 2]);
      const lo = Math.min(data[i], data[i + 1], data[i + 2]);
      if (hi < 220 && hi - lo > 55) colored++;
    }
  return colored * 16 > f.w * f.h * 0.022;
}

function outerTexture(
  img: PNG,
  frame: InkFrame,
  paper: RGB,
  subtitle: boolean,
) {
  const original = artwork(img, frame, paper);
  // On thin strips, sampling alternate rows can skip both inner edges.
  // Do not displace an existing artwork or printed-stock reading.
  if (
    original ||
    !subtitle ||
    frame.w < 8 * frame.h ||
    tintedStock(img, frame, paper)
  )
    return { outer: original, resampled: false };
  return { outer: artwork(img, frame, paper, 1), resampled: true };
}
function pairedEdges(img: PNG, frame: InkFrame, samples: InkSample[]) {
  return scan(img, frame, 1, samples) && scan(img, frame, img.width, samples);
}
export function sampleLetteringEdges(
  img: PNG,
  vertical?: boolean,
  subtitle = false,
  cleared = false,
) {
  const native = tryLetterEdges(img, vertical, subtitle, cleared);
  if (native !== undefined) return native ?? undefined;
  return scanEdges(img, vertical, subtitle, cleared);
}

function scanEdges(
  img: PNG,
  vertical: boolean | undefined,
  subtitle: boolean,
  cleared: boolean,
) {
  const frame = originalFrame(img);
  if (Math.min(frame.w, frame.h) < 24) return;
  const { paper } = border(img),
    { outer, resampled } = outerTexture(img, frame, paper, subtitle);
  const noise =
    outer ||
    (vertical === undefined ? 0 : centralTexture(img, frame, vertical));
  // A matching erased image can also prove the ink on uniform stock.
  const evidence = cleared || !!noise || tintedStock(img, frame, paper);
  if (!evidence) return;
  const samples: InkSample[] = [];
  if (!pairedEdges(img, frame, samples)) return;
  if (samples.length >= 48)
    return {
      frame,
      samples,
      paper,
      noise,
      interior: !outer && noise > 0,
      resampled,
    };
}

export type LetteringColumnStyle = {
  aspect: number;
  ink?: number;
  reviewed?: boolean;
};
// On a longer source crop, check the narrower destination against the
// repeated strokes. Never move their coordinates or modify the reference.
export function columnFrame(frame: InkFrame, layout?: LetteringColumnStyle) {
  if (!layout || frame.w * 3 > frame.h) return;
  const target = Math.round(layout.aspect * frame.h);
  if (target < 0.67 * frame.w || target > 1.1 * frame.w) return;
  const w = Math.min(frame.w, target);
  const x = frame.x + Math.round((frame.w - w) / 2);
  return {
    frame: { ...frame, x, w },
    ink: layout.ink,
    ...(layout.reviewed ? { reviewed: true } : {}),
  };
}
// Added paper beside a narrow line dilutes votes by its area. Estimate
// the repeated ink span only with dense paired edges along both axes.
export function columnSpan(f: InkFrame, samples: InkSample[], width: number) {
  if (samples.length < 0.5 * f.h) return;
  const bins = new Uint32Array(f.w);
  let horizontal = 0,
    inside = 0;
  for (const r of samples) {
    if (r.x < f.x || r.x >= f.x + f.w) continue;
    bins[r.x - f.x]++;
    inside++;
    if (r.step === 1) horizontal++;
  }
  if (
    inside < samples.length * 0.95 ||
    Math.min(horizontal, inside - horizontal) < f.h * 0.15
  )
    return;
  return percentile(bins, 0.9) - percentile(bins, 0.1) + width * 3;
}
