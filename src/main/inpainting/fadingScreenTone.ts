import { repeatScore } from "./qwenDotPrint";

type Input = {
  gray: Uint8Array;
  bank: Uint8Array;
  frame: { w: number; h: number };
};
type Cell = { x: number; l: number; a: number; b: number };
type Tone = [number, number, number];

function periodic(t: Input) {
  const {
    frame: { w, h },
    gray,
    bank,
  } = t;
  const points: number[] = [];
  let sum = 0;
  for (let i = 22 * w; i < (h - 22) * w; i += 5) {
    if (!bank[i]) continue;
    points.push(i);
    sum += gray[i];
  }
  if (points.length < 360) return false;
  const score = (x: number, y: number) =>
    repeatScore(
      { width: w, levels: gray },
      bank,
      points,
      x,
      y,
      sum / points.length,
    );
  const power = Math.min(score(3, 0), score(0, 3));
  return (
    power >= 0.88 &&
    power - Math.max(score(2, 0), score(4, 0), score(0, 2), score(0, 4)) >
      0.27 &&
    Math.max(score(1, 1), score(1, -1)) < power - 0.095
  );
}

// For a near-three-pixel diagonal screen, three consecutive samples give
// the local paper level and the two quadratures of the horizontal wave.
// Keep every fifth cell separate until final validation.
function scan(t: Input) {
  const {
    gray: g,
    bank,
    frame: { w, h },
  } = t;
  const bands: Cell[][] = [],
    test: number[] = [];
  for (let y = 0; y < h; y++) {
    const row: Cell[] = [];
    for (let x = 0; x + 2 < w; x += 3) {
      const i = y * w + x;
      if (!bank[i] || !bank[i + 1] || !bank[i + 2]) continue;
      if ((x / 3 + y) % 5 === 0) {
        test.push(i, i + 1, i + 2);
        continue;
      }
      const l = (g[i] + g[i + 1] + g[i + 2]) / 3;
      row.push({ x, l, a: g[i] - l, b: (g[i + 1] - g[i + 2]) / Math.sqrt(3) });
    }
    bands.push(row);
  }
  return { bands, test: test.filter((i) => i >= 22 * w && i < (h - 22) * w) };
}
function median(z: number[]) {
  return z.sort((a, b) => a - b)[z.length >> 1];
}

function gradient(a: Cell, b: Cell, width: number) {
  const dx = b.x - a.x;
  if (dx < width * 0.37 || dx >= 210 || Math.abs(a.l - b.l) > 8) return;
  if (Math.min(Math.hypot(a.a, a.b), Math.hypot(b.a, b.b)) <= 18) return;
  return Math.atan2(b.b * a.a - b.a * a.b, b.b * a.b + b.a * a.a) / dx;
}
// A small resampling error accumulates a visible phase shift across an
// entire letter. Use both exposed banks to measure that error in radians.
function outerSlopes(row: Cell[], width: number, shifts: number[]) {
  for (const a of row.slice(0, 4))
    for (const b of row.slice(-4)) {
      const d = gradient(a, b, width);
      if (d !== undefined) shifts.push(d);
    }
}
function drift(bands: Cell[][], width: number) {
  const shifts: number[] = [];
  let rows = 0;
  for (const row of bands) {
    const count = shifts.length;
    outerSlopes(row, width, shifts);
    if (shifts.length !== count) rows++;
  }
  if (rows < 36 || shifts.length < 230) return;
  const q = median(shifts);
  if (Math.abs(q) > 0.014) return;
  if (
    shifts.filter((d) => Math.abs(d - q) < 0.004).length >
    0.68 * shifts.length
  )
    return q;
}

function levels(rows: Cell[][], w: number, q: number) {
  const cs = Array.from({ length: w }, (_, x) => Math.cos(x * q));
  const ss = Array.from({ length: w }, (_, x) => Math.sin(x * q));
  return rows.map((row): Tone | undefined => {
    if (row.length < 2) return;
    return [
      median(row.map((c) => c.l)),
      median(row.map(({ a, b, x }) => a * cs[x] + b * ss[x])),
      median(row.map(({ a, b, x }) => b * cs[x] - a * ss[x])),
    ];
  });
}

// Corresponding scan lines recur three rows apart. Use the local
// estimate only if the other rows at that phase support it.
function interpolate(rows: (Tone | undefined)[], y: number) {
  const band: Tone[] = [];
  for (let dy = -12; dy <= 12; dy += 3) {
    const t = rows[y + dy];
    if (t) band.push(t);
  }
  if (band.length < 2) return;
  const row = rows[y];
  return [0, 1, 2].map((k) => {
    const sample = median(band.map((b) => b[k]));
    return row && Math.abs(row[k] - sample) < (k ? 18 : 6)
      ? 0.7 * row[k] + 0.3 * sample
      : sample;
  });
}
function prediction(w: number, rows: Cell[][], q: number) {
  const profiles = levels(rows, w, q),
    luminance: number[] = [];
  const pixels = new Uint8Array(w * rows.length);
  const angle = (x: number) => ((x % 3) * 2 * Math.PI) / 3 - q * (x - (x % 3));
  const cs = Array.from({ length: w }, (_, x) => Math.cos(angle(x)));
  const ss = Array.from({ length: w }, (_, x) => Math.sin(angle(x)));
  for (let y = 0; y < profiles.length; y++) {
    const v = interpolate(profiles, y);
    if (!v) return;
    const [l, a, b] = v;
    luminance.push(l);
    for (let x = 0; x < w; x++)
      pixels[y * w + x] = Math.max(
        0,
        Math.min(255, Math.round(l + a * cs[x] + b * ss[x])),
      );
  }
  return { pixels, luminance };
}

function steadyFade(l: number[]) {
  const a: number[] = [];
  for (let i = 0; i < 12; i++) {
    const y = 21 + Math.round(((l.length - 42) * i) / 12);
    a.push(median(l.slice(y, y + 5)));
  }
  const direction = Math.sign(a[11] - a[0]);
  if (Math.abs(a[11] - a[0]) < 52) return false;
  return a.every((v, i) => {
    if (!i) return true;
    const step = (v - a[i - 1]) * direction;
    return step >= -2 && step < 24;
  });
}

function heldOut(gray: Uint8Array, pixels: Uint8Array, test: number[]) {
  if (test.length < 670) return;
  let total = 0,
    low = 0;
  for (const i of test) {
    const d = Math.abs(gray[i] - pixels[i]);
    total += d;
    if (d <= 20) low++;
  }
  if (total < 11 * test.length && low >= 0.9 * test.length)
    return total / test.length;
}

export function fadingScreenTone(t: Input) {
  if (!periodic(t)) return;
  const { bands, test } = scan(t);
  const q = drift(bands, t.frame.w);
  if (q === undefined) return;
  const fit = prediction(t.frame.w, bands, q);
  if (!fit || !steadyFade(fit.luminance)) return;
  const error = heldOut(t.gray, fit.pixels, test);
  if (error !== undefined) return { pixels: fit.pixels, error };
}
