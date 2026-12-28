import { confirmedAccent } from "./ideogramLetteringAccent";
import type { PNG } from "pngjs";
import { percentile } from "./ideogramLetteringPixels";
import {
  difference,
  columnFrame,
  type LetteringColumnStyle,
  columnSpan,
  fraction,
  sampleLetteringEdges,
  toneAt,
  unpack,
  type InkCluster,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";

function distance(i: number, j: number) {
  if (i === j) return 0;
  if (i < 0 || j < 0) return 36;
  return Math.min(Math.abs(i - j), 36 - Math.abs(i - j));
}

function dominantHue(votes: Float64Array, minimum = 10) {
  let best = minimum,
    idx = -4;
  for (let i = -3; i < 36; i++) {
    if (!votes[i + 3]) continue;
    let sum = votes[i + 3];
    if (i >= 0)
      for (const shift of [-1, 1, -2, 2])
        sum +=
          votes[3 + ((i + shift + 36) % 36)] *
          (Math.abs(shift) === 1 ? 0.88 : 0.58);
    if (sum > best) {
      best = sum;
      idx = i;
    }
  }
  return idx;
}

function median(samples: InkSample[], key: "color" | "flank") {
  const bins = new Uint32Array(256);
  let rgb = 0;
  for (const bit of [0, 8, 16]) {
    bins.fill(0);
    for (const ray of samples) bins[(ray[key] >> bit) & 255]++;
    rgb |= percentile(bins, 0.5) << bit;
  }
  return rgb;
}

function tint(c: number) {
  return (c >>> 16) + ((c >> 8) & 255) + (c & 255);
}

function occurrence({ width: w, data: p }: PNG, f: InkFrame, color: number) {
  const edge = Math.min(f.w, f.h) * 0.06;
  let area = 0,
    border = 0;
  for (let y = 0; y < f.h; y += 3)
    for (let x = 0; x < f.w; x += 3) {
      if (difference(toneAt(p, (f.y + y) * w + f.x + x), color) > 25) continue;
      area += 9;
      if (Math.min(y, x, f.w - x, f.h - y) < edge) border += 9;
    }
  return { area, boundary: border / Math.max(1, area) };
}

function inkCluster(img: PNG, f: InkFrame, samples: InkSample[], hue: number) {
  const color = median(samples, "color"),
    surround = median(samples, "flank");
  const widths = new Uint32Array(Math.min(f.w, f.h) + 1);
  let total = 0,
    uniform = 0,
    rim = 0,
    spread = 0;
  for (const p of samples) {
    const delta = difference(p.color, color);
    widths[p.width]++;
    total += p.weight;
    if (delta < 15) uniform += p.weight;
    if (delta > 30) spread += p.weight;
    if (difference(p.flank, surround) < 60) rim += p.weight;
  }
  const { area, boundary } = occurrence(img, f, color);
  // Broad flats can be a halo or the gaps between consecutive strokes. Rank
  // by paired edges per unit area and discount colors common along the frame.
  const density = total / (area + 0.015 * f.w * f.h);
  const purity = uniform / total;
  const reliability = (0.5 + 0.5 * purity) * (0.15 + fraction(density / 0.045));
  const score =
    total *
    reliability *
    (1 - 0.8 * fraction(boundary * 4)) *
    (hue === -1 ? 0.83 : hue === -3 ? 0.6 : 1);
  const width = Math.max(3, percentile(widths, 0.5));
  return {
    hue,
    color,
    surround,
    samples,
    width,
    total,
    score,
    purity,
    spread: spread / total,
    rim: rim / total,
    light: tint(color) > tint(surround),
  };
}

function groupInks(img: PNG, frame: InkFrame, samples: InkSample[]) {
  const votes = new Float64Array(39);
  for (const s of samples) votes[s.hue + 3] += s.weight;
  const groups: InkCluster[] = [];
  for (let k = 0; k < 4; k++) {
    const hue = dominantHue(votes);
    if (hue === -4) break;
    const group = samples.filter(
      (p) => votes[p.hue + 3] && distance(p.hue, hue) <= 2,
    );
    for (let j = -3; j < 36; j++) if (distance(j, hue) <= 2) votes[j + 3] = 0;
    groups.push(inkCluster(img, frame, group, hue));
  }
  return groups.sort((a, b) => b.score - a.score);
}

// Avoid exchanging a narrow white keyline and the wider black strokes inside it.
function primary(groups: InkCluster[]) {
  const first = groups[0];
  if (first.hue !== -1 || tint(first.surround) > 165) return first;
  const black = groups.find((g) => g.hue === -2);
  if (
    black &&
    tint(black.surround) > 645 &&
    black.total > first.total * 0.55 &&
    black.width > first.width * 1.22
  )
    return black;
  return first;
}

function complementary(first: InkCluster, next: InkCluster) {
  if (next === first || first.light !== next.light || next.hue === -3)
    return false;
  const delta = difference(first.surround, next.surround);
  if (
    delta > 105 ||
    next.width < first.width * 0.45 ||
    next.width > first.width * 2.75
  )
    return false;
  if (next.total < first.total * 0.077) return false;
  if (next.purity < 0.28 && next.spread > 0.4 && first.hue < 0) return false;
  return next.score >= first.score * 0.055 || accent(first, next, delta);
}

function accent(first: InkCluster, next: InkCluster, delta: number) {
  return (
    next.total > first.total * 0.095 &&
    next.rim > 0.6 &&
    delta < 30 &&
    next.hue >= 0
  );
}

function panelLines(
  { width: w, height: h, data }: PNG,
  frame: InkFrame,
  ink: InkCluster,
) {
  const lengths = new Uint16Array(w + h);
  if (ink.hue !== -2) return lengths;
  for (let y = frame.y; y < frame.y + frame.h; y++)
    for (let x = frame.x; x < frame.x + frame.w; x++) {
      if (difference(toneAt(data, y * w + x), ink.color) >= 25) continue;
      lengths[x]++;
      lengths[y + w]++;
    }
  return lengths;
}

function select(
  samples: InkSample[],
  ink: InkCluster,
  frame: InkFrame,
  lines: Uint16Array,
  width: number,
) {
  for (const p of ink.samples) {
    if (lines[p.x] > 0.82 * frame.h || lines[width + p.y] > 0.82 * frame.w)
      continue;
    const relative = p.width / ink.width;
    p.weight *=
      fraction((relative - 0.16) / 0.55) * fraction((2.5 - relative) / 1.1);
    if (p.weight < 0.06 || difference(p.flank, ink.surround) > 120) continue;
    samples.push(p);
  }
}

function enough(samples: InkSample[], frame: InkFrame) {
  let left = Infinity,
    right = 0,
    top = Infinity,
    bottom = 0,
    vertical = 0;
  for (const p of samples) {
    if (p.step === 1) vertical++;
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return (
    samples.length >= Math.max(40, 0.00065 * frame.w * frame.h) &&
    Math.min(vertical, samples.length - vertical) > 0.06 * samples.length &&
    Math.max((right - left) / frame.w, (bottom - top) / frame.h) > 0.45 &&
    Math.min((right - left) / frame.w, (bottom - top) / frame.h) > 0.12
  );
}

// White gaps in a two-color title form excellent edge pairs themselves.
// Require repeated strokes in both actual inks against the same light paper.
function printedInks(groups: InkCluster[], f: InkFrame, threshold: number) {
  const candidates = groups.filter(
    (g) =>
      g.hue >= 0 &&
      !g.light &&
      tint(g.surround) > 635 &&
      g.rim > 0.83 &&
      g.purity > 0.24 &&
      g.width < Math.min(f.w, f.h) * 0.15 &&
      enough(g.samples, f),
  );
  const first = candidates[0];
  if (!first || first.score < threshold) return;
  const accents = candidates.filter(
    (g) =>
      complementary(first, g) && difference(first.surround, g.surround) < 65,
  );
  if (accents.length) return [first, ...accents];
}
// Lettering in a narrow strip can have more strokes per unit area than
// votes by weight. Check recurrence down the row and across its center.
function repeated(ink: InkCluster, f: InkFrame) {
  const vertical = f.h > f.w;
  const occupied = new Uint8Array(10);
  let central = 0;
  for (const s of ink.samples) {
    const x = (s.x - f.x) / f.w,
      y = (s.y - f.y) / f.h;
    const across = vertical ? x : y;
    if (Math.abs(across - 0.5) > 0.32) continue;
    central++;
    occupied[Math.floor((vertical ? y : x) * 10)] = 1;
  }
  return (
    central > ink.samples.length * 0.9 && occupied.reduce((n, v) => n + v) >= 8
  );
}
type Column = ReturnType<typeof columnFrame>;
function narrowerInk(g: InkCluster, column: Column) {
  if (
    !column ||
    (column.ink !== undefined && difference(g.color, column.ink) > 55) ||
    tint(g.color) <= tint(g.surround) + 210
  )
    return;
  const span = columnSpan(column.frame, g.samples, g.width);
  return span && Math.max(20, 0.00045 * span * column.frame.h);
}
function brightInk(g: InkCluster, f: InkFrame, threshold: number) {
  return (
    g.light &&
    g.purity > 0.52 &&
    g.rim > 0.8 &&
    g.spread < 0.16 &&
    g.width < Math.min(f.w, f.h) * 0.14 &&
    repeated(g, f) &&
    g.score >= threshold * 0.55 &&
    g.total > threshold * 2.35
  );
}

function accentGroup(
  img: PNG,
  frame: InkFrame,
  first: InkCluster,
  samples: InkSample[],
  column: Column,
) {
  if (first.hue !== -1) return;
  const supported = !!narrowerInk(first, column);
  const reviewed = supported && !!column?.reviewed;
  const votes = new Float64Array(39);
  const bright = samples.filter(
    (s) =>
      s.hue >= 0 &&
      tint(s.color) > tint(s.flank) + 210 &&
      difference(s.color, first.color) > 90 &&
      difference(s.flank, first.surround) < 92,
  );
  for (const ray of bright) votes[ray.hue + 3] += ray.weight;
  const hue = dominantHue(votes, reviewed ? 2 : 4);
  if (hue < 0) return;
  const rays = bright.filter((s) => distance(hue, s.hue) <= 2);
  if (rays.length < (reviewed ? 18 : 28)) return;
  const g = inkCluster(img, frame, rays, hue);
  if (difference(g.surround, first.surround) > 86) return;
  if (confirmedAccent(g, first, frame, supported, reviewed)) return g;
}
function subtitleInk(ink: InkCluster, f: InkFrame, threshold: number) {
  return ink.hue === -1 &&
    tint(ink.color) > tint(ink.surround) + 210 &&
    brightInk(ink, f, threshold)
    ? [ink]
    : undefined;
}
function preferNarrow(first: InkCluster, threshold: number, column: Column) {
  return (
    column?.reviewed ||
    first.score < threshold ||
    (first.purity < 0.25 && first.spread > 0.45)
  );
}
function visibleInks(
  img: PNG,
  groups: InkCluster[],
  evidence: NonNullable<ReturnType<typeof sampleLetteringEdges>>,
  column: Column,
) {
  const { frame, samples, noise, resampled } = evidence;
  const threshold = Math.max(20, 0.00045 * frame.w * frame.h);
  if (!noise)
    return { inks: printedInks(groups, frame, threshold), narrow: false };
  const first = primary(groups);
  if (resampled)
    return { inks: subtitleInk(first, frame, threshold), narrow: false };
  const narrow = Math.max(frame.w, frame.h) > Math.min(frame.w, frame.h) * 3;
  if (narrow && preferNarrow(first, threshold, column)) {
    const normal = groups.find((g) => brightInk(g, frame, threshold));
    const bright =
      normal ??
      groups.find((g) => {
        const limit = narrowerInk(g, column);
        return limit && brightInk(g, frame, limit);
      });
    if (bright) {
      const accent = accentGroup(img, frame, bright, samples, column);
      return { inks: accent ? [bright, accent] : [bright], narrow: true };
    }
  }
  const inks =
    first.score < threshold
      ? undefined
      : [first, ...groups.filter((g) => complementary(first, g))];
  return { inks, narrow: false };
}

// The lighter side of an accent can lose edge votes against a pale
// background. Count the two verified colors along the center of the
// column. Retain only the two row histograms, never the source raster.
function reviewedAccent(img: PNG, column: Column, inks: InkCluster[]) {
  if (!column?.reviewed) return;
  const f = column.frame;
  if (inks.length !== 2 || inks[0].hue !== -1 || inks[1].hue < 0) return;
  const [base, accent] = inks;
  const main = new Uint16Array(f.h),
    mark = new Uint16Array(f.h);
  const edge = Math.ceil(f.w * 0.16);
  for (let y = 0; y < f.h; y++)
    for (let x = edge; x < f.w - edge; x++) {
      const c = toneAt(img.data, (y + f.y) * img.width + f.x + x);
      if (difference(c, base.color) <= 28) main[y]++;
      if (difference(c, accent.color) <= 28) mark[y]++;
    }
  return {
    accent: {
      main,
      mark,
      regular: unpack(base.color),
      accent: unpack(accent.color),
    },
  };
}
export function measureLetteringPalette(
  img: PNG,
  vertical?: boolean,
  layout?: LetteringColumnStyle,
  subtitle = false,
) {
  const evidence = sampleLetteringEdges(img, vertical, subtitle);
  if (!evidence) return;
  const { frame, paper, noise, interior } = evidence;
  const groups = groupInks(img, frame, evidence.samples);
  if (!groups.length) return;
  const column = columnFrame(frame, layout);
  const { inks, narrow } = visibleInks(img, groups, evidence, column);
  if (!inks) return;
  const first = inks[0];
  const lines = panelLines(img, frame, first),
    samples: InkSample[] = [];
  for (const ink of inks) select(samples, ink, frame, lines, img.width);
  if (!enough(samples, frame)) return;
  const fit =
    narrow && column && narrowerInk(first, column) ? column.frame : undefined;
  const colors = {
    paper,
    noise,
    inks,
    interior,
    narrow,
    ...reviewedAccent(img, column, inks),
  };
  if (!fit || fit.w === frame.w) return { frame, samples, ...colors };
  const inner = samples.filter((s) => s.x >= fit.x && s.x < fit.x + fit.w);
  return { frame: fit, samples: inner, ...colors };
}
export type LetteringPalette = NonNullable<
  ReturnType<typeof measureLetteringPalette>
>;
