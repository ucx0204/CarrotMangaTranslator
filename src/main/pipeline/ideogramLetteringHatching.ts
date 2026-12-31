import { titleIslands } from "./ideogramLetteringNumeralShape";
import { measuredFill } from "../runtimeSupport/nativeScreenInk";
import type { PNG } from "pngjs";
import { byte } from "./ideogramLetteringColors";

type Opening = { x: number; y: number; w: number; h: number };
type Pair = { pitch: number; line: number; center: number };
export type Hatch = {
  vertical: boolean;
  pitch: number;
  line: number;
  checker?: boolean;
  dots?: { angle: number; radius: number };
};

// A thin grid inside outlined ink leaves a row of closed white gaps.
// Demand actual adjacent gaps of equal pitch. Parallel lines on an
// open background do not enclose any of these shapes.
function opening(src: PNG, q: Uint32Array, n: number) {
  const { width: w, height: h, data } = src;
  let light = 0,
    l = w,
    r = 0,
    t = h,
    b = 0;
  for (let i = 0; i < n; i++) {
    const k = q[i],
      x = k % w,
      y = (k - x) / w;
    if (data[4 * k + 1] > 220) light++;
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  }
  if (light < n * 0.54 || n < (r - l + 1) * (b - t + 1) * 0.51) return;
  return { x: l, y: t, w: r - l + 1, h: b - t + 1 };
}
function neighbor(a: Opening, b: Opening): Pair | undefined {
  const gap = b.x - a.x - a.w;
  if (gap < -a.w * 0.15 || gap > a.w * 0.59 || Math.abs(a.w - b.w) > a.w * 0.46)
    return;
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (overlap < Math.min(a.h, b.h) * 0.42) return;
  const pitch = b.x - a.x + (b.w - a.w) * 0.5;
  return { pitch, line: Math.max(1, gap), center: b.x - gap * 0.5 };
}
function repeated(items: Opening[], vertical: boolean): Hatch | undefined {
  const runs = items.filter((a) => a.w >= 5 && a.h >= a.w * 1.28);
  if (runs.length < 7 || runs.length > 120) return;
  const samples: Pair[] = [];
  for (const a of runs)
    for (const b of runs) {
      const pair = neighbor(a, b);
      if (pair) samples.push(pair);
    }
  if (samples.length < 5) return;
  samples.sort((a, b) => a.pitch - b.pitch);
  const mid = samples[Math.floor(samples.length / 2)].pitch;
  const near = samples.filter((s) => Math.abs(s.pitch - mid) < mid * 0.18);
  if (near.length < Math.max(5, samples.length * 0.67)) return;
  const centers = near.map((s) => s.center);
  if (Math.max(...centers) - Math.min(...centers) < mid * 3.5) return;
  const pitch = near.reduce((s, p) => s + p.pitch, 0) / near.length;
  const gaps = near.map((s) => s.line).sort((a, b) => a - b);
  const line = Math.min(
    pitch * 0.24,
    Math.max(pitch * 0.1, gaps[Math.floor(gaps.length / 2)]),
  );
  return { vertical, pitch, line };
}

