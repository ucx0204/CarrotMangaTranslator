import type { PNG } from "pngjs";
import type { letteringColors } from "./ideogramLetteringColors";
import type { measureLetteringEffects } from "./ideogramLetteringEffects";
import {
  difference,
  fraction,
  toneAt,
  unpack,
  type InkFrame,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import { inkLuminance } from "./ideogramLetteringSurface";

// Seed only from the local pixel position. Identical input always yields
// identical grain, including when the guide and model are rendered apart.
export function noise(i: number) {
  let x = Math.imul(i ^ 0x45d9f3b, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
  x = x ^ (x >>> 14);
  return ((x & 255) + ((x >>> 8) & 255) - 255) / 104;
}

export type WearSource = {
  colors: ReturnType<typeof letteringColors>;
  effects: ReturnType<typeof measureLetteringEffects>;
};
type Spot = { x: number; y: number; color: number };
type Scratch = { x: number; y: number; dx: number; dy: number; loss: number[] };
type Shade = {
  fill: number;
  ink: number;
  density: Float64Array;
  loss: number[];
};
type Wear = {
  scratches: Scratch[];
  shades: Shade[];
  split: WearSource["colors"]["split"];
};

// Ignore contours and ordinary stem gaps. A narrow dark break must be
// surrounded by solid ink on both sides, including two points across it.
function interior(
  core: (i: number) => boolean,
  i: number,
  w: number,
  steps: number[],
) {
  const near =
    Number(core(i - 1)) +
    Number(core(i + 1)) +
    Number(core(i - w)) +
    Number(core(i + w));
  if (
    !near ||
    near === 4 ||
    !steps.some(
      (s) =>
        core(i - s * 3) &&
        core(i + s * 3) &&
        core(i - s * 4) &&
        core(i + s * 4),
    )
  )
    return false;
  let count = 0;
  for (let y = -4; y <= 4; y += 2)
    for (let x = -4; x <= 4; x += 2) if (core(i + y * w + x)) count++;
  return count >= 17;
}

function wearRate(n: number, body: number, sum: number, sq: number) {
  const rate = n / body;
  if (
    body < 6000 ||
    n < 70 ||
    rate < 0.004 ||
    rate > 0.05 ||
    sq / n - (sum / n) ** 2 < 36
  )
    return;
  return rate;
}

function varied(density: Float64Array) {
  return (
    density.filter((x) => x > 0.4).length >= 5 &&
    density.filter((x) => x > 1.25).length >= 2
  );
}
// Store regional density and channel loss only. Reject isolated marks,
// uniform screens and broad gradients as well as unusually dense damage.
function measureShade(
  src: PNG,
  f: InkFrame,
  ink: number,
  spots: Spot[],
): Shade | undefined {
  const { data, width: w } = src,
    base = unpack(ink),
    light = inkLuminance(ink);
  const core = (i: number) => difference(toneAt(data, i), ink) <= 30;
  const steps = [1, w, w - 1, w + 1],
    density = new Float64Array(32),
    area = new Uint32Array(32),
    loss = [0, 0, 0];
  let body = 0,
    n = 0,
    sum = 0,
    sq = 0;
  for (let y = 5; y < f.h - 5; y++)
    for (let x = 5; x < f.w - 5; x++) {
      const k = Math.floor((y * 4) / f.h) * 8 + Math.floor((x * 8) / f.w);
      const i = (f.y + y) * w + f.x + x;
      if (core(i)) {
        area[k]++;
        body++;
        continue;
      }
      const color = toneAt(data, i),
        drop = light - inkLuminance(color);
      if (drop < 24 || !interior(core, i, w, steps)) continue;
      if (++n > 4096) return;
      density[k]++;
      sum += drop;
      sq += drop * drop;
      for (let j = 0; j < 3; j++)
        loss[j] += Math.max(0, base[j] - data[4 * i + j]);
      if (drop >= 55) spots.push({ x, y, color });
    }
  const rate = wearRate(n, body, sum, sq);
  if (!rate) return;
  for (let i = 0; i < density.length; i++) density[i] /= (area[i] + 300) * rate;
  if (!varied(density)) return;
  return {
    fill: body / (f.w * f.h),
    density,
    ink,
    loss: loss.map((v) => v / n),
  };
}

function diagonalPeaks(points: Spot[], f: InkFrame) {
  const size = Math.ceil((f.w + f.h) / 1.6),
    votes = new Uint16Array(2 * size + 1),
    peaks = [];
  for (let n = 6; n <= 174; n++) {
    if (Math.abs(n - 90) < 6) continue;
    const c = Math.cos((n * Math.PI) / 180),
      s = Math.sin((n * Math.PI) / 180);
    votes.fill(0);
    for (const p of points)
      votes[size + Math.round((p.x * s - p.y * c) / 1.6)]++;
    for (let k = 0; k < votes.length; k++)
      if (votes[k] >= 14)
        peaks.push({ c, s, d: (k - size) * 1.6, count: votes[k] });
  }
  peaks.sort((a, b) => b.count - a.count);
  return peaks;
}

// Look for multiple supported diagonal tracks through the interior only.
// Group collinear votes, ending a scratch at any long unsupported gap.
function tracks(points: Spot[], f: InkFrame) {
  const peaks = diagonalPeaks(points, f);
  const lines: Scratch[] = [];
  for (const { c, s, d } of peaks.slice(0, 256)) {
    const along = (p: Spot) => p.x * c + p.y * s;
    const row = points
      .filter((p) => Math.abs(p.x * s - p.y * c - d) <= 1.26)
      .sort((a, b) => along(a) - along(b));
    let start = 0;
    for (let i = 1; i <= row.length; i++) {
      if (i < row.length && along(row[i]) - along(row[i - 1]) <= 30) continue;
      const a = along(row[start]),
        span = along(row[i - 1]) - a,
        match = row.slice(start, i);
      start = i;
      if (span < 28 || match.length < Math.max(14, span * 0.3)) continue;
      const loss = [0, 1, 2].map(
        (j) =>
          match.reduce((u, p) => u + 255 - unpack(p.color)[j], 0) /
          match.length,
      );
      const meanLoss = loss.reduce((a, b) => a + b) / 3;
      for (let j = 0; j < 3; j++)
        loss[j] = Math.max(
          meanLoss * 0.16,
          meanLoss + 2.45 * (loss[j] - meanLoss),
        );
      lines.push({
        x: (a * c + d * s) / f.w,
        y: (a * s - d * c) / f.h,
        dx: (span * c) / f.w,
        dy: (span * s) / f.h,
        loss,
      });
      if (lines.length >= 20) return lines;
      const used = new Set(match);
      points = points.filter((p) => !used.has(p));
    }
  }
  return lines;
}

function allowsWear(layout: LetteringLayout, inks: LetteringPalette["inks"]) {
  const ink = layout.sampledInk;
  return !(
    (!layout.title &&
      (ink === undefined ||
        !inks.some((g) => difference(ink, g.color) <= 16))) ||
    layout.vertical ||
    layout.balloon ||
    !/^[가-힣]+(?: [가-힣]+)*$/u.test(layout.text) ||
    layout.text.replaceAll(" ", "").length < 3
  );
}
function broadInks(p: LetteringPalette, split: Wear["split"]) {
  const { inks, frame: f } = p;
  return !(
    !p.noise ||
    p.interior ||
    p.narrow ||
    f.w < f.h * 1.6 ||
    inks[0].hue !== -1 ||
    inks.some((g) => g.width < 8 || g.purity < 0.9) ||
    (inks.length !== 1 &&
      (inks.length !== 2 || split?.axis !== "x" || inks[1].hue < 0))
  );
}

function crossing(scratches: Scratch[]) {
  return (
    scratches.length >= 6 &&
    scratches.some((t) => t.dx > 0.02) &&
    scratches.some((t) => t.dx < -0.02)
  );
}
export function measureWear(
  src: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  paint: WearSource,
): Wear | undefined {
  const { frame: f, inks } = p,
    {
      effects,
      colors: { split },
    } = paint;
  if (
    !allowsWear(layout, inks) ||
    !effects.soft ||
    effects.white ||
    !broadInks(p, split)
  )
    return;
  const spots: Spot[] = [],
    shades: Shade[] = [];
  for (const g of inks) {
    const shade = measureShade(src, f, g.color, spots);
    if (!shade) return;
    shades.push(shade);
  }
  if (inks.length === 2) return { scratches: [], shades, split };
  const scratches = tracks(spots, f);
  if (!crossing(scratches)) return;
  return { scratches, shades, split };
}

function blend(
  x: number,
  y: number,
  at: (k: number) => number,
  stride: number,
) {
  const u = Math.floor(x),
    v = Math.floor(y),
    a = x - u,
    b = y - v,
    i = u + stride * v;
  return (
    ((1 - a) * at(i) + a * at(i + 1)) * (1 - b) +
    ((1 - a) * at(i + stride) + a * at(i + stride + 1)) * b
  );
}
function grain(x: number, y: number, i: number) {
  return (
    0.82 * blend(x / 22, (y + 2) / 22 + 2, noise, 137) +
    0.91 * blend(x / 6, y / 6 + 10, noise, 137) +
    0.42 * blend(x / 3, y / 3 + 3, noise, 137) +
    0.22 * noise(i)
  );
}

function darken(data: Buffer, i: number, amount: number, loss: number[]) {
  for (let j = 0; j < 3; j++) {
    const k = i * 4 + j;
    data[k] = Math.round(data[k] - Math.min(data[k] * 0.73, amount * loss[j]));
  }
}

function printTracks(
  layer: PNG,
  ink: number,
  scratches: Scratch[],
  inside: (x: number, y: number) => boolean,
) {
  const { data, width, height } = layer;
  function stamp(
    t: Scratch,
    center: number,
    u: number,
    v: number,
    row: boolean,
    strength: number,
    k: number,
  ) {
    for (let a = Math.floor(center) - 1; a <= Math.ceil(center) + 1; a++) {
      const px = row ? Math.round(u) : a,
        py = row ? a : Math.round(v),
        i = py * width + px;
      if (
        px < 2 ||
        px >= width - 2 ||
        py < 2 ||
        py >= height - 2 ||
        !inside(px, py) ||
        difference(toneAt(data, i), ink) > 32
      )
        continue;
      const amount = fraction(
        1.53 + 0.44 * noise(k + 98) - Math.abs(a - center),
      );
      darken(data, i, amount * strength * 1.88, t.loss);
    }
  }

  for (const [index, t] of scratches.entries()) {
    const x = t.x * width,
      y = t.y * height,
      dx = t.dx * width,
      dy = t.dy * height,
      n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))),
      row = Math.abs(dx) > Math.abs(dy);
    for (let j = 0; j <= n; j++) {
      const k = 983 * index + j,
        grain = noise(Math.floor(k / 4)),
        strength = fraction(0.88 + 0.38 * noise(k) + 0.44 * grain);
      const u = x + (dx * j) / n,
        v = y + (dy * j) / n,
        center = (row ? v : u) + 0.31 * noise(k + 22) + 0.16 * grain;
      stamp(t, center, u, v, row, strength, k);
    }
  }
}

