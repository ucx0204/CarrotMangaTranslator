import {
  tryDryGrain,
  tryGrainPrint,
} from "../runtimeSupport/nativeSoundLayout";
import type { PNG } from "pngjs";
import { noise } from "./ideogramLetteringWear";
import { checkedPen } from "./ideogramLetteringSoundPen";
import type { SoundInk } from "./ideogramLetteringSoundInk";
export type Grain = { vertical: boolean; strip: Float32Array; length: number };
const bands = 24;

// A dry-brush gap is backed by more ink on the far side. Ordinary
// contours and the two sides of a single hairline do not qualify.
function streak(data: PNG["data"], k: number, dx: number, dy: number) {
  const center = data[k];
  const v = (data[k - dx] + data[k + dx]) / 2 - center;
  if (v < 68 || Math.abs((data[k - dy] + data[k + dy]) / 2 - center) > 20)
    return false;
  return data[k - 2 * dx] < 168 && data[k + 2 * dx] < 168;
}
function bristles(src: PNG) {
  const { width: w, height: h, data } = src;
  let black = 0;
  const a: number[] = [],
    b: number[] = [];
  for (let i = w * 6; i < w * (h - 6); i++) {
    const x = i % w;
    if (x < 6 || x >= w - 6) continue;
    const k = 4 * i + 1;
    if (data[k] < 100) black++;
    if (data[k] > 190) continue;
    for (let s = 4; s <= 12; s += 4) {
      if (streak(data, k, s, w * s)) {
        a.push(i, s / 4);
        break;
      }
      if (streak(data, k, w * s, s)) {
        b.push(i, s / 4);
        break;
      }
    }
  }
  const vertical = a.length > b.length;
  const hits = vertical ? a : b,
    other = vertical ? b : a;
  const narrow = Math.max(black * 0.04, other.length * 8, w * h * 0.007);
  const broad = Math.max(0.12 * black, other.length * 4, w * h * 0.011);
  if (hits.length < Math.min(narrow, broad)) return;
  return { vertical, hits };
}
// Scan for light fibres bordered by two dark bristles. Their pitch
// is independent of the stroke width, especially in a fat dry mark.
// A lone gap between two strokes is insufficient evidence.
function grooves(src: PNG, vertical: boolean, length: number, along: number) {
  const strip = new Float32Array(length * bands);
  const span = Math.min(14, Math.max(5, Math.round(length * 0.019)));
  const axis = vertical ? 4 : src.width * 4;
  const step = vertical ? src.width * 4 : 4;
  for (let y = 0; y < along; y++) {
    const row = Math.floor((y * bands) / along);
    for (let x = span; x < length - span; x++) {
      const k = y * step + x * axis + 1;
      const value = valley(src.data, k, axis, span);
      strip[row * length + x] += (value * bands) / along;
    }
  }
  return strip;
}
function valley(data: PNG["data"], k: number, axis: number, span: number) {
  if (data[k] < 68) return 0;
  let left = 255,
    right = 255;
  for (let d = 1; d <= span; d++) {
    left = Math.min(left, data[k - d * axis]);
    right = Math.min(right, data[k + d * axis]);
  }
  return Math.max(0, (data[k] - Math.max(left, right) - 35) / 220);
}

function repeat(strip: Float32Array, length: number, at: number) {
  const r = Math.min(52, Math.round(length * 0.085));
  const x = at % length;
  let count = 0;
  let dark = true;
  for (
    let i = at - Math.min(x, r);
    i <= at + Math.min(r, length - 1 - x);
    i++
  ) {
    if (strip[i] < 0.1) dark = true;
    if (strip[i] > 0.21 && dark) {
      dark = false;
      count++;
    }
  }
  return Math.min(1, Math.max(0, (count - 1) * 0.57));
}

