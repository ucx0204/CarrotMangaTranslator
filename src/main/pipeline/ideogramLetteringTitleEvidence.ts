import type { soundGuards } from "./ideogramLetteringNeighbors";
import {
  tryTitleLines,
  tryTitleTracks,
} from "../runtimeSupport/nativeTitleEvidence";
import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import type { RGB } from "./ideogramLetteringPixels";
import type { columnSamples } from "./ideogramLetteringTitlePanels";

type Samples = ReturnType<typeof columnSamples>;
type Point = { x: number; y: number; weight: number };
type Band = { start: number; end: number };
export type InkLine = BBox & {
  capacity: number;
  slope: number;
  ink?: RGB;
  light?: boolean;
};
const steps = 180;
const mark = /[\p{P}\p{S}]/u;

// Balance visible syllables instead of UTF-16 length. Prefer a phrase end,
// then a word boundary. A single long word can span multiple lanes.
export function splitTitle(
  text: string,
  lanes: { capacity: number }[],
  penalty = 1.45,
) {
  const glyphs = Array.from(text.replace(/\s/gu, ""));
  const breaks = new Set<number>();
  let k = 0;
  for (const c of text)
    if (/\s/u.test(c)) breaks.add(k);
    else k++;
  let first = 0,
    remaining = lanes.reduce((sum, line) => sum + line.capacity, 0);
  return lanes.map((line, index) => {
    const ideal = first + (line.capacity / remaining) * (glyphs.length - first);
    const last = glyphs.length - (lanes.length - index - 1);
    let end = last,
      score = Infinity;
    for (let i = first + 1; i <= last; i++) {
      const cost =
        Math.abs(i - ideal) +
        (breaks.has(i) ? 0 : penalty) +
        (mark.test(glyphs[i]) ? 4 : 0) -
        (mark.test(glyphs[i - 1]) ? 1.5 : 0);
      if (cost < score) {
        end = i;
        score = cost;
      }
    }
    if (index === lanes.length - 1) end = glyphs.length;
    const group = glyphs
      .slice(first, end)
      .map((c, i) => ({ c, space: i !== 0 && breaks.has(i + first) }));
    first = end;
    remaining -= line.capacity;
    return group;
  });
}

type Size = { width: number; height: number };

// The inference image has a white or paper-colored margin. Map measured
// baselines back to the exact page crop before the exporter scales the layer.
export function letteringReferenceFrame({ width, height }: Size, size: Size) {
  if (width === size.width && height === size.height)
    return { x: 0, y: 0, w: width, h: height };
  const ratio = 0.88 * Math.min(width / size.width, height / size.height);
  const w = Math.max(1, Math.round(size.width * ratio)),
    h = Math.max(1, Math.round(size.height * ratio));
  return {
    x: Math.floor((width - w) / 2),
    y: Math.floor((height - h) / 2),
    w,
    h,
  };
}

export function mapPrintedRows(cells: BBox[], grid: Size, target: Size) {
  const crop = letteringReferenceFrame(grid, target);
  const sx = grid.width / crop.w,
    sy = grid.height / crop.h;
  for (const c of cells) {
    c.w = Math.min(grid.width * 0.98, c.w * sx);
    c.h = Math.min(grid.height * 0.98, c.h * sy);
    c.x = Math.max(0, Math.min(grid.width - c.w, (c.x - crop.x) * sx));
    c.y = Math.max(0, Math.min(grid.height - c.h, (c.y - crop.y) * sy));
  }
}

export function delta(i: number, a: PNG, b: PNG, j = i) {
  const p = a.data,
    q = b.data;
  return Math.max(
    Math.abs(p[i] - q[j]),
    Math.abs(p[i + 1] - q[j + 1]),
    Math.abs(p[i + 2] - q[j + 2]),
  );
}

