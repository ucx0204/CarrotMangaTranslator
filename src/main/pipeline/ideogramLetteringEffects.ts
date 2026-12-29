import type { PNG } from "pngjs";
import { tryInkDistances } from "../runtimeSupport/nativeRaster";
import { percentile, type RGB } from "./ideogramLetteringPixels";
import {
  difference,
  fraction,
  toneAt,
  unpack,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";

function outside(
  { data: p, width: w }: PNG,
  frame: InkFrame,
  first: number,
  step: number,
  limit: number,
) {
  const color = toneAt(p, first);
  for (let n = 1; n <= limit - 2; n++) {
    const i = first + step * n,
      x = i % w,
      y = Math.floor(i / w);
    if (
      x < frame.x ||
      x >= frame.x + frame.w ||
      y < frame.y ||
      y >= frame.y + frame.h
    )
      break;
    if (difference(toneAt(p, i), color) > 45) {
      const sharp = difference(toneAt(p, i - step), toneAt(p, i + step));
      return { distance: n + 2, sharp };
    }
  }
  return { distance: limit, sharp: 0 };
}

// A broad colored glow can outlast the thin rim that the first color
// transition measures. Check both sides of both axes before using it.
function columnGlow(
  img: PNG,
  p: LetteringPalette,
  scale: number,
  verticalTitle: boolean,
) {
  if (!verticalTitle || !p.narrow || p.inks.length !== 1 || p.inks[0].hue < 0)
    return;
  const {
    frame: f,
    inks: [ink],
  } = p;
  const reach = Math.round(ink.width * 1.45);
  if (reach < 6 || reach > f.w * 0.18) return;
  const { good, total, sides, hist } = glowSamples(img, p, reach);
  if (good < Math.max(48, total * 0.22) || Math.min(...sides) < 6) return;
  const rgb = hist.map((h) => percentile(h, 0.5)) as RGB;
  const tone = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
  if (difference(tone, ink.surround) < 22) return;
  return { rgb, width: ink.width * scale };
}

export function printedGlow(src: PNG, p: LetteringPalette) {
  const [ink] = p.inks;
  const reach = Math.round(ink.width * 1.5);
  const { good, total, sides, hist } = glowSamples(src, p, reach);
  if (good < Math.max(120, total * 0.34) || Math.min(...sides) < 18) return;
  const [r, g, b] = hist.map((h) => percentile(h, 0.5));
  if (difference((r << 16) | (g << 8) | b, ink.surround) < 16) return;
  return Math.min(p.frame.h * 0.16, ink.width * 2.55);
}
function glowSamples(img: PNG, p: LetteringPalette, reach: number) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  const hist = [
    new Uint32Array(256),
    new Uint32Array(256),
    new Uint32Array(256),
  ];
  const sides = new Uint32Array(4);
  let total = 0,
    good = 0;
  for (const s of p.samples) {
    if (s.weight < 0.2 || difference(s.color, ink.color) > 50) continue;
    for (const sign of [-1, 1]) {
      const step = s.step * sign;
      const offset =
        sign === 1 ? Math.ceil(s.width / 2) : Math.floor(s.width / 2) + 1;
      const start = s.y * img.width + s.x + step * offset;
      if (!clearRay(s, f, sign, offset + reach)) continue;
      total++;
      const color = glowRay(img.data, start, step, reach, ink);
      if (!color) continue;
      for (let i = 0; i < 3; i++) hist[i][color[i]]++;
      sides[(s.step === 1 ? 0 : 2) + Number(sign > 0)]++;
      good++;
    }
  }
  return { good, total, sides, hist };
}
function clearRay(s: InkSample, f: InkFrame, sign: number, length: number) {
  const axis = s.step === 1 ? s.x - f.x : s.y - f.y,
    span = s.step === 1 ? f.w : f.h;
  return (sign === 1 ? span - 1 - axis : axis) >= length;
}

