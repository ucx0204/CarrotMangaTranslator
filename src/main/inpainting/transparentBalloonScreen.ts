import { tryScreenPitch } from "../runtimeSupport/nativeScreen";
import { printMaskGrid } from "./qwenPrintedPigment";
import { repeatScore } from "./qwenDotPrint";
import { boxAverage } from "./screenedSoundTexture";
import { visitMaskComponents } from "./rasterMasks";
import type { PixelRect as Rect } from "./maskGeometry";

type Input = {
  frame: Rect;
  word: Rect;
  gray: Uint8Array;
  current: Uint8Array;
  core: Uint8Array;
  active: Uint8Array;
  owner: Uint8Array;
};

function lost({ gray, current, core }: Input) {
  let dark = 0,
    changed = 0;
  for (let i = 0; i < core.length; i++)
    if (core[i] && gray[i] < 130) {
      dark++;
      changed += Number(current[i] > 175);
    }
  return dark >= 100 && changed > 0.65 * dark;
}

// Do not use a rule or a hair as a texture donor, even if its center
// was included in the original text segmentation.
function strokeMask({ gray, frame: { w, h } }: Input) {
  const lines = new Uint8Array(gray.length);
  visitMaskComponents(
    gray.map((v) => Number(v < 136)),
    w,
    h,
    12,
    (runs, _, r) => {
      if (Math.max(r.w, r.h) < 5) return;
      for (let k = 0; k < runs.length; k += 2)
        lines.fill(1, runs[k], runs[k + 1]);
    },
  );
  return lines;
}
function bank(t: Input) {
  const {
    frame: { w, h },
    gray,
    owner,
    core,
  } = t;
  const grid = printMaskGrid(w, h),
    border = grid.distance(owner.map((v) => 1 - v)),
    gap = grid.distance(core);
  const pen = grid.distance(strokeMask(t)),
    known = new Uint8Array(gray.length);
  const samples: number[] = [];
  let level = 0,
    dark = 0,
    white = 0;
  for (let i = 0; i < gray.length; i++) {
    if (border[i] < 5 || gap[i] <= 7 || pen[i] <= 1.5) continue;
    known[i] = 1;
    samples.push(i);
    level += gray[i];
    dark += Number(gray[i] < 170);
    white += Number(gray[i] > 240);
  }
  const n = samples.length;
  if (n < 1500 || dark < 0.04 * n || white < 0.28 * n) return;
  return { ...t, known, samples, level: level / n, pen, gap, border, grid };
}
type Scan = NonNullable<ReturnType<typeof bank>>;

// In a fading halftone the amplitude changes with position. A common integer
// repeat in two perpendicular directions identifies comparable pixels even
// when the full balloon does not have a single uniform shade.
function period(t: Scan) {
  const {
    frame: { w: width },
    gray: levels,
    samples,
    level,
    known,
  } = t;
  const stride = Math.max(1, Math.floor(samples.length / 2400));
  const points = samples.filter((_, i) => i % stride === 0);
  const pitch = tryScreenPitch(width, levels, known, points, level);
  if (pitch !== undefined) return pitch;
  const score = (x: number, y: number) =>
    repeatScore({ width, levels }, known, points, x, y, level);
  let best = 0,
    hit = 0.73;
  for (let p = 4; p <= 16; p++) {
    const power = Math.min(score(p, 0), score(0, p));
    if (power <= hit) continue;
    const near = Math.max(
      score(p - 1, 0),
      score(p + 1, 0),
      score(0, p - 1),
      score(0, p + 1),
    );
    if (power - near < 0.22) continue;
    best = p;
    hit = power;
  }
  return best;
}
function shifts(p: number) {
  const offsets = [];
  for (let y = -Math.floor(52 / p) * p; y <= 52; y += p)
    for (let x = -Math.floor(52 / p) * p; x <= 52; x += p) {
      const d = x * x + y * y;
      if (!d || d > 52 * 52) continue;
      offsets.push({ x, y, d, weight: 1 / (130 + d) ** 1.3 });
    }
  return offsets.sort((a, b) => a.d - b.d);
}
function direction(x: number) {
  return x < 0 ? 1 : x > 0 ? 2 : 0;
}
function donor(t: Scan, offsets: ReturnType<typeof shifts>, i: number) {
  const w = t.frame.w,
    x = i % w;
  let n = 0,
    mass = 0,
    sum = 0,
    square = 0,
    across = 0,
    along = 0;
  for (const d of offsets) {
    const j = i + d.x + d.y * w;
    if (x + d.x < 0 || x + d.x >= w || !t.known[j]) continue;
    const v = t.gray[j];
    mass += d.weight;
    sum += d.weight * v;
    square += d.weight * v * v;
    across |= direction(d.x);
    along |= direction(d.y);
    if (++n >= 22) break;
  }
  if (n < 5 || (across !== 3 && along !== 3)) return;
  const value = sum / mass;
  if (square / mass - value * value <= 60 ** 2) return Math.round(value);
}