// Preserve the spacing of the fibres and the rows where the pen runs
// dry. Keep no source pixels or contours in the Korean layer.
export function dryGrain(src: PNG): Grain | undefined {
  const native = tryDryGrain(src);
  if (native !== undefined) return native ?? undefined;
  const brush = bristles(src);
  if (!brush) return;
  const { vertical, hits } = brush;
  const { width: w, height: h } = src,
    length = vertical ? w : h;
  const along = vertical ? h : w;
  const strip = new Float32Array(length * bands);
  const scale = (2.4 * bands) / along;
  for (let i = 0; i < hits.length; i += 2) {
    const x = hits[i] % w,
      y = Math.floor(hits[i] / w);
    const row = Math.floor(((vertical ? y : x) * bands) / along);
    const k = row * length + (vertical ? x : y),
      step = hits[i + 1];
    strip[k - step] += scale;
    strip[k + step] += scale;
  }
  const lines = grooves(src, vertical, length, along);
  for (let i = 0; i < strip.length; i++) {
    const lift = lines[i] > 0.04 ? repeat(lines, length, i) : 0;
    strip[i] = Math.min(1, Math.max(strip[i], lines[i] * 2.25 * lift));
  }
  return { vertical, strip, length };
}
// Compare model ink and the approved mask before taking texture from
// inference. Only pigment varies within the confirmed strokes; unverified
// radicals from a copied reference can never be pasted onto the page.
function modelGrain(mask: PNG, model?: PNG) {
  if (!model) return;
  const { width: w, height: h, data } = model;
  let body = 0,
    ink = 0,
    common = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i =
        Math.floor((y * mask.height) / h) * mask.width +
        Math.floor((x * mask.width) / w);
      const a = mask.data[i * 4 + 3] > 127,
        b = data[(y * w + x) * 4 + 1] < 156;
      if (a) body++;
      if (b) ink++;
      if (a && b) common++;
    }
  if (!common || common < 0.34 * (body + ink)) return;
  return (x: number, y: number) => {
    const i =
      Math.floor((y * h) / mask.height) * w + Math.floor((x * w) / mask.width);
    return data[4 * i + 1] / 255;
  };
}
// Move the bristle pattern along with the Hangul strokes. Only estimate
// a single translation, keeping neighbouring fibres and their ends together.
function grainOffset(mask: PNG, { vertical, strip, length }: Grain) {
  const { width: w, height: h, data } = mask;
  const tile = new Float32Array(bands * bands);
  const body = new Uint32Array(tile.length);
  let total = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] < 128) continue;
    const x = i % w,
      y = (i - x) / w;
    const u = Math.floor((vertical ? x / w : y / h) * bands);
    const v = Math.floor((vertical ? y / h : x / w) * bands);
    body[u + bands * v]++;
    total++;
  }
  for (let i = 0; i < strip.length; i++)
    tile[Math.floor((i * bands) / length)] += (strip[i] * bands) / length;
  function match(x: number, y: number) {
    let gain = 0;
    for (let j = 0; j < body.length; j++) {
      const u = (j % bands) + x;
      if (u >= 0 && u < bands) gain += body[j] * (tile[j + x + y * bands] ?? 0);
    }
    return gain / Math.max(1, total) - Math.hypot(x, y) * 0.002;
  }
  let best = 0,
    here = 0,
    du = 0,
    dv = 0;
  for (let x = -8; x <= 8; x++)
    for (let y = -8; y <= 8; y++) {
      const score = match(x, y);
      if (!x && !y) here = score;
      if (score > best) {
        best = score;
        du = Math.round((x * length) / bands);
        dv = y;
      }
    }
  const blend = Math.min(0.96, Math.max(0, (best - here - 0.008) * 31));
  return (u: number, v: number) => {
    const x = u + du;
    return x < 0 || x >= length
      ? 0
      : (strip[(v + dv) * length + x] ?? 0) * blend;
  };
}

export function dryPrint(layer: PNG, mask: PNG, grain: Grain, model?: PNG) {
  if (tryGrainPrint(layer, mask, grain, model)) return layer;
  const { vertical, strip, length } = grain;
  const sample = modelGrain(mask, model);
  const offset = grainOffset(mask, { vertical, strip, length });
  const fibre = (u: number, v: number) =>
    Math.max(strip[v * length + u], offset(u, v));
  const { width: w, height: h, data } = layer;
  const along = vertical ? h : w;
  for (let i = 0; i < w * h; i++) {
    const k = 4 * i;
    if (mask.data[k + 3] < 32) continue;
    const x = i % w,
      y = (i - x) / w;
    const u = Math.min(
      length - 1,
      Math.floor(
        vertical ? ((x + 0.5) * length) / w : ((y + 0.5) * length) / h,
      ),
    );
    const v = Math.max(0, (((vertical ? y : x) + 0.5) * bands) / along - 0.5);
    const a = Math.floor(v),
      b = Math.min(bands - 1, a + 1);
    const amount = fibre(u, a) * (1 - v + a) + fibre(u, b) * (v - a);
    const grain =
      amount * (0.79 + noise(i) * 0.34 + noise((x >> 1) + (y >> 1) * w) * 0.22);
    const loss = Math.min(
      1,
      Math.max(0, sample ? grain * 0.94 + sample(x, y) * 0.31 : grain),
    );
    for (let j = 0; j < 3; j++)
      data[k + j] = Math.round(data[k + j] + (255 - data[k + j]) * loss * 0.88);
  }
  return layer;
}

export function grainBrush(ink: SoundInk, text: string, grain: Grain) {
  const tilt = Math.max(
    -0.19,
    Math.min(0.14, (-ink.stats.theta * Math.PI) / 180),
  );
  const dark = grain.strip.reduce((v, n) => v + n, 0) / grain.strip.length;
  return checkedPen(
    text,
    {
      tilt,
      lean: tilt * 0.58,
      thickness: 16,
      taper: 0.62,
      bend: 0.69,
      rough: Math.min(0.9, 0.23 + dark * 4),
      dry: 0.59,
      round: 0.43,
      sharp: 0.45,
    },
    16,
  );
}