// Project the stroke centers across the reading direction. Accent colors,
// counters and neighboring illustration pixels must not create extra lines.
function projection(
  points: Point[],
  extent: number,
  offset: number,
  slope: number,
) {
  const bin = (p: Point) =>
    Math.floor(((p.x - (p.y - offset) * slope) * steps) / extent);
  const hist = new Float64Array(steps);
  for (const p of points) {
    const i = bin(p);
    if (i >= 0 && i < steps) hist[i] += p.weight;
  }
  const density = hist.map(
    (v, i) => ((hist[i - 1] ?? 0) + v + (hist[i + 1] ?? 0)) / 3,
  );
  return { bin, density, slope, score: density.reduce((s, v) => s + v * v, 0) };
}

function bands(density: Float64Array) {
  const cut = Math.max(...density) * 0.094;
  const runs: Band[] = [];
  if (!cut) return runs;
  for (let i = 0; i < steps; i++) {
    if (density[i] < cut) continue;
    const start = i;
    while (density[i] >= cut) i++;
    const last = runs.at(-1);
    if (last && start - last.end < 3) last.end = i;
    else runs.push({ start, end: i });
  }
  return runs.filter((b) => b.end - b.start >= 5);
}

export function findStrokes(
  points: Point[],
  vertical: boolean,
  src: Size,
  angle: number,
): InkLine[] {
  const native = tryTitleLines(points, vertical, src, angle);
  if (native) return native;
  const extent = vertical ? src.width : src.height;
  const along = vertical ? src.height : src.width;
  const coords = vertical
    ? points
    : points.map((p) => ({ ...p, x: p.y, y: p.x }));
  let fit = projection(coords, extent, along / 2, 0);
  for (let i = -angle; i <= angle; i++) {
    const next = projection(coords, extent, along / 2, i / 100);
    if (next.score > fit.score) fit = next;
  }
  const spans = bands(fit.density);
  if (vertical) spans.reverse();
  return spans.flatMap(({ start, end }) => {
    const hits = coords
      .filter((p) => fit.bin(p) >= start && fit.bin(p) < end)
      .map((p) => p.y)
      .sort((a, b) => a - b);
    if (hits.length < Math.max(20, points.length * 0.055)) return [];
    const at = (q: number) => hits[Math.floor(hits.length * q)];
    const first = Math.max(0, at(0.02) - along * 0.023);
    const last = Math.min(along, at(0.98) + along * 0.023);
    if (last - first < along * 0.135) return [];
    const center =
      ((start + end) * 0.5 * extent) / steps +
      (last + first - along) * 0.5 * fit.slope;
    const size = Math.min(
      extent * 0.85,
      ((end - start) * extent) / steps + extent * 0.024,
    );
    const line = vertical
      ? { x: center - size / 2, y: first, w: size, h: last - first }
      : { x: first, y: center - size / 2, w: last - first, h: size };
    return [
      { ...line, capacity: (last - first) / Math.sqrt(size), slope: fit.slope },
    ];
  });
}

