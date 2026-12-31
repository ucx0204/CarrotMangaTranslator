import { measureBrush } from "./ideogramLetteringBrush";
import type { PNG } from "pngjs";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import {
  fraction,
  difference,
  toneAt,
  unpack,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { measureLetteringEffects } from "./ideogramLetteringEffects";
import { percentile, type RGB } from "./ideogramLetteringPixels";

export type LetteringFinish = {
  wire: ReturnType<typeof shadow>;
  geometry: boolean;
  base?: RGB;
  mean: number;
  luma?: Uint32Array;
  line: number;
  grainAngle: boolean;
  width: number;
  scale: number;
  fill: number;
  rim: number;
  body: RGB;
  outer: RGB;
};

export function inkLuminance(v: number) {
  return ((v >>> 16) * 2 + ((v >>> 8) & 255) * 5 + (v & 255)) * 0.125;
}
function residual(img: PNG, i: number) {
  const { data: v, width: w } = img;
  const center = inkLuminance(toneAt(v, i));
  const total =
    inkLuminance(toneAt(v, i - 1)) +
    inkLuminance(toneAt(v, i + 1)) +
    inkLuminance(toneAt(v, i - w)) +
    inkLuminance(toneAt(v, i + w));
  return Math.round(Math.abs(center - total * 0.25));
}

function surface() {
  return {
    mass: 0,
    horizontal: new Uint32Array(256),
    vertical: new Uint32Array(256),
    ink: new Uint32Array(256),
    fill: new Uint32Array(256),
    rim: new Uint32Array(256),
  };
}
// Scan the four sides separately. A repeated dip with bright samples on
// both sides indicates a thin etched edge distinct from the main outline.
function profile() {
  const stride = 32;
  return {
    stride,
    samples: new Uint32Array(4),
    cuts: new Uint32Array(stride * 4),
    tints: new Uint32Array(stride * 3),
    light: new Uint32Array(stride * 3),
    glints: new Uint32Array(4),
  };
}
type Profile = ReturnType<typeof profile>;
type Surface = ReturnType<typeof surface>;
function observe(
  img: PNG,
  p: Profile,
  start: number,
  d: number,
  side: number,
  range: number,
) {
  const data = img.data;
  const across = Math.abs(d) === 1 ? img.width : 1;
  const power = difference(toneAt(data, start - d), toneAt(data, start + d));
  if (
    power < 60 ||
    difference(toneAt(data, start + across), toneAt(data, start - across)) >
      power * 0.63
  )
    return;
  const light = (i: number) => inkLuminance(toneAt(data, start + d * i));
  p.samples[side]++;
  if (light(1) - Math.max(light(-1), light(3)) > 22) p.glints[side]++;
  for (let i = 3; i <= range; i++) {
    const value = light(i);
    if (value > Math.min(light(i - 1), light(i + 1))) continue;
    if (Math.min(light(i + 2), light(i - 2)) - value < 45) continue;
    p.cuts[side * p.stride + i]++;
    for (let j = 0; j < 3; j++) {
      p.tints[i * 3 + j] += data[4 * (start + d * i) + j];
      p.light[i * 3 + j] += data[4 * (start + d * (i + 2)) + j];
    }
  }
}
// Sample interior detail and the edge profile from the same accepted rays
// as the palette. Stop before either end reaches the padded source frame.
function scan(img: PNG, s: InkSample, frame: InkFrame, p: Profile, g: Surface) {
  if (s.width < 6) return;
  const i = s.x + s.y * img.width;
  g.mass++;
  const a = inkLuminance(toneAt(img.data, i));
  g.horizontal[
    Math.round(Math.abs(inkLuminance(toneAt(img.data, i + 1)) - a))
  ]++;
  g.vertical[
    Math.round(Math.abs(inkLuminance(toneAt(img.data, i + img.width)) - a))
  ]++;
  g.ink[Math.round(inkLuminance(s.color))]++;
  g.fill[residual(img, i)]++;
  for (const sign of [-1, 1]) {
    const k = s.step === 1 ? 0 : 2;
    const offset =
      sign === 1 ? Math.ceil(s.width / 2) : Math.floor(s.width / 2);
    const axial = s.step === 1 ? s.x - frame.x : s.y - frame.y;
    const span = s.step === 1 ? frame.w : frame.h;
    const end = (sign === 1 ? span - 1 - axial : axial) - offset;
    if (end < 4) continue;
    const delta = s.step * sign,
      start = i + delta * offset;
    g.rim[residual(img, start + 3 * delta)]++;
    observe(
      img,
      p,
      start,
      delta,
      k + Number(sign > 0),
      Math.min(p.stride - 1, end - 2),
    );
  }
}
// Allow one pixel of variation from antialiasing. Normalize by direction
// so that long vertical stems do not outvote shorter horizontal details.
function edgePeak(p: Profile) {
  let best = 0.17,
    selected = 0;
  for (let i = 4; i < p.stride - 1; i++) {
    let confidence = 0,
      count = 0;
    for (let side = 0; side < 4; side++) {
      const k = side * p.stride + i;
      const n = p.cuts[k] + 0.64 * (p.cuts[k - 1] + p.cuts[k + 1]);
      count += n;
      confidence += n / Math.max(64, p.samples[side]);
    }
    const rate = confidence * 0.25;
    if (rate <= best || count < 52) continue;
    selected = i;
    best = rate;
  }
  return selected;
}
function shadow(p: Profile, scale: number) {
  const selected = edgePeak(p);
  if (!selected) return;
  const axis = [];
  let n = 0,
    sum = 0;
  for (let side = 0; side < 4; side++) {
    let count = 0;
    for (let i = selected - 1; i <= selected + 1; i++) {
      const v = p.cuts[side * p.stride + i];
      count += v;
      n += v;
      sum += v * i;
    }
    axis.push(count / Math.max(32, p.samples[side]));
  }
  const dx = axis[1] - axis[0],
    dy = axis[3] - axis[2],
    m = Math.max(0.01, Math.hypot(dx, dy));
  const tone = (field: Uint32Array) =>
    [0, 1, 2].map(
      (k) =>
        (field[3 * selected + k] +
          field[3 * selected + k - 3] +
          field[3 * selected + k + 3]) /
        n,
    );
  return {
    radius: (sum / n - 0.35) * scale,
    dx: dx / m,
    dy: dy / m,
    directional: m > 0.13,
    shadow: tone(p.tints),
    light: tone(p.light),
    accent:
      Math.max(
        ...p.glints.map((v, i) => (v * 100) / Math.max(45, p.samples[i])),
      ) * 0.01,
  };
}
// A metallic fill alone is insufficient to infer curling calligraphic ends.
// Require a spread of edge angles, paired taper and a clean, smooth silhouette.
function ornamental(img: PNG, p: LetteringPalette) {
  const m = measureBrush(img, p);
  return m.taper > 0.1 && m.spread > 0.3 && m.steep > 0.2 && m.rough < 0.1;
}

export function measureLetteringFinish(
  img: PNG,
  p: LetteringPalette,
  scale: number,
  e: ReturnType<typeof measureLetteringEffects>,
  cast: ReturnType<typeof shadow>,
) {
  if (p.interior || p.samples.length < 96 || p.inks[0].width < 6) return;
  if (!cast && (!e.soft || e.white)) return;
  const g = surface(),
    a = profile();
  for (const s of p.samples) scan(img, s, p.frame, a, g);
  if (g.mass < 96) return;
  const key = cast ?? shadow(a, scale);
  return material(img, p, g, key, scale, e.rim + e.blur - 1);
}
function material(
  img: PNG,
  p: LetteringPalette,
  g: Surface,
  key: ReturnType<typeof shadow>,
  scale: number,
  maximum: number,
): LetteringFinish | undefined {
  const wire = key && key.radius < maximum ? key : undefined;
  const ink = p.inks[0];
  const range = (v: Uint32Array) => percentile(v, 0.975) - percentile(v, 0.025);
  const fill = percentile(g.fill, 0.8),
    rim = percentile(g.rim, 0.8);
  const texture = fill >= 5 && range(g.ink) > 30 && p.inks.length === 1;
  if (!wire && !texture) return;
  const h = percentile(g.horizontal, 0.8),
    v = percentile(g.vertical, 0.8);
  const grainAngle = h > v;
  const line = fraction(
    (Math.max(h, v) / Math.max(1, Math.min(h, v)) - 1) * 1.45,
  );
  return {
    wire,
    geometry: wire && texture ? ornamental(img, p) : false,
    mean: 0,
    line,
    grainAngle,
    width: ink.width * scale,
    scale,
    fill: texture ? Math.min(32, fill) : 0,
    rim: texture ? Math.min(24, rim) : 0,
    body: unpack(ink.color),
    outer: unpack(ink.surround),
  };
}

// Remap the neutral fill by matching percentiles inside opaque strokes.
// A change in glyph coverage must not move the midtone through its outline.
export function mapTones(img: PNG, mask: Uint8Array, style: LetteringFinish) {
  if (!style.luma) return;
  const hist = new Uint32Array(256),
    dst = new Float32Array(256);
  const p = img.data;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 214) continue;
    const k = 4 * i;
    hist[Math.round((p[k] * 2 + p[k + 1] * 5 + p[k + 2]) * 0.125)]++;
  }
  let x = 0,
    y = 0;
  for (let i = 0; i <= 12; i++) {
    const q = (i + 0.125) / 12.25;
    const u = percentile(hist, q),
      v = percentile(style.luma, q);
    if (u <= x) continue;
    for (let t = x; t <= u; t++) dst[t] = y + ((v - y) * (t - x)) / (u - x) - t;
    x = u;
    y = v;
  }
  for (let t = x + 1; t < 256; t++)
    dst[t] = y + ((255 - y) * (t - x)) / (255 - x) - t;
  return dst;
}
