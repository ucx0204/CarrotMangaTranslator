import {
  tryHarmonics,
  tryGeneratedScreen,
} from "../runtimeSupport/nativePrintWave";
import type { TitleIsland } from "./ideogramLetteringNumeralShape";
import type { Engraving } from "./ideogramLetteringRelief";
import type { Brush, PenBox } from "./ideogramLetteringPen";
import { PNG } from "pngjs";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import type { penWorkspace } from "./ideogramLetteringPenCheck";
import {
  measureLetteringEffects,
  letteringDistances,
} from "./ideogramLetteringEffects";
import { inkBands } from "./ideogramLetteringColors";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Context = {
  vertical: boolean;
  angle: number;
  engraving?: Engraving;
  style: Brush;
  boxes: PenBox[];
};
type Workspace = ReturnType<typeof penWorkspace>;
const tau = Math.PI * 2;
function harmonic(strip: Float64Array, rate: number) {
  // A single rotation per frequency keeps the two projections in phase.
  const a = Math.cos(rate * tau),
    b = Math.sin(rate * tau);
  let x = 0,
    y = 0,
    c = 1,
    s = 0;
  for (const value of strip) {
    x += value * c;
    y += value * s;
    const u = c * a - s * b;
    s = s * a + c * b;
    c = u;
  }
  return { strong: Math.hypot(x, y), angle: Math.atan2(y, x) };
}
// Summing both diagonals first keeps each frequency probe linear in the
// side lengths. Both axes must carry the same strong period. A single
// hatching direction, a flat wash or uncorrelated paper grain is insufficient.
export function screenFrequency(
  a: Float64Array,
  b: Float64Array,
  light: number,
  upper = 200,
  lower = 80,
) {
  let best = 0,
    wave:
      { rate: number; ph1: number; ph2: number; strength: number } | undefined;
  const samples = tryHarmonics(a, b, lower, upper);
  for (let i = lower; i <= upper; i++) {
    const rate = i / 1000;
    const [u, v] = samples?.(i) ?? [harmonic(a, rate), harmonic(b, rate)];
    const low = Math.min(u.strong, v.strong);
    if (low > best) {
      best = low;
      wave = {
        rate,
        ph1: u.angle,
        ph2: v.angle,
        strength: (u.strong + v.strong) / light,
      };
    }
  }
  if (wave && best > 0.115 * light && wave.strength < 0.8) return wave;
}