// A checkerboard has the same shape repeated on a half-offset grid.
// Use its two-step neighbors to measure pitch and the diagonal ones to
// distinguish alternating squares from dots or windows in the art.
function squareCells(openings: Opening[]) {
  const squares = openings.filter(
    (a) => a.w >= 7 && Math.abs(a.w - a.h) < a.w * 0.21,
  );
  if (squares.length < 14 || squares.length > 480) return;
  const sides = squares.map((a) => (a.w + a.h) / 2).sort((a, b) => a - b);
  const side = sides[Math.floor(sides.length / 2)];
  const main = squares.filter(
    (a) => Math.abs(a.w - side) + Math.abs(a.h - side) < side * 0.27,
  );
  if (main.length < Math.max(14, openings.length * 0.49)) return;
  return main;
}
function chequered(openings: Opening[]): Hatch | undefined {
  const main = squareCells(openings);
  if (!main) return;
  const side = main.reduce((s, b) => s + b.w + b.h, 0) / (main.length * 2);
  const pitch: number[] = [];
  let across = 0,
    down = 0,
    diagonal = 0;
  for (const a of main)
    for (const b of main) {
      const x = (b.x - a.x) / side,
        y = (b.y - a.y) / side;
      if (Math.abs(x - 2) < 0.23 && Math.abs(y) < 0.2) {
        pitch.push((b.x - a.x) / 2);
        across++;
      }
      if (Math.abs(y - 2) < 0.23 && Math.abs(x) < 0.2) {
        pitch.push((b.y - a.y) / 2);
        down++;
      }
      if (Math.abs(x - 1) < 0.22 && Math.abs(Math.abs(y) - 1) < 0.22)
        diagonal++;
    }
  if (Math.min(across, down, diagonal / 2) < main.length * 0.21) return;
  return {
    vertical: false,
    checker: true,
    pitch: pitch.reduce((a, b) => a + b, 0) / pitch.length,
    line: side * 0.38,
  };
}

function checkTone(x: number, y: number, step: number) {
  const a = (v: number) => {
    const i = Math.floor(v / step);
    return (
      (i % 2 ? 1 : -1) *
      Math.min(1, 2 * Math.min(v - i * step, (i + 1) * step - v))
    );
  };
  return byte(127.5 * (1 + a(x) * a(y)));
}

type Dot = { cx: number; cy: number; area: number; changed: boolean };
type PairAngle = { length: number; angle: number };
function nearest(points: Dot[], dot: Dot) {
  let length = Infinity,
    angle = 0;
  for (const point of points) {
    if (point === dot) continue;
    const dx = point.cx - dot.cx,
      dy = point.cy - dot.cy;
    const d = Math.hypot(dx, dy);
    if (d >= length) continue;
    length = d;
    angle = Math.atan2(dy, dx);
  }
  return { length, angle };
}

// A square lattice has four equivalent nearest-neighbour directions.
// Averaging their fourth harmonic recovers the tilt even after rotation.
function lattice(gaps: PairAngle[], radius: number) {
  const pitch = gaps.sort((a, b) => a.length - b.length)[
    Math.floor(gaps.length / 2)
  ].length;
  if (pitch < radius * 3.15 || pitch > radius * 8.6) return;
  const close = gaps.filter((p) => Math.abs(p.length - pitch) < pitch * 0.15);
  if (close.length < gaps.length * 0.73) return;
  const c = close.reduce((s, p) => s + Math.cos(p.angle * 4), 0);
  const s = close.reduce((sum, p) => sum + Math.sin(p.angle * 4), 0);
  if (Math.hypot(c, s) < close.length * 0.82) return;
  return {
    angle: Math.atan2(s, c) / 4,
    pitch: close.reduce((a, v) => a + v.length, 0) / close.length,
  };
}
function sparseHatch(mask: Uint8Array, clean: PNG): Hatch | undefined {
  const { width: w, height: h } = clean;
  const max = Math.min(w, h) * 0.105;
  const dots = titleIslands(mask, w, 12).filter(
    (p) =>
      Math.max(p.w, p.h) < max &&
      Math.min(p.w, p.h) >= Math.max(p.w, p.h) * 0.7 &&
      p.indices.length > p.w * p.h * 0.55,
  );
  if (dots.length < 16 || dots.length > 720) return;
  return dotPattern(
    dots.map(({ cx, cy, indices }) => {
      const i = indices[Math.floor(indices.length / 2)];
      return {
        cx,
        cy,
        area: indices.length,
        changed: clean.data[4 * i + 1] > 150,
      };
    }),
  );
}
function dotPattern(dots: Dot[]): Hatch | undefined {
  if (dots.length < 16 || dots.length > 720) return;
  const sizes = dots.map((p) => p.area).sort((a, b) => a - b);
  const area = sizes[Math.floor(sizes.length / 2)];
  const main = dots.filter((p) => Math.abs(p.area - area) < area * 0.38);
  if (
    main.length < Math.max(16, dots.length * 0.72) ||
    main.filter((p) => p.changed).length < main.length * 0.65
  )
    return;
  const radius = Math.sqrt(area / Math.PI);
  const grid = lattice(
    main.map((p) => nearest(main, p)),
    radius,
  );
  if (!grid) return;
  return {
    vertical: false,
    pitch: grid.pitch,
    line: radius * 1.4,
    dots: { angle: grid.angle, radius },
  };
}

