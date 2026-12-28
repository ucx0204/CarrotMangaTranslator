import type { PNG } from "pngjs";
import type { measureBrush } from "./ideogramLetteringBrush";
import { measureSoundRun } from "./ideogramLetteringBrushSpacing";
import {
  difference,
  fraction,
  toneAt,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { bounds } from "./ideogramLetteringPixels";

type Axes = Pick<
  ReturnType<typeof measureBrush>,
  "hx" | "vy" | "rough" | "spread"
>;
type Profile = NonNullable<ReturnType<typeof dryInkProfile>>;
// Both flanks of the black strokes were already checked by the palette.
// A narrow white strip ending close to the ink distinguishes a dry split
// from an open, outlined display face or a large white counter.
function narrow(img: PNG, s: InkSample, sign: number, paper: number) {
  const x = s.step === 1 ? s.x : s.y;
  const length = s.step === 1 ? img.width : img.height;
  const end = Math.min(48, sign < 0 ? x : length - x - 1);
  const start = sign < 0 ? Math.floor(s.width / 2) : Math.ceil(s.width / 2);
  const pos = s.x + s.y * img.width;
  const white = (j: number) =>
    difference(toneAt(img.data, pos + sign * j * s.step), paper) < 85;
  let b = start + 2;
  if (b + 1 >= end || !white(b)) return false;
  let a = b;
  while (a > start - 1 && white(a - 1)) a--;
  while (b < end && white(b)) b++;
  return b < end && b - a < s.width * 0.65;
}
// A pronounced drop across the original run can guide its trailing syllable.
// Use both halves only when each carries substantial evidence.
function fallingRun(p: LetteringPalette, x: number, y: number, unit: number) {
  const middle = p.frame.x + p.frame.w * 0.5;
  function half(last: boolean) {
    const a = measureSoundRun(
      p.samples.filter((s) => s.x >= middle === last),
      unit * 2.14,
    );
    return {
      x: (a.x - p.frame.x) * x,
      y: (a.y - p.frame.y) * y,
      h: a.h * y,
      weight: a.weight,
    };
  }
  const lead = half(false),
    end = half(true);
  if (
    Math.min(lead.weight, end.weight) < (lead.weight + end.weight) * 0.19 ||
    end.h > lead.h * 0.78 ||
    end.y - lead.y < lead.h * 0.17
  )
    return;
  return { lead, end };
}
export function dryInkProfile(src: PNG, p: LetteringPalette, axes: Axes) {
  const { width: unit, surround } = p.inks[0];
  if (
    unit < 7 ||
    unit > 36 ||
    axes.rough < 0.01 ||
    axes.spread < 0.08 ||
    Math.max(axes.vy.concentration, axes.hx.concentration) < 0.32
  )
    return;
  let weight = 0,
    close = 0;
  for (const s of p.samples) {
    weight += 2 * s.weight;
    if (narrow(src, s, 1, surround)) close += s.weight;
    if (narrow(src, s, -1, surround)) close += s.weight;
  }
  if (close <= weight * 0.75) return;
  const m = measureSoundRun(p.samples, unit * 2.14);
  const x = src.width / p.frame.w,
    y = src.height / p.frame.h;
  const slope = (a: Axes["hx"], k: number) =>
    Math.tan((a.angle * Math.PI) / 180) *
    fraction((a.concentration - 0.23) * 5.2) *
    k;
  return {
    unit,
    x: (m.x - p.frame.x) * x,
    y: (m.y - p.frame.y) * y,
    w: m.w * x,
    h: m.h * y,
    fall: m.w * x > 1.44 * m.h * y ? fallingRun(p, x, y, unit) : undefined,
    lean: slope(axes.vy, 0.68),
    tilt: slope(axes.hx, 0.32),
  };
}

// The long pressure variation and finer bristle lines share one local sine table.
function periodic() {
  const cycle = 1024,
    step = cycle / (2 * Math.PI);
  const sine = new Float64Array(cycle + 1);
  for (let i = 0; i <= cycle; i++) sine[i] = Math.sin(i / step);
  const sample = (value: number) => {
    const i = Math.floor(value),
      k = i & (cycle - 1);
    return sine[k] + (sine[k + 1] - sine[k]) * (value - i);
  };
  return {
    sin: (x: number) => sample(x * step),
    cos: (x: number) => sample(x * step + 0.25 * cycle),
  };
}

type Box = ReturnType<typeof bounds>;
function placement(b: Box, w: number, h: number, p: Profile, rim: number) {
  // Leave the run in place when it already fills the measured envelope.
  const gain = fraction((Math.max(p.w / b.w, p.h / b.h) - 1.064) * 13);
  const cap = Math.min(18, p.unit) * gain;
  const reserve = rim + 2 + cap * 0.405;
  const scale = (length: number, span: number, limit: number) =>
    length > span * 1.112
      ? Math.max(
          1,
          Math.min(1.27, (limit - 2.5 * reserve) / span, length / span),
        )
      : 1;
  const sx = scale(p.w, b.w, w),
    sy = scale(p.h, b.h, h);
  const width = sx * b.w,
    height = sy * b.h;
  const shear = (s: number, room: number, span: number) =>
    Math.sign(s) *
    Math.min(
      0.165,
      Math.abs(s) * gain,
      (Math.max(0, room - 2 * reserve) * 0.95) / span,
    );
  const lean = shear(p.lean, w - width, height),
    tilt = shear(p.tilt, h - height, width);
  const pitch = (edge: number) =>
    Math.min(cap, Math.max(0, edge - reserve) * 0.57) * 0.69;
  const ax = pitch(Math.min(b.x, w - b.x - b.w)),
    ay = pitch(Math.min(b.y, h - b.y - b.h));
  const cx = b.x + 0.5 * b.w,
    cy = b.y + 0.5 * b.h;
  const center = (
    pos: number,
    target: number,
    extent: number,
    size: number,
  ) => {
    if (!gain) return pos;
    const bound = Math.min(size * 0.5, reserve + 0.5 * extent);
    return Math.max(
      bound,
      Math.min(size - bound, pos + 0.87 * gain * (target - pos)),
    );
  };
  const tx = center(cx, p.x, width + Math.abs(lean) * height, w);
  const ty = center(cy, p.y, height + Math.abs(tilt) * width, h);
  return {
    move: gain > 0,
    ax,
    ay,
    apply(x: number, y: number, dx: number, dy: number, out: Float64Array) {
      out[0] = cx + (x - tx + lean * (y - ty) + dx) / sx;
      out[1] = cy + (y - ty - tilt * (x - tx) + dy) / sy;
    },
  };
}
// When the existing body is taller and narrower than a low, falling run,
// let the stroke angle decay towards the tail. Keep one continuous map for
// all the jamo, their counters, and the matching model color samples.
function falling(b: Box, w: number, p: Profile) {
  if (!p.fall || b.h <= p.h * 1.12 || p.w <= b.w * 1.06 || b.w < b.h * 1.3)
    return;
  const { lead, end } = p.fall;
  const cx = b.x + b.w * 0.5,
    cy = b.y + b.h * 0.5,
    tx = (lead.x + end.x) * 0.5;
  const sx = Math.min(1.08, 1 + (p.w / b.w - 1) * 0.75);
  const reach = Math.min((end.x - tx - p.w * 0.25) * 0.43, p.unit * 0.46);
  const lean = Math.min(0.165, Math.max(-0.165, p.lean)),
    tilt = Math.min(0.15, Math.max(-0.15, p.tilt));
  const amp = Math.min(18, p.unit) * 0.69;
  return {
    move: true,
    ax: amp,
    ay: amp,
    apply(x: number, y: number, dx: number, dy: number, out: Float64Array) {
      const a = fraction((x / w - 0.36) * 3.8),
        z = a * a * (3 - 2 * a);
      const sy = Math.max(
        0.68,
        1 + (lead.h / b.h - 1) * 0.59 + ((end.h - lead.h) / b.h) * 0.31 * z,
      );
      const ty = cy + (lead.y - cy) * 0.64 + z * (end.y - lead.y) * 0.27;
      const drift =
        lean * ((y - ty) * (1 - z * 0.51) - z * Math.max(0, y - ty));
      const drop = tilt * ((x - tx) * 0.5 + (x - tx - 0.2 * w) * z);
      out[0] = cx + (x - tx - z * reach + drift + dx) / sx;
      out[1] = cy + (y - ty - drop + dy) / sy;
    },
  };
}
export function projectDryInk(
  mask: Uint8Array,
  w: number,
  p: Profile,
  rim: number,
  split: boolean,
) {
  const h = mask.length / w,
    b = bounds(mask, w, h);
  const plan =
    falling(b, w, p) ?? (split ? undefined : placement(b, w, h, p, rim));
  if (!plan) return;
  const { sin, cos } = periodic();
  const { ax, ay, move } = plan;
  const point = new Float64Array(2);
  const project = (x: number, y: number) => {
    const t = x / p.unit,
      s = y / p.unit;
    const dx =
      ax *
      (sin(0.46 * s + 0.31 * t - 3.2) * 0.22 + cos(0.21 * t + 0.15 * s) * 0.13);
    const dy =
      ay *
      (cos(0.47 * t - 0.19 * s + 3.4) * 0.24 + sin(0.17 * t + 0.31 * s) * 0.22);
    plan.apply(x, y, dx, dy, point);
    return point;
  };
  return { project, move, sin, cos };
}