function glowRay(
  p: Uint8Array,
  start: number,
  step: number,
  reach: number,
  ink: LetteringPalette["inks"][number],
) {
  const near = toneAt(p, start + 2 * step),
    middle = toneAt(p, start + step * Math.floor(reach * 0.65)),
    far = toneAt(p, start + step * reach);
  if (
    difference(near, ink.surround) > 62 ||
    difference(middle, far) > 50 ||
    difference(far, ink.surround) > 94 ||
    difference(far, ink.color) < 105
  )
    return;
  const color = unpack(far);
  if (Math.max(...color) - Math.min(...color) >= 92) return color;
}

type Effects = {
  rim: number;
  blur: number;
  soft: boolean;
  white: boolean;
  glow?: NonNullable<ReturnType<typeof columnGlow>>;
};

// Estimate the width to the next color transition along each ray. A soft
// ramp, or a broad bright band on both sides, suggests falloff beyond the rim.
export function measureLetteringEffects(
  img: PNG,
  p: LetteringPalette,
  scale: number,
  verticalTitle = false,
  face?: { halo?: number },
): Effects {
  if (face?.halo)
    return {
      rim: scale * 0.8,
      blur: scale * face.halo,
      soft: true,
      white: false,
    };
  const glow = columnGlow(img, p, scale, verticalTitle);
  if (glow)
    return {
      glow,
      rim: scale * 0.5,
      blur: glow.width * 2,
      soft: true,
      white: false,
    };
  return measuredRim(img, p, scale);
}
function measuredRim(img: PNG, p: LetteringPalette, scale: number): Effects {
  const { frame, inks } = p;
  const short = Math.min(frame.w, frame.h);
  const limit = Math.min(36, Math.max(7, Math.round(short * 0.12)));
  const { radius, widths, jumps } = edgeWidths(img, p, limit);
  const white = Math.min(...unpack(inks[0].surround)) > 202;
  // A band that never changes on plain paper is paper, not a wide glow.
  if ((!p.noise || p.interior) && radius === limit)
    return { rim: 0, blur: 0.5, soft: false, white };
  const soft =
    percentile(jumps, 0.5) < 64 ||
    (radius > inks[0].width * 1.2 && percentile(widths, 0.75) > radius * 1.3);
  const colored = !white && !inks[0].light;
  const core =
    Math.max(1, Math.min(inks[0].width * 0.53, short * 0.03, radius * 0.77)) *
    scale;
  const rim = soft ? core * (colored ? 1 : 0.4) : core * 0.95;
  const blur = soft
    ? Math.max(1, Math.min(short * 0.075, radius * 1.38) * scale)
    : 1.4;
  return { rim, blur, soft, white };
}

function edgeWidths(
  img: PNG,
  { samples, frame }: LetteringPalette,
  limit: number,
) {
  const widths = new Uint32Array(limit + 1),
    jumps = new Uint32Array(256);
  const observations = new Uint32Array((limit + 1) * 256);
  for (const ray of samples) {
    if (ray.weight <= 0.22) continue;
    const start =
      ray.y * img.width + ray.x - Math.floor(ray.width / 2) * ray.step;
    for (const sign of [-1, 1]) {
      const first = start + (sign < 0 ? -2 : ray.width + 2) * ray.step;
      const next = outside(img, frame, first, sign * ray.step, limit);
      const weight = Math.round(255 * ray.weight);
      widths[next.distance] += weight;
      observations[next.distance * 256 + next.sharp] += weight;
    }
  }
  const radius = percentile(widths, 0.32);
  for (let i = 0; i <= Math.min(limit, radius * 1.7); i++)
    for (let j = 0; j < 256; j++) jumps[j] += observations[i * 256 + j];
  return { radius, widths, jumps };
}

