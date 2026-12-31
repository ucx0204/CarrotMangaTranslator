import { tryInkField } from "../runtimeSupport/nativeSound";
import { accentRows, type InkBand as Band } from "./ideogramLetteringAccent";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import {
  difference,
  fraction,
  unpack,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";

export const byte = (x: number) => Math.min(255, Math.max(0, Math.round(x)));

type Axis = "x" | "y";
type Split = {
  axis: Axis;
  boundary: number;
  first: number;
  second: number;
  score: number;
};

// Prefer a boundary supported on both sides. White symbols in the illustration
// can falsely extend the white title into a region with strongly colored ink.
function colorWeights(p: LetteringPalette, axis: Axis) {
  const start = p.frame[axis],
    span = axis === "x" ? p.frame.w : p.frame.h;
  const [left, right] = p.inks;
  const a = new Float64Array(40),
    b = new Float64Array(40);
  let na = 0,
    nb = 0;
  for (const ray of p.samples) {
    const slot = Math.floor((40 * (ray[axis] - start)) / span);
    if (
      difference(ray.color, left.color) < difference(ray.color, right.color)
    ) {
      a[slot] += ray.weight;
      na += ray.weight;
    } else {
      b[slot] += ray.weight;
      nb += ray.weight;
    }
  }
  return { a, b, na, nb, left, right };
}

export function colorBoundary(p: LetteringPalette, axis: Axis) {
  const { a, b, na, nb, left, right } = colorWeights(p, axis);
  if (!na || !nb) return;
  let first = 0,
    second = 0,
    best: Split | undefined;
  for (let i = 0; i < 39; i++) {
    first += a[i] / na;
    second += b[i] / nb;
    const tinted = left.hue === -1 ? second : right.hue === -1 ? first : 0;
    const score =
      Math.abs(first - second) -
      0.18 * Math.abs(first + second - 1) -
      0.52 * Math.min(tinted, 1 - tinted);
    if (score < 0.69 || score <= (best?.score ?? 0)) continue;
    best = {
      axis,
      boundary: (i + 1) / 40,
      score,
      first: first > second ? left.color : right.color,
      second: first > second ? right.color : left.color,
    };
  }
  return best;
}

function snapToWhitespace(projection: Uint32Array, boundary: number) {
  const length = projection.length;
  let best = 0,
    position: number | undefined;
  for (let i = 0; i < length; i++) {
    if (projection[i]) continue;
    const start = i;
    while (i < length && !projection[i]) i++;
    if (start === 0 || i === length) continue;
    const middle = (i + start) / (2 * length);
    const deviation = Math.abs(middle - boundary);
    const score =
      Math.min(0.095, (i - start) / length) + (0.16 - deviation) * 1.15;
    if (deviation > 0.16 || score <= best) continue;
    position = middle;
    best = score;
  }
  return position;
}

function solidBoundary(p: LetteringPalette) {
  if (p.inks.length !== 2 || p.inks.some((ink) => ink.purity < 0.7)) return;
  if (difference(p.inks[0].color, p.inks[1].color) < 80) return;
  // An accent between two runs of the main ink needs both transitions.
  if (p.narrow) return;
  const x = colorBoundary(p, "x"),
    y = colorBoundary(p, "y");
  return (x?.score ?? 0) > (y?.score ?? 0) ? x : y;
}

function splitInks(
  p: LetteringPalette,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
) {
  const best = solidBoundary(p);
  if (!best) return;
  const vertical = best.axis === "y";
  const projection = new Uint32Array(vertical ? f.h : f.w);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i])
      projection[vertical ? Math.floor(i / w) - f.y : (i % w) - f.x] += mask[i];
  }
  const split = snapToWhitespace(projection, best.boundary);
  if (split !== undefined)
    return {
      axis: best.axis,
      source: best.boundary,
      split,
      first: unpack(best.first),
      second: unpack(best.second),
    };
}

// Retain the widest gaps. A small gap between components of one Korean
// syllable must not consume a color change meant for the next syllable.
export function inkBands(projection: Uint32Array, count: number, ratio = 0.4) {
  const bands: Band[] = [];
  for (let i = 0; i < projection.length; i++) {
    if (!projection[i]) continue;
    const start = i;
    while (projection[i]) i++;
    bands.push({ start, end: i, boundary: 1 });
  }
  if (bands.length < count || bands.length > count * 4) return;
  while (bands.length > count) {
    let k = 0,
      smallest = Infinity;
    for (let i = 1; i < bands.length; i++) {
      const gap = bands[i].start - bands[i - 1].end;
      if (gap >= smallest) continue;
      smallest = gap;
      k = i;
    }
    bands[k - 1].end = bands[k].end;
    bands.splice(k, 1);
  }
  const widths = bands.map((b) => b.end - b.start);
  if (Math.min(...widths) < Math.max(...widths) * ratio) return;
  for (let i = 1; i < count; i++)
    bands[i - 1].boundary =
      (bands[i - 1].end + bands[i].start) / (2 * projection.length);
  return bands;
}