// Trim to the part of a colored strip that supports the full height of
// the lettering. Its ends may be notched or overlap a different ribbon.
function fitReverse(line: InkLine, clean: PNG) {
  const { width: w } = clean;
  const cy = (x: number) => strokeCenter(line, false, x);
  const mid = Math.floor(line.x + line.w / 2);
  const anchor = 4 * (Math.round(cy(mid)) * w + mid);
  const inside = (x: number) => {
    let covered = 0;
    for (let j = -4; j <= 4; j++) {
      const i = 4 * (Math.round(cy(x) + j * line.h * 0.113) * w + x);
      const diff = delta(i, clean, clean, anchor);
      if (diff < 68) covered++;
    }
    return covered >= 8;
  };
  let left = mid,
    right = mid;
  while (left > 0 && inside(left - 1)) left--;
  while (right < w && inside(right)) right++;
  if (right - left < line.w * 0.7) return line;
  const pad = line.h * 0.12;
  const width = Math.min(line.w, right - left - 2 * pad);
  if (width < line.w * 0.65) return line;
  const x = Math.max(
    left + pad,
    Math.min(right - pad - width, line.x + (line.w - width) / 2),
  );
  return { ...line, x, w: width, y: cy(x + width / 2) - line.h / 2 };
}
// Small reversed captions can sit on colored ribbons under the main rows.
// Measure their location against the erased print, never reprint the ribbon.
function reversedStrokes(src: PNG, clean: PNG, after: number) {
  const native = tryTitleTracks(src, clean, after);
  if (native) return native;
  const p = src.data,
    b = clean.data,
    w = src.width;
  const points: Point[] = [];
  // A light stem can continue below the last measured baseline. Ignore its
  // tail up to the first gap, keeping separate lettering on tinted ribbons.
  const start = Math.ceil(after) * w;
  const attached = new Uint8Array(w);
  for (let i = start - w; i < w * src.height; i++) {
    const k = i * 4,
      x = i % w;
    if (p[k + 1] < 168 || p[k + 1] - b[k + 1] < 70) {
      attached[x] = 0;
      continue;
    }
    if (i < start || attached[x]) {
      attached[x] = 1;
      continue;
    }
    const sat =
      Math.max(b[k], b[k + 1], b[k + 2]) - Math.min(b[k], b[k + 1], b[k + 2]);
    if (sat > 75) points.push({ x, y: Math.floor(i / w), weight: 1 });
  }
  if (points.length < w * 0.3) return [];
  return findStrokes(points, false, src, 30);
}
function reverseLines(src: PNG, clean: PNG, after: number) {
  return reversedStrokes(src, clean, after).map((line) =>
    fitReverse(
      {
        ...line,
        x: line.x + line.w * 0.075,
        w: line.w * 0.85,
        y: line.y + line.h * 0.175,
        h: line.h * 0.65,
        light: true,
        ink: [255, 255, 255] as RGB,
      },
      clean,
    ),
  );
}

function setDominantColor(points: Samples, lines: InkLine[]) {
  const color = points.filter((p) => p.hue >= 0);
  if (color.length < points.length * 0.9) return;
  const mean = color.reduce((s, p) => s + p.weight, 0);
  const ink = [0, 1, 2].map((j) =>
    Math.round(color.reduce((s, p) => s + p.rgb[j] * p.weight, 0) / mean),
  ) as RGB;
  const near = color.filter((p) =>
    p.rgb.every((v, j) => Math.abs(v - ink[j]) < 35),
  );
  if (near.length <= color.length * 0.85) return;
  for (const line of lines) line.ink ??= ink;
}

function reverseCaptions(src: PNG, clean: PNG, lines: InkLine[]) {
  if (lines.length < 2) return;
  const bottom = Math.max(...lines.map((b) => b.y + b.h));
  if (bottom < src.height * 0.82)
    lines.push(...reverseLines(src, clean, bottom));
}
export function printedRows(
  src: PNG,
  clean: PNG | undefined,
  samples: Samples,
  vertical: boolean,
  n: number,
  preselected?: boolean,
) {
  if (!clean || src.width !== clean.width || src.height !== clean.height)
    return;
  const changed = preselected
    ? samples
    : samples.filter((p) => {
        if (p.hue < 0 && p.hue !== -2) return false;
        const i = Math.round(p.y) * src.width + Math.round(p.x);
        return delta(4 * i, src, clean) > 38;
      });
  if (changed.length < Math.max(90, samples.length * 0.09)) return;
  const lines = findStrokes(changed, vertical, src, vertical ? 30 : 0);
  if (!vertical) reverseCaptions(src, clean, lines);
  if (lines.length < 2 || lines.length > Math.min(8, n / 2)) return;
  setDominantColor(changed, lines);
  return { lines, changed };
}

export function strokeCenter(
  line: BBox & { slope?: number },
  vertical: boolean,
  d: number,
) {
  const at = vertical ? line.x + line.w / 2 : line.y + line.h / 2;
  const middle = vertical ? line.y + line.h / 2 : line.x + line.w / 2;
  return at + (line.slope ?? 0) * (d - middle);
}