// Distance from model alpha, in twelfths of a pixel. Partial coverage starts
// between zero and one pixel. Keep edges graded after a downsample. Once the
// outline is complete, reuse the same storage for depth inside the ink.
export function letteringDistances(
  mask: Uint8Array,
  w: number,
  d: Uint16Array = new Uint16Array(mask.length),
  inside = false,
) {
  if (tryInkDistances(mask, w, d, inside)) return d;
  for (let i = 0; i < d.length; i++) {
    const a = inside ? 255 - mask[i] : mask[i];
    d[i] = a >= 48 ? Math.round(((255 - a) * 12) / 255) : 4096;
  }

  // Sweep the same four neighbors in opposite scan orders.
  const end = d.length - w - 2;
  function sweep(first: number, step: number) {
    const row = w * step;
    for (let i = first; i >= w + 1 && i <= end; i += step) {
      const x = i % w;
      if (x === 0 || x === w - 1) continue;
      d[i] = Math.min(
        d[i],
        d[i - step] + 12,
        d[i - row] + 12,
        d[i - row - 1] + 17,
        d[i - row + 1] + 17,
      );
    }
  }
  sweep(w + 1, 1);
  sweep(end, -1);
  return d;
}

type PrintedEdge = { color: RGB; rise: number };
type PrintedEdges = { colors: PrintedEdge[]; pressure: number };

// Measure the narrow transition from the ink to its rim. Comparing with
// the distant paper would mistake a luminous halo for a blurred letter.
function edgeRise(img: PNG, center: number, step: number) {
  const p = img.data;
  const a = toneAt(p, center - 2 * step),
    b = toneAt(p, center - step),
    m = toneAt(p, center),
    d = toneAt(p, center + step),
    e = toneAt(p, center + 2 * step);
  const span = difference(a, e);
  const noise = Math.max(difference(a, b), difference(d, e));
  if (span < 96 || noise > 0.3 * span) return 0;
  const change = Math.max(difference(b, m), difference(m, d));
  return Math.min(255, Math.round((255 * change) / span));
}
function measuredRise(img: PNG, samples: InkSample[], color: number) {
  const bins = new Uint32Array(256);
  let total = 0;
  for (const s of samples) {
    if (s.width < 5 || s.weight <= 0.2 || difference(s.color, color) >= 44)
      continue;
    const i = s.y * img.width + s.x - Math.floor(s.width / 2) * s.step;
    const a = edgeRise(img, i, s.step),
      b = edgeRise(img, i + s.width * s.step, s.step);
    bins[a]++;
    bins[b]++;
    total += 2;
  }
  if (total < 96 || bins[0] > total * 0.45) return 0;
  bins[0] = 0;
  return percentile(bins, 0.5) / 255;
}
export function measureTitleEdges(
  img: PNG,
  p: LetteringPalette,
  soft: boolean,
  face: { fineContrast?: number } = {},
) {
  if (!soft) return;
  const result: PrintedEdge[] = [];
  for (const { color } of p.inks) {
    const rise = measuredRise(img, p.samples, color);
    if (rise > 0.49) result.push({ color: unpack(color), rise });
  }
  if (!result.length) return;
  // Require independent downstroke evidence in both inks. A heading
  // with a second color supplied by a background gets no extra weight.
  const pressure =
    result.length === 2 ? fraction((face.fineContrast ?? 0) - 3) : 0;
  return { colors: result, pressure };
}
function targetRise(edges: PrintedEdge[], rgb: Float64Array) {
  let target = 0;
  for (const { color, rise } of edges) {
    const d = Math.max(
      Math.abs(rgb[0] - color[0]),
      Math.abs(rgb[1] - color[1]),
      Math.abs(rgb[2] - color[2]),
    );
    target = Math.max(
      target,
      Math.min(0.95, 5.5 * (rise - 0.4)) * fraction((124 - d) / 72),
    );
  }
  return target;
}
function compensate(
  raw: number,
  target: number,
  depth: number,
  m: Uint8Array,
  i: number,
  w: number,
) {
  const reach = Math.min(m[i - 2], m[i + 2], m[i - 2 * w], m[i + 2 * w]);
  const peak = Math.max(m[i - 2], m[i + 2], m[i - 2 * w], m[i + 2 * w]);
  if (reach >= 128 || peak < 128) return raw;
  const gx = m[i + 1] - m[i - 1],
    gy = m[i + w] - m[i - w];
  const g = Math.sqrt(gx * gx + gy * gy) / 510;
  const gain = Math.min(2.8, target / Math.max(g, 0.29));
  if (gain <= 1) return raw;
  const shifted = fraction(0.5 + gain * (raw - 0.5));
  const value = raw + 0.84 * (shifted - raw);
  // Retain low coverage against light paper so narrow decorative gaps
  // still see the same dark boundary.
  if (depth < 64) return value;
  return Math.max(Math.min(raw, 41 / depth), value);
}

