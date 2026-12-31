import { tryLattice, tryScreenRule } from "../runtimeSupport/nativeScreen";
import { type Ink as Field, inkMargin } from "./ideogramInk";
import { screenRepeatOffsets } from "./qwenDotPrint";
type Lattice = { field: Uint8Array; xStep: number; yStep: number; dot: number };
export function screenLuma(rgb: Buffer, i: number) {
  return (29 * rgb[i] + 150 * rgb[i + 1] + 77 * rgb[i + 2] + 128) >> 8;
}
function mode(hist: Uint32Array, a: number, b: number) {
  let top = a;
  for (let i = a + 1; i <= b; i++) if (hist[i] > hist[top]) top = i;
  return top;
}
function period(known: Uint8Array, w: number, h: number, vertical: boolean) {
  const n = vertical ? h : w;
  for (let d = 2; d <= Math.min(40, n / 5); d++) {
    if (matchesPhase(known, w, vertical, d)) return d;
  }
}
function matchesPhase(
  known: Uint8Array,
  w: number,
  vertical: boolean,
  d: number,
) {
  let same = 0,
    different = 0;
  const step = vertical ? d * w : d;
  for (let i = step; i < known.length; i += 5) {
    if (!vertical && i % w < d) continue;
    if (known[i] !== 2 || !known[i - step]) continue;
    if (known[i - step] === 2) same++;
    else different++;
    if (different > 20 && same < 8 * different) break;
  }
  return same >= 48 && different <= 0.014 * same;
}
function lineThreshold(truth: Uint32Array, other: Uint32Array) {
  let target = 0;
  for (const v of truth) target += v;
  if (target < 112) return;
  let hit = 0,
    count = 0,
    best = Infinity,
    threshold = 0,
    found = 0;
  for (let g = 0; g < 220; g++) {
    hit += truth[g];
    count += other[g] + truth[g];
    const cost = target + count - 2 * hit + 2 * Math.abs(count - target);
    if (cost < best) {
      best = cost;
      threshold = g;
      found = count;
    }
  }
  if (best > 0.64 * target || found < 0.91 * target || found > 1.09 * target)
    return;
  return threshold;
}
function screenLevels({ original: src, stencil: mask }: Field) {
  let n = 0;
  const hist = new Uint32Array(256);
  for (let i = 0; i < mask.length; i++)
    if (!mask[i] && src[4 * i + 3] === 255) {
      hist[src[4 * i]]++;
      n++;
    }
  const paper = mode(hist, 190, 255),
    dot = mode(hist, 90, paper - 36);
  if (hist[paper] < 0.55 * n || hist[dot] < 0.015 * n || hist[dot] > 0.27 * n)
    return;
  return { n, paper, dot, hist };
}
type Shades = NonNullable<ReturnType<typeof screenLevels>>;
function measureDotField(
  { original: src, stencil: mask }: Field,
  decoded: Buffer,
  { dot, paper, n }: Shades,
) {
  const sample = new Uint8Array(mask.length);
  const dark = new Uint32Array(256),
    other = new Uint32Array(256);
  let lines = 0,
    unclear = 0,
    lineTotal = 0;
  for (let i = 0; i < sample.length; i++) {
    if (mask[i] || src[4 * i + 3] !== 255) continue;
    const g = src[4 * i],
      v = screenLuma(decoded, i * 4);
    if (g < dot - 36) {
      dark[v]++;
      lines++;
      lineTotal += g;
      continue;
    }
    if (Math.abs(g - dot) < 3) sample[i] = 2;
    else if (Math.abs(g - paper) < 3) sample[i] = 1;
    else unclear++;
    other[v]++;
  }
  if (unclear > 0.014 * n || lines > 0.14 * n) return;
  return { sample, dark, other, lineTotal, lines };
}
function lattice(
  { width: w, height: h }: Field,
  sample: Uint8Array,
  { dot, paper, hist, n }: Shades,
) {
  const xStep = period(sample, w, h, false),
    yStep = period(sample, w, h, true);
  if (!xStep || !yStep) return;
  const cells = xStep * yStep;
  const bright = new Uint32Array(cells),
    ink = new Uint32Array(cells);
  for (let i = 0; i < sample.length; i++) {
    if (!sample[i]) continue;
    const k = ((i % w) % xStep) + yStepIndex(i, w, xStep, yStep);
    (sample[i] === 2 ? ink : bright)[k]++;
  }
  let damage = 0,
    area = 0;
  for (let i = 0; i < cells; i++) {
    if (ink[i] + bright[i] < 8) return;
    damage += Math.min(ink[i], bright[i]);
    if (ink[i] > bright[i]) area++;
  }
  if (damage > 0.004 * n || area / cells < 0.01 || area / cells > 0.32) return;
  const field = Uint8Array.from(ink, (value, i) =>
    value > bright[i] ? dot : paper,
  );
  return { field, xStep, yStep, damage, dot, paper, hist };
}

