import {
  tryScreenFit,
  tryScreenPrediction,
  tryPanelAxes,
} from "../runtimeSupport/nativeScreenFit";
import {
  tryScreenAverage,
  tryScreenDensity,
} from "../runtimeSupport/nativeScreen";
import { screenRepeatOffsets, repeatScore } from "./qwenDotPrint";
import type { screenedSoundBoundary } from "./qwenSoundPen";

type Face = NonNullable<ReturnType<typeof screenedSoundBoundary>>;
type PixelRect = Face["bounds"];
type Frequency = { x: number; y: number };
type Samples = { points: number[]; w: number; gray: Uint8Array };

export function boxAverage(
  a: Float32Array,
  b: PixelRect,
  tmp: Float32Array,
  r: number,
) {
  const { w, h } = b;
  if (tryScreenAverage(a, b, tmp, r)) return;
  const n = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = w * y;
    let sum = 0;
    for (let x = -r * 2; x < w; x++) {
      sum += a[row + Math.max(0, Math.min(w - 1, x + r))];
      if (x < 0) continue;
      tmp[row + x] = sum / n;
      sum -= a[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r * 2; y < h; y++) {
      sum += tmp[Math.max(0, Math.min(h - 1, y + r)) * w + x];
      if (y < 0) continue;
      a[y * w + x] = sum / n;
      sum -= tmp[Math.max(0, y - r) * w + x];
    }
  }
}

function paperSamples(f: Face) {
  const { gray, bounds: b, ink, distance, radius } = f;
  const low = Float32Array.from(gray);
  const tmp = new Float32Array(low.length);
  boxAverage(low, b, tmp, 3);
  const bank = new Uint8Array(gray.length);
  const light: number[] = [],
    dense: number[] = [];
  let paper = 0;
  for (let i = 0; i < low.length; i++) {
    if (ink[i] || distance[i] <= radius + 4) continue;
    if (low[i] > 218 && low[i] < 246) {
      bank[i] = 1;
      light.push(i);
    }
    if (low[i] < 208) dense.push(i);
    if (low[i] >= 250) paper++;
  }
  return { ink, low, tmp, bank, light, dense, paper };
}

// Retain the measured area of screen separately from its period. Exposed
// paper, dots and artwork have different weights near the edge of the gap.
function coverage(f: Face, { low, tmp, ink }: ReturnType<typeof paperSamples>) {
  const native = tryScreenDensity(f, low, tmp);
  if (native !== undefined) return native ?? undefined;
  const known = new Uint8Array(low.length);
  const mass = new Float32Array(low.length),
    density = new Float32Array(low.length);
  for (let i = 0; i < low.length; i++) {
    if (ink[i] || f.distance[i] <= f.radius + 3) continue;
    mass[i] = 1;
    known[i] = 1;
    density[i] = Math.min(1, (255 - low[i]) / 16);
  }
  for (let k = 0; k < 18; k++) {
    boxAverage(mass, f.bounds, tmp, 5);
    boxAverage(density, f.bounds, tmp, 5);
    for (let i = 0; i < known.length; i++)
      if (known[i]) {
        mass[i] = 1;
        density[i] = Math.min(1, (255 - low[i]) / 16);
      }
  }
  for (let i = 0; i < low.length; i++) {
    if (f.data[i] && mass[i] < 0.002) return;
    density[i] /= Math.max(0.002, mass[i]);
  }
  return density;
}

// Two non-collinear translations determine the reciprocal axes. Rounded
// translations alone would shift the dots by a full pixel across a wide stroke.
function translations(samples: Samples, bank: Uint8Array) {
  const { w, gray, points } = samples;
  const training = points.filter((_, i) => i % 5 !== 0);
  const center =
    training.reduce((sum, i) => sum + gray[i], 0) / training.length;
  const trainBank = bank.slice();
  for (let i = 0; i < points.length; i += 5) trainBank[points[i]] = 0;
  const shifts = screenRepeatOffsets(
    { width: w, levels: gray },
    trainBank,
    training,
    center,
  ).sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
  const a = shifts[0];
  if (!a) return;
  const b = shifts.find(
    ({ dx, dy }) =>
      Math.abs(dx * a.dx + dy * a.dy) <
      0.2 * Math.hypot(dx, dy) * Math.hypot(a.dx, a.dy),
  );
  if (!b) return;
  const det = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(det) > 225) return;
  return [
    { x: a.dx, y: a.dy },
    { x: b.dx, y: b.dy },
  ];
}

function frequencyPower(samples: Samples) {
  const { points, w, gray } = samples;
  const stride = Math.ceil(points.length / 1600);
  const center = points.reduce((s, i) => s + gray[i], 0) / points.length;
  return function power(f: Frequency) {
    let c = 0,
      s = 0;
    for (let j = 0; j < points.length; j += stride) {
      const i = points[j],
        v = gray[i] - center;
      const phase = 2 * Math.PI * ((i % w) * f.x + Math.floor(i / w) * f.y);
      c += v * Math.cos(phase);
      s += v * Math.sin(phase);
    }
    return Math.hypot(c, s);
  };
}