// The local edge normal determines whether the source would use a
// downstroke or a crossbar. Diagonals keep their original proportions.
function adjustStem(
  m: Uint8Array,
  i: number,
  w: number,
  raw: number,
  strength: number,
) {
  const x = i % w;
  if (Math.min(x, w - 1 - x) < 3 || Math.min(i, m.length - 1 - i) < 3 * w)
    return raw;
  const t = m[i - w],
    b = m[i + w],
    l = m[i - 1],
    r = m[i + 1];
  const a = m[i - w - 1],
    c = m[i - w + 1],
    e = m[i + w - 1],
    z = m[i + w + 1];
  const dx = c - a + 2 * (r - l) + z - e,
    dy = e - a + 2 * (b - t) + z - c;
  const axis = (dx * dx - dy * dy) / (dx * dx + dy * dy + 200 * 200);
  const step = axis < 0 ? Math.sign(b - t) * w : Math.sign(r - l);
  const cross = axis < 0 ? 1 : w;
  // Require continuous ink along the stroke and clear paper opposite.
  // Do not bridge the gap between two letters or fill a narrow counter.
  const ink = Math.min(
    m[i + step],
    m[i + step - cross],
    m[i + step + cross],
    m[i + step - 2 * cross],
    m[i + step + 2 * cross],
  );
  const outer = i - 2 * step;
  const paper = Math.max(
    m[outer],
    m[outer - step],
    m[outer - cross],
    m[outer + cross],
  );
  const gain =
    strength *
    fraction((ink - 191) / 64) *
    fraction((64 - paper) / 64) *
    fraction((m[i + 2 * step] - 64) / 128);
  if (axis < 0) {
    // Leave an already thin crossbar alone.
    const mass = raw + (t + b + m[i - 2 * w] + m[i + 2 * w]) / 255;
    const low = Math.min(raw, Math.min(t, b) / 255);
    return (
      raw + 0.65 * gain * -axis * fraction((mass - 2.15) / 0.75) * (low - raw)
    );
  }
  const high = Math.max(raw, Math.max(l, r) / 255);
  return raw + 0.39 * gain * axis * (high - raw);
}
export function titleCoverage(
  edges: PrintedEdges,
  raw: number,
  rgb: Float64Array,
  m: Uint8Array,
  i: number,
  w: number,
) {
  if (raw <= 0 || (raw >= 1 && !edges.pressure)) return raw;
  const target = targetRise(edges.colors, rgb);
  if (
    !target ||
    i < 2 * w ||
    i >= m.length - 2 * w ||
    i % w < 2 ||
    (i % w) + 2 >= w
  )
    return raw;
  const depth = 255 - Math.min(rgb[0], rgb[1], rgb[2]);
  const initial = compensate(raw, target, depth, m, i, w);
  // Keep the same low-coverage silhouette and the room used for ornaments.
  const floor = Math.max(0.36, 43 / Math.max(1, depth));
  if (!edges.pressure || initial <= floor) return initial;
  const shifted = adjustStem(m, i, w, raw, edges.pressure);
  // A darkened fringe must fade back into the thin end of a downstroke.
  // Reapplying the full edge compensation here produces visible stair steps.
  const delta =
    shifted < raw
      ? compensate(shifted, target, depth, m, i, w) - initial
      : shifted - raw;
  const factor = fraction((initial - floor) / 0.3);
  return Math.max(floor, Math.min(1, initial + factor * delta));
}