// The bottom of a balloon can run between two sloping columns. Project
// only the erased dark strokes, so a surviving rim or panel rule cannot
// extend either baseline past its own final punctuation.
function soundStrokes(src: PNG, clean: PNG) {
  const native = tryTitleTracks(src, clean);
  if (native) return native;
  const { width: w, height: h, data } = src;
  const step = Math.max(2, Math.round(Math.min(w, h) / 180));
  const points: Point[] = [];
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) {
      const k = 4 * (y * w + x) + 1;
      if (data[k] < 112 && clean.data[k] - data[k] > 52)
        points.push({ x, y, weight: 1 });
    }
  if (points.length * step * step < w * h * 0.009) return [];
  return findStrokes(points, true, src, 46);
}
function soundTracks(src: PNG, clean: PNG, count: number) {
  const { width: w, height: h } = src;
  const lines = soundStrokes(src, clean).filter(
    (line) => line.w > w * 0.12 && line.h > h * 0.43,
  );
  if (lines.length !== count) return;
  if (lines.some((line) => line.h < line.w)) return;
  return lines;
}

function traceWord(src: PNG, line: InkLine, word: string, maxWidth: number) {
  const mark = word.endsWith("…");
  const pitch = line.h / (word.length - (mark ? 0.38 : 0));
  const unit = Math.min(maxWidth, pitch);
  return Array.from(word, (c, j) => {
    const dot = c === "…";
    const w = dot
      ? unit * 0.58
      : Math.min(maxWidth, pitch * 1.23, Math.max(unit * 0.87, line.w * 1.07));
    const h = dot ? unit * 0.53 : pitch * 0.81;
    const at = line.y + pitch * (j + (dot ? 0.28 : 0.5));
    const center = strokeCenter(line, true, at);
    const x = Math.min(
      src.width - w * 1.15,
      Math.max(w * 0.15, center - w / 2),
    );
    const y = Math.min(src.height - h * 1.09, Math.max(h * 0.09, at - h / 2));
    return { x, y, w, h, angle: dot ? Math.PI / 2 : 0 };
  });
}

export type SpeechGuards = ReturnType<typeof soundGuards>;
// A source can bend around an existing speech bubble. Fit each beat to
// its own free width first. Final alpha still goes through the neighboring
// block protection after generation, including outline and overhang.
export function clearSpeech(
  cells: BBox[],
  src: PNG,
  { frame, boxes }: SpeechGuards,
) {
  const sx = src.width / frame.w,
    sy = src.height / frame.h;
  const pad = Math.min(src.width, src.height) * 0.049;
  for (const cell of cells) {
    let left = pad,
      right = src.width - pad;
    for (const guard of boxes) {
      if (
        cell.y + cell.h + pad < guard.top * sy ||
        cell.y - pad > guard.bottom * sy
      )
        continue;
      const a = guard.left * sx - pad,
        b = guard.right * sx + pad;
      if (cell.x >= b || cell.x + cell.w <= a) continue;
      if (a - left > right - b) right = a;
      else left = b;
    }
    if (right - left < cell.w * 0.67) continue;
    cell.w = Math.min(cell.w, right - left);
    cell.x = Math.min(right - cell.w, Math.max(left, cell.x));
  }
}

export function trackedSoundCells(
  src: PNG,
  clean: PNG | undefined,
  words: string[],
  parallel: boolean,
  guards?: SpeechGuards,
) {
  if (
    !clean ||
    (!parallel &&
      (words.length !== 1 || !/^[가-힣]{2,4}[!?…]?$/u.test(words[0])))
  )
    return;
  const lines = soundTracks(src, clean, words.length);
  if (!lines) return;
  if (!parallel && Math.abs(lines[0].slope) < 0.23 && !words[0].endsWith("…"))
    return;
  const width = trackWidth(src, lines);
  if (width < (src.width * 0.28) / lines.length) return;
  const cells = lines.flatMap((line, i) =>
    traceWord(src, line, words[i], width),
  );
  if (guards?.boxes.length) clearSpeech(cells, src, guards);
  return cells;
}
function trackWidth(src: PNG, lines: InkLine[]) {
  let width = (src.width * 0.77) / lines.length;
  for (let j = 1; j < lines.length; j++) {
    const gap =
      strokeCenter(lines[j - 1], true, src.height / 2) -
      strokeCenter(lines[j], true, src.height / 2);
    width = Math.min(width, gap * 0.78);
  }
  return width;
}