function refine(samples: Samples, seed: Frequency) {
  const power = frequencyPower(samples);
  let best = seed,
    score = 0;
  for (let delta = 0.0025; delta > 0.00002; delta /= 3) {
    const anchor = best;
    for (let k = 0; k < 25; k++) {
      const dx = (k % 5) - 2,
        dy = Math.floor(k / 5) - 2;
      const f = { x: anchor.x + dx * delta, y: anchor.y + dy * delta };
      const value = power(f);
      if (value > score) {
        best = f;
        score = value;
      }
    }
  }
  return best;
}

// A short run of dots may miss entire fractional phases. Interpolate
// only through neighbouring measured bins on the periodic lattice.
function shadeTable(
  cells: Float32Array,
  counts: Uint32Array,
  bins: number,
  center: number,
) {
  const out = new Float32Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    if (counts[i]) {
      out[i] = cells[i] / counts[i];
      continue;
    }
    let sum = 0,
      mass = 0;
    for (let p = 0; p < 25; p++) {
      const dx = (p % 5) - 2,
        dy = Math.floor(p / 5) - 2;
      const x = (i + dx) & (bins - 1),
        y = (Math.floor(i / bins) + dy) & (bins - 1);
      const k = y * bins + x;
      if (!counts[k]) continue;
      const w = Math.exp(-1.35 * (dx * dx + dy * dy));
      mass += w;
      sum += (w * cells[k]) / counts[k];
    }
    out[i] = mass ? sum / mass : center;
  }
  return out;
}

function slotAt(
  i: number,
  w: number,
  a: Frequency,
  b: Frequency,
  bins: number,
) {
  const x = i % w,
    y = Math.floor(i / w);
  const slot = (v: Frequency) =>
    Math.round((v.x * x + v.y * y) * bins) & (bins - 1);
  return slot(a) * bins + slot(b);
}

function fitField(
  samples: Samples,
  guess: Frequency[],
  bins: number,
  interpolate = false,
) {
  const { w, gray, points } = samples;
  function reader([a, b]: Frequency[], shades: Float32Array) {
    return interpolate
      ? smoothShade(w, a, b, shades, bins)
      : (i: number) => shades[slotAt(i, w, a, b, bins)];
  }
  const native = tryScreenFit(samples, guess, bins, interpolate);
  if (native) return { ...native, value: reader(native.basis, native.shades) };
  const train = points.filter((_, j) => j % 5 !== 0);
  const [a, b] = guess.map((v) => refine({ ...samples, points: train }, v));
  const cells = new Float32Array(bins * bins),
    counts = new Uint32Array(cells.length);
  const center = train.reduce((s, i) => s + gray[i], 0) / train.length;
  for (const i of train) {
    const k = slotAt(i, w, a, b, bins);
    counts[k]++;
    cells[k] += gray[i];
  }
  const shades = shadeTable(cells, counts, bins, center);
  const value = reader([a, b], shades);
  let A = 0,
    B = 0,
    C = 0,
    error = 0;
  for (let j = 0; j < points.length; j += 5) {
    const p = points[j],
      u = gray[p] - center,
      v = value(p) - center;
    A += u * u;
    B += v * v;
    C += u * v;
    error += Math.abs(u - v);
  }
  const gain = Math.min(1.2, Math.sqrt(A / Math.max(B, 1)));
  return {
    value,
    basis: [a, b],
    shades,
    gain,
    correlation: C / Math.sqrt(Math.max(1, A * B)),
    error: error / Math.ceil(points.length / 5),
    center,
  };
}

export function screenedSoundTexture(f: Face) {
  const sample = paperSamples(f);
  if (sample.light.length < 1500 || sample.paper < 1500) return;
  const light = { w: f.bounds.w, gray: f.gray, points: sample.light };
  const shifts = translations(light, sample.bank);
  const basis = shifts && reciprocal(shifts);
  if (!basis) return;
  const screen = fitField(light, basis, 16);
  const density = coverage(f, sample);
  if (!density) return;
  const guess = screen.basis.map(({ x, y }) => ({ x: x * 2, y: y * 2 }));
  const deep =
    sample.dense.length >= 250
      ? fitField({ ...light, points: sample.dense }, guess, 8)
      : undefined;
  if (screen.correlation < 0.7 || screen.error > 13) return;
  return { density, screen, deep };
}

// The original sound-effect fit keeps its discrete grid. Dialogue uses a
// continuously sampled phase table so a dot crossing a bin has a soft edge.
function smoothShade(
  w: number,
  a: Frequency,
  b: Frequency,
  shades: Float32Array,
  bins: number,
) {
  const mask = bins - 1;
  return (i: number) => {
    const x = i % w,
      y = Math.floor(i / w);
    const u = bins * (a.x * x + a.y * y),
      v = bins * (b.x * x + b.y * y);
    const k = Math.floor(u),
      j = Math.floor(v),
      dx = u - k,
      dy = v - j;
    const row = (l: number) =>
      shades[(l & mask) * bins + (j & mask)] * (1 - dy) +
      shades[(l & mask) * bins + ((j + 1) & mask)] * dy;
    return row(k) * (1 - dx) + row(k + 1) * dx;
  };
}