// Some monochrome generations have colored subpixel fringes. Store the
// screen only after verifying substantial paper, dark dots and local texture
// well inside the accepted strokes. A flat white hole fails these tests.
function detectScreen(guide: PNG, raw: PNG) {
  const { width, height, data } = raw;
  const mask = new Uint8Array(width * height);
  let chroma = 0;
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    mask[i] = 255 - guide.data[k + 1];
    if (
      Math.abs(data[k] - data[k + 1]) + Math.abs(data[k + 2] - data[k + 1]) >
      60
    )
      chroma++;
  }
  if (chroma > mask.length * 0.002) return;
  const depth = letteringDistances(mask, width, undefined, true);
  const threshold = Math.max(3, Math.min(width, height) * 0.015) * 12;
  let area = 0,
    bright = 0,
    dark = 0,
    variation = 0;
  for (let i = 0; i < depth.length; i++) {
    if (depth[i] < threshold) continue;
    const k = 4 * i + 1,
      v = data[k];
    area++;
    bright += Number(v > 190);
    dark += Number(v < 125);
    variation += Math.abs(v - data[k + (i % width === width - 1 ? -4 : 4)]);
  }
  if (
    area < mask.length * 0.02 ||
    bright < area * 0.4 ||
    dark < area * 0.035 ||
    variation < area * 20
  )
    return;
  return true;
}
export function generatedScreen(guide: PNG, raw: PNG) {
  if (!(tryGeneratedScreen(guide, raw) ?? detectScreen(guide, raw))) return;
  const { width, height, data } = raw;
  const original = new PNG({ width, height });
  data.copy(original.data);
  for (let i = 0; i < data.length; i += 4) data[i] = data[i + 2] = data[i + 1];
  return original;
}
function span(q: Uint32Array, n: number, w: number) {
  let left = w,
    right = 0,
    top = Infinity,
    bottom = 0;
  for (let i = 0; i < n; i++) {
    const x = q[i] % w,
      y = Math.floor(q[i] / w);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
function dimensions(box: InkFrame, f: InkFrame) {
  return (
    box.w >= f.w * 0.35 &&
    box.w < f.w * 0.95 &&
    box.h > f.h * 0.3 &&
    box.h < f.h * 0.62
  );
}
// A level terminal touches a broad horizontal edge at the left of the
// stroke. Measure where each column exits, ignoring isolated bright dots.
function terminal(q: Uint32Array, size: number, w: number, box: InkFrame) {
  const n = Math.floor(box.w * 0.16);
  const levels = new Uint32Array(n);
  let ink = 0;
  for (let j = 0; j < size; j++) {
    const i = q[j],
      x = (i % w) - box.x,
      y = Math.floor(i / w);
    if (x < n && y < box.y + box.h * 0.67) {
      levels[x] = Math.max(levels[x], y);
      ink++;
    }
  }
  levels.sort();
  const edge = levels[Math.floor(n / 2)];
  const aligned = levels.filter(
    (v) => Math.abs(v - edge) <= Math.max(2.5, n * 0.08),
  );
  if (
    edge < box.y + box.h * 0.37 ||
    aligned.length < 0.84 * n ||
    ink < 0.3 * n * n
  )
    return;
  return aligned.length;
}
function inside(p: Buffer, i: number, w: number) {
  return (
    i % w >= 3 &&
    i % w < w - 3 &&
    p[4 * i - 12] < 210 &&
    p[4 * i + 12] < 210 &&
    p[4 * (i - 3 * w)] < 210 &&
    p[4 * (i + 3 * w)] < 210
  );
}
// Keep a coarse light field and the lattice phase only. The statistics
// come from the core of each dark stroke, never its white border.
function profile(src: PNG, q: Uint32Array, n: number, box: InkFrame) {
  const { width: w, height: h, data } = src;
  const a = new Float64Array(w + h),
    b = new Float64Array(w + h);
  const bins = new Float64Array(16),
    count = new Uint32Array(16);
  let light = 0,
    points = 0,
    top = 0,
    base = 0,
    nt = 0,
    nb = 0;
  for (let j = 0; j < n; j++) {
    const i = q[j];
    if (!inside(data, i, w)) continue;
    const x = i % w,
      y = Math.floor(i / w),
      u = (x - box.x) / box.w,
      v = (y - box.y) / box.h;
    const value = data[4 * i],
      k = Math.floor(v * 4) * 4 + Math.floor(u * 4);
    if (v <= 0.2) {
      top += value;
      nt++;
    }
    if (v > 0.65) {
      base += value;
      nb++;
    }
    a[x + y] += value;
    b[x + h - y] += value;
    bins[k] += value;
    count[k]++;
    light += value;
    points++;
  }
  if (
    points < n * 0.4 ||
    nt < points * 0.05 ||
    nb < points * 0.1 ||
    top > 17 * nt ||
    base < 28 * nb
  )
    return;
  const wave = screenFrequency(a, b, light);
  if (wave) return { box, wave, bins, count, flat: terminal(q, n, w, box) };
}
type Screen = NonNullable<ReturnType<typeof profile>>;
function eligible(layout: LetteringLayout, p: LetteringPalette) {
  const { brush } = layout;
  return (
    layout.title &&
    brush?.auto &&
    brush.ink === undefined &&
    brush.panelGuards?.length === 0 &&
    /^[가-힣]{2}$/u.test(layout.text) &&
    !layout.vertical &&
    !layout.balloon &&
    p.inks[0].hue === -2 &&
    p.inks[0].width >= 15 &&
    !p.interior
  );
}
function sample(src: PNG, f: InkFrame, scratch: Workspace) {
  const { width: w, data } = src,
    area = f.w * f.h;
  const mask = scratch.marked.fill(1);
  for (let y = f.y; y < f.y + f.h; y++)
    for (let x = f.x; x < f.x + f.w; x++) {
      const i = y * w + x,
        k = i * 4;
      if (data[k] < 210 && data[k] === data[k + 1] && data[k] === data[k + 2])
        mask[i] = 0;
    }
  const letters: Screen[] = [];
  visitLetteringCounters(
    mask,
    w,
    (q, n) => {
      if (n < 0.04 * area || n > 0.2 * area) return;
      const box = span(q, n, w);
      if (!dimensions(box, f)) return;
      const part = profile(src, q, n, box);
      if (part) letters.push(part);
    },
    scratch.queue,
  );
  if (letters.length !== 2) return;
  const [a, b] = letters;
  if (
    b.box.y - a.box.y < 0.28 * f.h ||
    Math.abs(a.wave.rate - b.wave.rate) > 0.001
  )
    return;
  return { letters, f };
}
export function screenedBrush(
  src: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  scratch: Workspace,
  ctx: Context,
) {
  if (
    !ctx.vertical ||
    ctx.angle ||
    ctx.engraving ||
    p.inks.length !== 1 ||
    !eligible(layout, p)
  )
    return;
  const effects = measureLetteringEffects(src, p, 1);
  if (!effects.white || effects.soft || effects.rim <= 1) return;
  const plan = sample(src, p.frame, scratch);
  if (!plan) return;
  // Only repeated, broad, aligned terminals warrant a level cut and solid nib.
  const flat = plan.letters.map((t) => t.flat ?? 0);
  const width = Math.min(...flat) / p.inks[0].width;
  if (width >= 0.65 && width <= 1.8) {
    ctx.style.dry = 0;
    ctx.style.taper *= 0.83;
    ctx.style.flatTail = Math.min(0.62, Math.max(0.36, 1 - width * 0.64));
  }
  const [upper, lower] = ctx.boxes;
  const center = (upper.y + upper.h * 0.5 + lower.y - lower.h * 0.5) * 0.5;
  return { ...plan, center };
}
function density(s: Screen, u: number, v: number) {
  let sum = 0,
    mass = 0;
  for (let j = 0; j < s.count.length; j++) {
    if (s.count[j] < 60) continue;
    const d =
      (u * 4 - 0.5 - (j % 4)) ** 2 + (v * 4 - 0.5 - Math.floor(j / 4)) ** 2;
    const weight = Math.exp(-d * 0.95);
    sum += (weight * s.bins[j]) / s.count[j];
    mass += weight;
  }
  return mass ? Math.max(0, (sum / mass - 3) * 1.08) : 0;
}
function body(mask: Uint8Array, i: number, w: number) {
  return (
    mask[i] === 255 &&
    mask[i - 1] > 192 &&
    mask[i + 1] > 192 &&
    mask[i - w] > 192 &&
    mask[i + w] > 192
  );
}
type Plan = NonNullable<ReturnType<typeof screenedBrush>>;
// A wide gap before a final consonant can exceed the space between
// syllables. The pen supplies only a possible divider. Require empty
// rows on both sides and use the current mask to find the ink spans.
function screenRows(rows: Uint32Array, cut: number) {
  if (rows[cut] || rows[cut - 1]) return;
  const top = inkBands(rows.subarray(0, cut), 1)?.[0];
  const bottom = inkBands(rows.subarray(cut), 1)?.[0];
  if (!top || !bottom) return;
  const a = top.end - top.start,
    b = bottom.end - bottom.start;
  if (Math.min(a, b) < Math.max(a, b) * 0.4) return;
  return [top, { start: bottom.start + cut, end: bottom.end + cut }];
}
// Never replace a model alpha, narrow tip, rim, or anti-aliased edge.
export function printScreen(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  frame: InkFrame,
  s: Plan,
) {
  const { data, width, height } = layer;
  const lines = new Uint32Array(height);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] > 192) lines[Math.floor(i / w) - frame.y]++;
  const bands = screenRows(lines, Math.round(s.center) - frame.y);
  if (!bands) return;
  bands.forEach(({ start, end }, j) => {
    const letter = s.letters[j],
      { rate, ph1, ph2, strength } = letter.wave;
    for (let y = start; y < end; y++) {
      const v = (y - start) / (end - start);
      if (v < 0.2) continue;
      const b = s.f.y + ((y + 0.5) * s.f.h) / height;
      for (let x = 1; x < width - 1; x++) {
        const i = (y + frame.y) * w + x + frame.x;
        if (!body(mask, i, w)) continue;
        const k = 4 * (y * width + x);
        if (data[k] > 34) continue;
        const u = (x + 0.5) / width;
        const a = s.f.x + u * s.f.w;
        const base = density(letter, u, v) * Math.min(1, (v - 0.2) * 6);
        const pattern =
          Math.cos((a + b) * tau * rate - ph1) +
          Math.cos((a + mask.length / w - b) * tau * rate - ph2);
        const value = Math.round(
          Math.min(171, base * (1 + Math.min(0.5, strength * 1.24) * pattern)),
        );
        for (let c = 0; c < 3; c++)
          data[k + c] = Math.min(190, data[k + c] + value);
      }
    }
  });
}

// Count a screen only when its energy is concentrated on the actual
// ink or in a closed counter. Open kana can enclose a large patch of
// untouched background in the axis-aligned bounding box.
export function screenFootprint(box: TitleIsland, stride: number) {
  const w = box.w + 2,
    mask = new Uint8Array(w * (box.h + 2));
  for (const i of box.indices) {
    const y = Math.floor(i / stride) - box.y + 1;
    mask[y * w + (i % stride) - box.x + 1] = 255;
  }
  visitLetteringCounters(mask, w, (q, size) => {
    for (let i = 0; i < size; i++) mask[q[i]] = 255;
  });
  return (x: number, y: number) =>
    mask[(y - box.y + 1) * w + x - box.x + 1] === 255;
}