// Check unseen pixels in the same print before reconstructing covered dots.
// Offsets never include (0,0), so none of these test pixels predicts itself.
function prediction(t: Scan, p: number) {
  const offsets = shifts(p),
    expected = new Uint8Array(t.gray.length).fill(255);
  let checks = 0,
    error = 0,
    contrast = 0;
  for (let i = 0; i < expected.length; i++) {
    if (t.active[i] && t.border[i] >= 3)
      expected[i] = donor(t, offsets, i) ?? 255;
    if (!t.known[i] || i % 29) continue;
    const test = donor(t, offsets, i);
    if (test === undefined) continue;
    checks++;
    error += Math.abs(t.gray[i] - test);
    contrast += 255 - t.gray[i];
  }
  if (checks >= 100 && error <= 16 * checks && error < 0.58 * contrast)
    return expected;
}

function density(t: Scan, dots: Uint8Array) {
  const dark = (v: number) => Math.min(135, 255 - v);
  const predicted = Float32Array.from(dots, dark);
  const actual = Float32Array.from(t.current, (v, i) =>
    t.active[i] && t.border[i] >= 3 ? dark(v) : 0,
  );
  const work = new Float32Array(dots.length);
  boxAverage(predicted, t.frame, work, 5);
  boxAverage(actual, t.frame, work, 5);
  return { predicted, actual };
}
function holes(t: Scan, dots: Uint8Array) {
  const {
    frame: { w, h },
    core,
    active,
  } = t;
  const { predicted, actual } = density(t, dots);
  const missing = active.map((v, i) =>
    Number(
      v && actual[i] < Math.min(0.4 * predicted[i], 3) && predicted[i] > 3,
    ),
  );
  const safe = new Uint8Array(dots.length);
  let dense = false;
  visitMaskComponents(missing, w, h, 145, (runs, n) => {
    let support = 0,
      mass = 0,
      dark = 0;
    for (let k = 0; k < runs.length; k += 2)
      for (let i = runs[k]; i < runs[k + 1]; i++) {
        support += core[i];
        mass += 255 - dots[i];
        dark += Number(dots[i] < 190);
      }
    if (mass < 8 * n || support < 0.12 * n) return;
    if (dark >= 0.07 * n && mass >= 18 * n) dense = true;
    for (let k = 0; k < runs.length; k += 2) safe.fill(1, runs[k], runs[k + 1]);
  });
  if (dense) return { gap: t.grid.distance(safe), predicted, actual };
}
function transfer(t: Scan, dots: Uint8Array) {
  const patch = holes(t, dots);
  if (!patch) return;
  const out = t.current.slice(),
    { gap, predicted, actual } = patch;
  let n = 0;
  for (let i = 0; i < dots.length; i++) {
    if (gap[i] > 5.5 || actual[i] >= 0.85 * predicted[i]) continue;
    const v = dots[i];
    if (t.current[i] < 218 || t.current[i] - v < 14) continue;
    const same =
      t.gap[i] >= 4 && t.pen[i] >= 1.5 && Math.abs(t.gray[i] - v) <= 44;
    out[i] = same ? Math.min(t.gray[i], v) : v;
    n++;
  }
  if (n >= 60) return out;
}
export function recoverBalloonDots(input: Input) {
  if (!lost(input)) return;
  const t = bank(input);
  if (!t) return;
  const pitch = period(t);
  if (!pitch) return;
  const dots = prediction(t, pitch);
  const out = dots && transfer(t, dots);
  if (out) return { out, border: t.border };
}