function syllableInk(
  p: LetteringPalette,
  frame: InkFrame,
  col: Band,
  row: Band,
) {
  const xScale = p.frame.w / frame.w,
    yScale = p.frame.h / frame.h;
  const w = (col.end - col.start) * xScale,
    h = (row.end - row.start) * yScale;
  const x = p.frame.x + col.start * xScale + w / 2,
    y = p.frame.y + row.start * yScale + h / 2;
  const votes: { color: number; total: number; rgb: number[] }[] = [];
  for (const s of p.samples) {
    const d = ((s.x - x) / w) ** 2 + ((s.y - y) / h) ** 2;
    const weight = s.weight / (1 + 2 * d) ** 3;
    let group = votes.find((v) => difference(v.color, s.color) < 46);
    if (!group) {
      group = { color: s.color, total: 0, rgb: [0, 0, 0] };
      votes.push(group);
    }
    group.total += weight;
    for (let i = 0; i < 3; i++)
      group.rgb[i] += weight * ((s.color >> (16 - 8 * i)) & 255);
  }
  const first = votes.sort((a, b) => b.total - a.total)[0];
  const rgb = first.rgb.map((v) => Math.round(v / first.total));
  return { right: col.boundary, rgb };
}

// A multi-line title can have a different sequence of solid inks on every
// row. Preserve the continuous color field for gradients or uncertain gaps.
function titleLines(p: LetteringPalette, layout: LetteringLayout) {
  if (layout.vertical && p.accent)
    return Array.from(layout.text.replaceAll(" ", ""));
  if (layout.vertical || !layout.text.includes("\n") || p.inks.length < 2)
    return;
  if (
    p.inks.some((i) => i.purity < 0.6) ||
    difference(p.inks[0].color, p.inks[1].color) < 80
  )
    return;
  const lines = layout.text.split("\n").map((s) => s.replace(/\s+/g, ""));
  if (lines.length > 6 || lines.some((s) => !/^[가-힣]{2,16}$/.test(s))) return;
  return lines;
}

function titleColors(
  p: LetteringPalette,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  layout: LetteringLayout,
) {
  const lines = titleLines(p, layout);
  if (!lines) return;
  const rows = new Uint32Array(f.h);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] >= 64) rows[Math.floor(i / w) - f.y]++;
  const bands = inkBands(rows, lines.length);
  if (!bands) return;
  if (p.accent) return accentRows(p.accent, bands, f.h);
  const colors = [];
  for (const [index, row] of bands.entries()) {
    const cols = new Uint32Array(f.w);
    for (let y = row.start; y < row.end; y++) {
      const offset = (y + f.y) * w + f.x;
      for (let x = 0; x < f.w; x++) cols[x] += Number(mask[offset + x] >= 64);
    }
    const cells = inkBands(cols, lines[index].length);
    if (!cells) return;
    colors.push({
      bottom: row.boundary,
      cells: cells.map((c) => syllableInk(p, f, c, row)),
    });
  }
  return colors;
}

// Compute a small color field over normalized positions. A cell carries only
// averaged fill and surround colors, never a piece of the original character.
type ColorSample = Pick<
  InkSample,
  "weight" | "x" | "y" | "color" | "flank" | "opposite"
>;
function averageCell(
  samples: ColorSample[],
  dst: Uint8Array,
  at: number,
  x: number,
  y: number,
  unit: number,
) {
  let best = 0,
    dominant = 0;
  const radius = unit * unit;
  for (const p of samples) {
    const d = ((p.x - x) ** 2 + (p.y - y) ** 2) / radius;
    const weight = p.weight / (1 + d * 0.47) ** 2;
    if (weight > best) {
      best = weight;
      dominant = p.color;
    }
  }
  let sum = 0;
  const totals = new Float64Array(6);
  for (const p of samples) {
    const d = ((p.x - x) ** 2 + (p.y - y) ** 2) / radius;
    const distance = difference(dominant, p.color);
    const weight =
      (p.weight * (distance > 75 ? 0.01 : 1)) / (1 + d * 0.55) ** 2;
    sum += weight;
    for (let k = 0; k < 3; k++) {
      const shift = 16 - 8 * k;
      totals[k] += weight * ((p.color >> shift) & 255);
      totals[k + 3] +=
        weight *
        0.5 *
        (((p.flank >> shift) & 255) + ((p.opposite >> shift) & 255));
    }
  }
  for (let k = 0; k < 6; k++) dst[at + k] = Math.round(totals[k] / sum);
}