export function printWear(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  wear?: Wear,
) {
  if (!wear) return;
  const { data, width, height } = layer,
    { shades, scratches, split } = wear;
  function inside(x: number, y: number) {
    const i = (y + f.y) * w + f.x + x;
    return (
      mask[i] === 255 &&
      mask[i - 1] >= 224 &&
      mask[i + 1] >= 224 &&
      mask[i - w] >= 224 &&
      mask[i + w] >= 224
    );
  }
  printTracks(layer, shades[0].ink, scratches, inside);
  for (let y = 2; y < height - 2; y++)
    for (let x = 2; x < width - 2; x++) {
      if (!inside(x, y)) continue;
      const i = y * width + x;
      const shade = shades.find(
        (s) => difference(toneAt(data, i), s.ink) <= 32,
      );
      if (!shade) continue;
      const u = x / width;
      const v = !split
        ? u
        : u < split.split
          ? (u * split.source) / split.split
          : 1 - ((1 - u) * (1 - split.source)) / (1 - split.split);
      const local = blend(
        Math.min(6.999, Math.max(0, v * 8 - 0.5)),
        Math.min(2.999, Math.max(0, (y * 4) / height - 0.5)),
        (k) => shade.density[k],
        8,
      );
      const density = fraction(local * 0.6);
      const a =
        fraction(
          (grain(x, y, i) - (scratches.length ? 2.25 : 2.12) + density) * 1.8,
        ) * fraction(density * 3);
      if (a > 0)
        darken(data, i, a * (scratches.length ? 1.03 : 1.72), shade.loss);
    }
}