// Recover the measured screen phase. Hidden line positions still require
// matching model evidence and a threshold calibrated on visible ink.
export function transferScreen(crop: Field, decoded: Buffer, pixels?: Buffer) {
  const native = tryLattice(crop, decoded, pixels);
  if (native !== undefined) return native ?? undefined;
  const levels = screenLevels(crop);
  if (!levels) return;
  const data = measureDotField(crop, decoded, levels);
  if (!data) return;
  const { sample, dark, other, lineTotal, lines } = data;
  const screen = lattice(crop, sample, levels);
  if (!screen) return;
  const { xStep, yStep, field, hist } = screen;
  const { width: w, stencil: mask } = crop;
  if (!pixels) return screen;
  const threshold = lineThreshold(dark, other);
  if (threshold === undefined) return;
  const darkLevel = Math.round(lineTotal / lines);
  for (let i = 0; i < sample.length; i++) {
    if (!mask[i]) continue;
    const k = ((i % w) % xStep) + yStepIndex(i, w, xStep, yStep);
    const color =
      screenLuma(decoded, 4 * i) <= threshold ? darkLevel : field[k];
    pixels.fill(color, 4 * i, 4 * i + 3);
    pixels[i * 4 + 3] = 255;
  }
  continueLines(crop, decoded, pixels, screen, threshold, hist);
  return screen;
}
function yStepIndex(i: number, w: number, xStep: number, yStep: number) {
  return (Math.floor(i / w) % yStep) * xStep;
}
function pick(
  positions: number[],
  bank: Uint8Array,
  levels: Uint8Array,
  w: number,
  dx: number,
  dy: number,
) {
  let hits = 0,
    total = 0;
  const step = dx + dy * w;
  for (const i of positions) {
    const x = i % w;
    for (const sign of [1, -1]) {
      const p = i + step * sign;
      if (x + dx * sign >= w || x + dx * sign < 0 || !bank[p]) continue;
      total++;
      hits += levels[p];
    }
  }
  if (total < 0.5 * positions.length) return 0;
  return hits / total;
}
function optimize(
  positions: number[],
  bank: Uint8Array,
  levels: Uint8Array,
  w: number,
  dx: number,
  dy: number,
) {
  const xMajor = Math.abs(dx) > Math.abs(dy);
  const d = xMajor ? dy / dx : dx / dy;
  const train = positions.filter((_, i) => i % 5 !== 0);
  const held = positions.filter((_, i) => i % 5 === 0);
  let best = 0.93,
    shift;
  const sampled = train.filter(
    (_, i) => i % Math.ceil(train.length / 14000) === 0,
  );
  for (let n = 9; n <= 96; n++) {
    const mid = Math.round(d * n);
    for (let b = mid - 1; b <= mid + 1; b++) {
      const x = xMajor ? n : b,
        y = xMajor ? b : n;
      const score = pick(sampled, bank, levels, w, x, y);
      if (score - 0.000004 * n > best) {
        best = score - 0.000004 * n;
        shift = { x, y, score };
      }
    }
  }
  if (shift && pick(held, bank, levels, w, shift.x, shift.y) > 0.93)
    return shift;
}
function measureRule(crop: Field, level: number) {
  const { width, original, stencil } = crop;
  const positions = [];
  const levels = new Uint8Array(stencil.length);
  const bank = new Uint8Array(stencil.length);
  for (let i = 0; i < stencil.length; i++) {
    if (stencil[i] || original[4 * i + 3] !== 255) continue;
    bank[i] = 1;
    if (original[4 * i] === level) {
      levels[i] = 1;
      positions.push(i);
    }
  }
  if (positions.length < 260) return;
  const shifts = screenRepeatOffsets({ width, levels }, bank, positions, 0);
  if (!shifts.length) return;
  const shift = optimize(
    positions,
    bank,
    levels,
    width,
    shifts[0].dx,
    shifts[0].dy,
  );
  return shift;
}
export function screenLines(crop: Field, level: number) {
  const native = tryScreenRule(crop, level);
  const shift = native === undefined ? measureRule(crop, level) : native;
  if (!shift) return;
  const { width, stencil, original } = crop;
  const step = shift.x + width * shift.y;
  const edge = inkMargin(crop).outer;
  const ray = (i: number, s: number) => {
    for (let k = 1; k <= 24; k++) {
      const q = i + k * s * step;
      const x = (i % width) + k * s * shift.x;
      if (x < 0 || x >= width || q < 0 || q >= stencil.length) return;
      if (stencil[q] || original[4 * q + 3] !== 255) continue;
      if (original[4 * q] === level) return 1;
      if (!edge[q] && original[4 * q] > 95) return 0;
    }
  };
  return {
    shift,
    level,
    both(i: number) {
      return ray(i, 1) === 1 && ray(i, -1) === 1;
    },
  };
}
function modelInk(
  decoded: Buffer,
  i: number,
  w: number,
  h: number,
  cut: number,
) {
  const x = i % w,
    y = Math.floor(i / w);
  if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) return false;
  for (let dx = -2; dx <= 2; dx++)
    for (let dy = -2; dy <= 2; dy++)
      if (screenLuma(decoded, 4 * (i + dy * w + dx)) < cut) return true;
  return false;
}
function redundantPixel(
  pixels: Buffer,
  fixed: Uint8Array,
  i: number,
  w: number,
  shade: number,
) {
  let line = 0,
    dark = 0;
  for (let dx = -2; dx <= 2; dx++)
    for (let dy = -2; dy <= 2; dy++) {
      const q = i + dy * w + dx;
      if (fixed[q]) line++;
      if (pixels[4 * q] < shade) dark++;
    }
  return dark <= 2 || (line >= 5 && dark - line < 7);
}
function continueLines(
  crop: Field,
  decoded: Buffer,
  pixels: Buffer,
  stats: Lattice,
  cut: number,
  hist: Uint32Array,
) {
  const { width: w, height: h, stencil, original: src } = crop;
  const count = Array.from(hist.slice(0, stats.dot - 36), (n, shade) => ({
    n,
    shade,
  })).sort((a, b) => b.n - a.n);
  const model = screenLines(crop, count[0].shade);
  if (!model) return;
  const fixed = new Uint8Array(stencil.length);
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) {
      fixed[i] = Number(src[4 * i] === model.level);
      continue;
    }
    if (!model.both(i) || !modelInk(decoded, i, w, h, cut)) continue;
    fixed[i] = 1;
    pixels.fill(model.level, 4 * i, 4 * i + 3);
  }

  thinLines(crop, pixels, fixed, stats);
}
function thinLines(
  { stencil, width: w }: Field,
  pixels: Buffer,
  fixed: Uint8Array,
  stats: Lattice,
) {
  const thin = new Uint8Array(stencil.length);
  const shade = stats.dot - 36;
  for (let i = 2 * w; i < stencil.length - 2 * w; i++) {
    if (
      !stencil[i] ||
      fixed[i] ||
      pixels[4 * i] >= shade ||
      i % w < 2 ||
      i % w >= w - 2
    )
      continue;
    if (!redundantPixel(pixels, fixed, i, w, shade)) continue;
    const dot =
      stats.field[
        ((i % w) % stats.xStep) +
          (Math.floor(i / w) % stats.yStep) * stats.xStep
      ];
    thin[i] = dot;
  }
  for (let i = 0; i < stencil.length; i++)
    if (thin[i]) {
      pixels.fill(thin[i], 4 * i, 4 * i + 3);
    }
}