export function letteringColorField(samples: ColorSample[], f: InkFrame) {
  const unit = Math.max(5, Math.min(f.w, f.h) / 13, Math.max(f.w, f.h) / 36);
  const nx = Math.ceil(f.w / unit),
    ny = Math.ceil(f.h / unit);
  const values = new Uint8Array(6 * (nx + 1) * (ny + 1));
  if (tryInkField(samples, f, nx, unit, values)) return { values, nx, ny };
  for (let y = 0; y <= ny; y++)
    for (let x = 0; x <= nx; x++) {
      const i = 6 * (y * (nx + 1) + x);
      const u = f.x + (f.w * x) / nx,
        v = f.y + (f.h * y) / ny;
      averageCell(samples, values, i, u, v, unit);
    }

  return { values, nx, ny };
}
export function letteringColors(
  p: LetteringPalette,
  mask: Uint8Array,
  w: number,
  frame: InkFrame,
  layout: LetteringLayout,
) {
  const { values, nx, ny } = letteringColorField(p.samples, p.frame);
  const rows = titleColors(p, mask, w, frame, layout);
  return {
    values,
    nx,
    ny,
    rows,
    split: rows ? undefined : splitInks(p, mask, w, frame),
  };
}

// Reuse the cell and interpolation weights for all three ink channels and
// (during compositing) the surrounding color. No allocation inside the scan.
export function interpolateInk(
  p: ReturnType<typeof letteringColors>,
  x: number,
  y: number,
  dst: Float64Array,
) {
  const { values: v, nx, ny, split, rows } = p;
  if (rows) {
    let row = 0,
      col = 0;
    while (y >= rows[row].bottom) row++;
    const { cells } = rows[row];
    while (x >= cells[col].right) col++;
    dst.set(cells[col].rgb);
  } else if (split) {
    const u = split.axis === "x" ? x : y;
    dst.set(u < split.split ? split.first : split.second);
  }
  const sx = x * nx,
    sy = y * ny,
    i = Math.floor(sx),
    j = Math.floor(sy);
  const fx = sx - i,
    fy = sy - j,
    at = (i + j * (nx + 1)) * 6,
    stride = (nx + 1) * 6;
  for (let c = split || rows ? 3 : 0; c < dst.length; c++) {
    const a = at + c,
      b = a + stride;
    const upper = v[a] + fx * (v[a + 6] - v[a]);
    const lower = v[b] + fx * (v[b + 6] - v[b]);
    dst[c] = upper + fy * (lower - upper);
  }
}

type InkAxis = {
  start: ReturnType<typeof unpack>;
  direction: number[];
  length2: number;
};

// A pale and a dark print of the same hue share a palette cluster.
// Accept a second shade only when it recurs on many paired stroke edges.
function accent(p: LetteringPalette) {
  const [main, second] = p.inks;
  if (second) return unpack(second.color);
  const sum = [0, 0, 0];
  let count = 0;
  for (const s of p.samples) {
    if (difference(main.color, s.color) < 60) continue;
    for (let j = 0; j < 3; j++) sum[j] += (s.color >> (16 - 8 * j)) & 255;
    count++;
  }
  if (count >= p.samples.length * 0.12)
    return sum.map((value) => value / count);
}

function position(axis: InkAxis, rgb: ArrayLike<number>) {
  let t = 0;
  for (let j = 0; j < 3; j++) t += (rgb[j] - axis.start[j]) * axis.direction[j];
  return t / axis.length2;
}

// A smooth gradient must not be sharpened into a pair of discrete colors.
export function twoInks(p: LetteringPalette) {
  const other = accent(p);
  if (!other) return;
  const start = unpack(p.inks[0].color);
  const direction = other.map((v, j) => v - start[j]);
  const length2 = direction.reduce((n, v) => n + v * v, 0);
  if (length2 < 75 * 75) return;
  const axis = { start, direction, length2 };
  const span = Math.max(...p.inks.map((ink) => ink.width));
  const pigment = [
      [0, 0, 0],
      [0, 0, 0],
    ],
    count = [0, 0];
  let first = 0,
    last = 0;
  for (const s of p.samples) {
    const rgb = unpack(s.color),
      t = position(axis, rgb);
    const side = Number(t > 0.5);
    if (s.width >= span && Math.abs(t - side) <= 0.45) {
      for (let j = 0; j < 3; j++) pigment[side][j] += rgb[j];
      count[side]++;
    }
    if (Math.abs(t) <= 0.2) first++;
    if (Math.abs(t - 1) <= 0.2) last++;
  }
  const n = p.samples.length;
  if (
    Math.min(first, last) < n * 0.06 ||
    first + last < n * 0.8 ||
    Math.min(...count) < 24
  )
    return;
  const tones = pigment.map((sum, i) => sum.map((v) => v / count[i]));
  return { tones, mix: (rgb: Float64Array) => fraction(position(axis, rgb)) };
}

export function followsSource(p: LetteringPalette, layout: LetteringLayout) {
  if (p.narrow || p.interior || p.inks.length > 2 || p.samples.length < 96)
    return false;
  if (p.inks.some((g) => g.hue < 0 || g.light || g.rim < 0.82)) return false;
  if (layout.title) return true;
  const requested = layout.sampledInk;
  if (requested === undefined) return false;
  let matched = 0;
  for (const ray of p.samples)
    if (difference(ray.color, requested) <= 16) matched++;
  return matched >= p.samples.length * 0.1;
}