// Large, widely separated dots can be individually resolved. Require them
// to be enclosed by a glyph and to disappear in the corresponding erasure.
// A tone printed on the background inside an ordinary counter fails this.
function dottedPaper(src: PNG, clean?: PNG) {
  if (!clean || clean.width !== src.width || clean.height !== src.height)
    return;
  const area = src.width * src.height;
  let mask: Uint8Array | undefined,
    amount = 0;
  return {
    add(q: Uint32Array, n: number) {
      if (n < area * 0.003) return;
      mask ??= new Uint8Array(area).fill(255);
      for (let j = 0; j < n; j++) mask[q[j]] = 0;
      amount += n;
    },
    result: () =>
      mask && amount >= area * 0.047 ? sparseHatch(mask, clean) : undefined,
  };
}

function spacedDots(
  dots: { angle: number; radius: number },
  pitch: number,
  width: number,
  scale: number,
) {
  const c = Math.cos(dots.angle),
    s = Math.sin(dots.angle);
  const delta = (v: number) => v - pitch * Math.round(v / pitch);
  return (i: number) => {
    const x = i % width,
      y = Math.floor(i / width);
    const d = Math.hypot(delta(c * x + s * y), delta(c * y - s * x));
    return byte(255 * (d - dots.radius * scale + 0.5));
  };
}

export function measureHatching(src: PNG, clean?: PNG) {
  const paper = dottedPaper(src, clean);
  const pieces: Opening[] = [];
  let occupied = 0;
  function observe(q: Uint32Array, n: number) {
    paper?.add(q, n);
    const area = src.width * src.height;
    if (n < area * 0.0006 || n > area * 0.045) return;
    const gap = opening(src, q, n);
    if (!gap) return;
    pieces.push(gap);
    occupied += n;
  }
  function result(measured?: {
    dots: Dot[];
    openings: Opening[];
    occupied: number;
  }) {
    const dots = measured ? dotPattern(measured.dots) : paper?.result();
    if (dots) return dots;
    const { openings, occupied: area } = measured ?? {
      openings: pieces,
      occupied,
    };
    if (area < src.width * src.height * 0.026) return;
    const checks = chequered(openings);
    if (checks) return checks;
    const across = repeated(openings, true);
    const down = repeated(
      openings.map(({ x, y, w, h }) => ({ x: y, y: x, w: h, h: w })),
      false,
    );
    if (!across || !down) return across ?? down;
  }
  return { observe, result };
}

// Recreate the pen marks inside the Korean strokes at output resolution.
// Retain the black keyline and feather only the two edges of each rule.
export function hatchFill(
  { vertical, pitch, line, checker, dots }: Hatch,
  width: number,
  scale: number,
) {
  const step = pitch * scale,
    half = (line * scale) / 2;
  const lines = (i: number) => {
    if (checker)
      return checkTone((i % width) + 0.5, Math.floor(i / width) + 0.5, step);
    const v = (vertical ? i % width : Math.floor(i / width)) + 0.5;
    const d = Math.abs(v - Math.round(v / step) * step);
    return byte(255 * (d - half + 0.5));
  };
  return measuredFill(dots ? spacedDots(dots, step, width, scale) : lines, {
    width,
    step,
    half,
    vertical,
    checker,
    dots: dots && { angle: dots.angle, radius: dots.radius * scale },
  });
}
