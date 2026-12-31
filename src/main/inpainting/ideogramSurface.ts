import { tryPaperSurface } from "../runtimeSupport/nativeScreen";
import { type Ink as Crop, knownPaper } from "./ideogramInk";
type Plane = Float64Array[];
type Sample = number[];
type Palette = number[][];

// Fit three channel surfaces on low-gradient source pixels outside the print.
// Limit extrapolation by checking angular coverage and a held-out fifth of the
// donor samples. Local line work does not take part in the background fit.
const features = (x: number, y: number) => [1, x, y, x * x, x * y, y * y];
function solve(samples: Sample[]) {
  const m = Array.from({ length: 6 }, () => new Float64Array(9));
  for (const s of samples) {
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 9; j++) m[i][j] += s[i] * s[j];
  }
  for (let i = 0; i < 6; i++) {
    const pivot = m[i][i];
    if (pivot < 0.0001 * samples.length) return;
    for (let j = i; j < 9; j++) m[i][j] /= pivot;
    for (let k = 0; k < 6; k++) {
      if (k === i) continue;
      const factor = m[k][i];
      for (let j = i; j < 9; j++) m[k][j] -= m[i][j] * factor;
    }
  }
  return m;
}
function readFit(m: Plane, s: Sample, k: number) {
  return (
    m[0][6 + k] +
    s[1] * m[1][6 + k] +
    s[2] * m[2][6 + k] +
    s[3] * m[3][6 + k] +
    s[4] * m[4][6 + k] +
    s[5] * m[5][6 + k]
  );
}
function error(m: Plane, s: Sample) {
  let worst = 0;
  for (let k = 0; k < 3; k++)
    worst = Math.max(worst, Math.abs(readFit(m, s, k) - s[6 + k]));
  return worst;
}
function fit(samples: Sample[]) {
  let m = solve(samples);
  if (!m) return;
  const initial = m;
  let trimmed = samples.filter((s) => error(initial, s) < 2.5);
  if (trimmed.length < 0.86 * samples.length) {
    for (let i = 0; i < 3; i++) {
      const current = m;
      const score = samples.map((s) => error(current, s));
      const bound = Math.max(
        1.5,
        [...score].sort((a, b) => a - b)[Math.floor(0.75 * score.length)],
      );
      trimmed = samples.filter((s, index) => score[index] <= bound);
      m = solve(trimmed);
      if (!m) return;
    }
    const refined = m;
    trimmed = samples.filter((s) => error(refined, s) < 1.8);
  }
  if (trimmed.length < 0.72 * samples.length) return;
  if (trimmed.length !== samples.length) m = solve(trimmed);
  if (!m) return;
  let cost = 0;
  for (const s of trimmed) cost += error(m, s) ** 2;
  if (cost > 0.68 * trimmed.length) return;
  return m;
}
function gather(
  crop: Crop,
  known: Uint8Array,
  x: number,
  y: number,
  r: number,
) {
  const { width: w, height: h, original: src } = crop;
  const samples = [];
  const sides = [0, 0, 0, 0];
  const step = Math.max(2, Math.floor(r / 14));
  for (let dy = -r; dy <= r; dy += step)
    for (let dx = -r; dx <= r; dx += step) {
      const i = (y + dy) * w + x + dx;
      if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h || !known[i])
        continue;
      const s = features(dx / r, dy / r);
      s.push(src[4 * i], src[4 * i + 1], src[4 * i + 2]);
      samples.push(s);
      sides[Number(dx > 0) + 2 * Number(dy > 0)]++;
    }
  if (samples.length < 42 || sides.filter((v) => v >= 4).length < 3) return;
  return validate(samples);
}
function validate(samples: Sample[]) {
  const train: Sample[] = [],
    test: Sample[] = [];
  for (let i = 0; i < samples.length; i++)
    (i % 5 === 0 ? test : train).push(samples[i]);
  const m = fit(train);
  if (!m) return;
  let hit = 0;
  for (const s of test) if (error(m, s) < 1.65) hit++;
  if (hit < 0.78 * test.length) return;
  return m;
}
function nearest(src: Buffer, i: number, palette: Palette) {
  const p = i * 4;
  let n = 9,
    match;
  for (const c of palette) {
    const d = Math.max(
      Math.abs(src[p] - c[0]),
      Math.abs(src[p + 1] - c[1]),
      Math.abs(src[p + 2] - c[2]),
    );
    if (d < n) {
      match = c;
      n = d;
    }
  }
  return match;
}
function flatPalette(crop: Crop, known: Uint8Array) {
  const hist = new Map<number, number>();
  let n = 0;
  for (let i = 0; i < known.length; i++) {
    if (!known[i]) continue;
    n++;
    const c = crop.original.readUInt32LE(i * 4);
    hist.set(c, 1 + (hist.get(c) || 0));
    if (hist.size > 2000) return;
  }
  const colors = [...hist].filter(([, num]) => num > 0.04 * n);
  if (
    colors.length > 6 ||
    colors.reduce((sum, [, num]) => sum + num, 0) < 0.94 * n
  )
    return;
  return colors.map(([c]) => [c & 255, (c >> 8) & 255, (c >> 16) & 255]);
}
function faintEdge(delta: number, alpha: number) {
  return alpha === 255 && delta > 1 && delta <= 38;
}

function touched(
  owner: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
) {
  for (let q = y - 6; q < Math.min(h, y + 6); q++)
    if (owner.subarray(q * w + x - 6, q * w + Math.min(w, x + 6)).some(Boolean))
      return true;
  return false;
}

function applyBlock(
  crop: Crop,
  owner: Uint8Array,
  m: Plane | undefined,
  r: number,
  x: number,
  y: number,
  pixels: Buffer,
  palette?: Palette,
) {
  const { width: w, height: h, original: src, stencil: mask } = crop;
  for (let q = y - 6; q < Math.min(h, y + 6); q++)
    for (let p = x - 6; p < Math.min(w, x + 6); p++) {
      const i = q * w + p;
      if (!owner[i]) continue;
      const s = features((p - x) / r, (q - y) / r);
      const tone = m
        ? [0, 1, 2].map((c) => Math.round(readFit(m, s, c)))
        : nearest(pixels, i, palette ?? []);
      if (!tone || tone.some((c) => c < 0 || c > 255)) continue;
      const distance = Math.max(
        ...tone.map((v, c) => Math.abs(v - pixels[4 * i + c])),
      );
      const stable = mask[i]
        ? distance <= 23
        : faintEdge(distance, src[4 * i + 3]);
      if (stable) pixels.set(tone, 4 * i);
    }
}
export function restorePaperTone(
  crop: Crop,
  pixels: Buffer,
  owner: Uint8Array,
) {
  const { width: w, height: h } = crop;
  const known = knownPaper(crop);
  if (!known) return;
  if (tryPaperSurface(crop, known, owner, pixels)) return;
  const palette = flatPalette(crop, known);
  const draw = (x: number, y: number) => {
    if (!touched(owner, w, h, x, y)) return;
    if (palette)
      return applyBlock(crop, owner, undefined, 24, x, y, pixels, palette);
    for (const radius of [24, 40, 58, 78]) {
      const m = gather(crop, known, x, y, radius);
      if (m) return applyBlock(crop, owner, m, radius, x, y, pixels);
    }
  };
  for (let y = 6; y < h + 6; y += 12)
    for (let x = 6; x < w + 6; x += 12) draw(x, y);
}