function reciprocal([a, b]: Frequency[]) {
  const d = a.x * b.y - a.y * b.x;
  const scale = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
  // Keep the same maximum cell area after fractional refinement. The
  // lower bound also rejects parallel, zero and non-finite directions.
  if (!(Math.abs(d) > 0.8 * scale && Math.abs(d) <= 225)) return;
  return [
    { x: b.y / d, y: -b.x / d },
    { x: -a.y / d, y: a.x / d },
  ];
}

function peakOffset(l: number, m: number, r: number) {
  return Math.max(
    -0.65,
    Math.min(0.65, (0.5 * (r - l)) / Math.max(0.01, 2 * m - l - r)),
  );
}

/** Leave the same one in five samples out of the axis search and the fit.
 * Estimate the fractional part of each measured shift before refinement. */
export function fitDialogueScreen(samples: Samples, bank: Uint8Array) {
  const { w, points, gray } = samples;
  if (points.length < 600 || w <= 0 || gray.length !== bank.length) return;
  const train = points.filter((_, i) => i % 5 !== 0),
    allowed = bank.slice();
  for (let i = 0; i < points.length; i += 5) allowed[points[i]] = 0;
  const length = Math.min(480, train.length),
    stride = train.length / length;
  const sparse = Array.from(
    { length },
    (_, i) => train[Math.round(i * stride)],
  );
  const shifts = translations({ ...samples, points: sparse }, allowed);
  if (!shifts) return;
  const center = train.reduce((sum, i) => sum + gray[i], 0) / train.length;
  const score = (x: number, y: number) =>
    repeatScore({ width: w, levels: gray }, allowed, train, x, y, center);
  const measured = shifts.map((axis) => {
    const x = Math.round(axis.x),
      y = Math.round(axis.y),
      mid = score(x, y);
    return {
      x: x + peakOffset(score(x - 1, y), mid, score(x + 1, y)),
      y: y + peakOffset(score(x, y - 1), mid, score(x, y + 1)),
    };
  });
  const guess = reciprocal(measured);
  if (!guess) return;
  const fit = fitField(samples, guess, 32, true);
  // Parallel hatching can repeat perfectly along two translations, but
  // generates a Fourier peak in only one reciprocal direction.
  const power = frequencyPower({ ...samples, points: sparse });
  if (fit.basis.every((f) => power(f) >= 8 * sparse.length)) return fit;
}

/** Tiny crops near the edge of a panel may have no integer shifts that
 * repeat a compressed screen. Fit its two independent frequencies directly,
 * using the same held-out scan pixels and interpolation as dialogue paper. */
function panelDirections(samples: Samples) {
  if (samples.points.length < 1100) return;
  const train = samples.points.filter((_, i) => i % 5 !== 0);
  const points = Array.from(
    { length: 470 },
    (_, i) => train[Math.floor(((i + 0.5) * train.length) / 470)],
  );
  const native = tryPanelAxes(samples.w, samples.gray, points);
  if (native !== undefined) return native ?? undefined;
  const power = frequencyPower({ ...samples, points });
  const candidates = [];
  for (let k = 0; k <= 29; k++)
    for (let j = -29; j <= 29; j++) {
      const x = k / 64,
        y = j / 64,
        length = Math.hypot(x, y);
      if (length < 0.155 || length > 0.49) continue;
      const score = power({ x, y }) / points.length;
      if (score > 11) candidates.push({ x, y, length, score });
    }
  candidates.sort((a, b) => b.score - a.score);
  const a = candidates[0];
  if (!a) return;
  const b = candidates.find(
    (z) =>
      Math.abs(a.x * z.x + a.y * z.y) < 0.17 * a.length * z.length &&
      Math.abs(a.length - z.length) < 0.16 * a.length,
  );
  if (b) return [a, b] as const;
}
export function fitPanelScreen(samples: Samples) {
  const axes = panelDirections(samples);
  if (!axes) return;
  const fit = fitField(samples, [axes[0], axes[1]], 8, true);
  if (
    fit.center >= 142 &&
    fit.center <= 211 &&
    fit.correlation > 0.82 &&
    fit.error < 31
  )
    return fit;
}

export function predictDialogueScreen(samples: Samples, bank: Uint8Array) {
  const { gray } = samples;
  const f = fitDialogueScreen(samples, bank);
  if (!f || !(f.correlation > 0.955 && f.error <= 9 && f.gain < 1.12)) return;
  const prediction =
    tryScreenPrediction(samples.w, gray.length, f) ??
    gray.map((_, i) =>
      Math.max(
        0,
        Math.min(255, Math.round(f.center + (f.value(i) - f.center) * f.gain)),
      ),
    );
  return { prediction, bank, level: f.center };
}
