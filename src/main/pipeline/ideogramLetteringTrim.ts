import {
  separateLetteringContour,
  templateContour,
  type LetteringOutline,
} from "./ideogramLetteringContour";
import type { measureLetteringEffects } from "./ideogramLetteringEffects";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import type { PNG } from "pngjs";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import {
  fraction,
  difference,
  toneAt,
  type InkSample,
} from "./ideogramLetteringEdges";
import { percentile } from "./ideogramLetteringPixels";

import { inkLuminance } from "./ideogramLetteringSurface";
// A single dark dip, a second white band and a white outer glow are
// different effects. Require the corresponding edge sequence on many
// samples before changing the color or the reach of the first outline.
function profile() {
  return {
    samples: new Uint32Array(4),
    shadows: new Uint32Array(4),
    dark: [0, 0, 0],
    lit: [0, 0, 0],
    widths: new Uint32Array(12),
    sides: new Uint32Array(4),
    near: new Uint32Array(256),
    mid: new Uint32Array(256),
    far: new Uint32Array(256),
  };
}
type Profile = ReturnType<typeof profile>;
function shadow(img: PNG, p: Profile, side: number, start: number, d: number) {
  const data = img.data;
  const light = (i: number) => inkLuminance(toneAt(data, start + i * d));
  const offset = light(-1) < light(0) ? -1 : 0;
  const at = light(offset) < light(1) ? offset : 1;
  if (light(3) < 210 || Math.min(light(-3), light(3)) - light(at) < 72) return;
  p.shadows[side]++;
  for (let j = 0; j < 3; j++) {
    p.dark[j] += data[4 * (start + at * d) + j];
    p.lit[j] += data[4 * (start + 3 * d) + j];
  }
}
// Integrate partial ink at both crossings so that a narrow black line
// measured at a diagonal does not disappear between the two white bands.
function insetWidth(light: (i: number) => number, t: number) {
  const white = Math.max(light(-2), light(t));
  const range = white - light(2);
  let mass = 0;
  for (let j = -2; j <= t; j++) mass += fraction((white - light(j)) / range);
  return Math.min(127, Math.round(12 * mass));
}
function whiteBand(
  img: PNG,
  p: Profile,
  side: number,
  start: number,
  d: number,
  end: number,
) {
  const light = (i: number) => inkLuminance(toneAt(img.data, start + i * d));
  if (light(2) > 66 || light(-2) < 210) return;
  let t = 3;
  while (t < Math.min(end, 10) && light(t) < 200) t++;
  if (t >= 10) return;
  let width = 0;
  while (t + width < Math.min(end, 18) && light(t + width) > 200) width++;
  if (
    width < 2 ||
    width > 8 ||
    t + width + 1 >= end ||
    light(t + width + 1) > 150
  )
    return;
  // The near-light histogram is idle on hard edges. Reuse it for black ink.
  p.near[insetWidth(light, t)]++;
  p.widths[width]++;
  p.sides[side]++;
}
function sample(
  img: PNG,
  palette: LetteringPalette,
  s: InkSample,
  sign: number,
  p: Profile,
  reach: number,
) {
  const { frame: f } = palette,
    { width: w, data } = img;
  const horizontal = s.step === 1,
    d = sign * s.step,
    across = horizontal ? w : 1;
  const offset = sign === 1 ? Math.ceil(s.width / 2) : Math.floor(s.width / 2);
  const axis = horizontal ? s.x - f.x : s.y - f.y,
    span = horizontal ? f.w : f.h;
  const end = (sign === 1 ? span - 1 - axis : axis) - offset;
  if (end < 5) return;
  const start = s.y * w + s.x + d * offset;
  const power = difference(toneAt(data, start + d), toneAt(data, start - d));
  if (
    power < 60 ||
    difference(toneAt(data, start + across), toneAt(data, start - across)) >
      power * 0.68
  )
    return;
  const side = (horizontal ? 0 : 2) + Number(sign > 0);
  p.samples[side]++;
  receive(img, palette.inks[0].hue, p, side, start, d, reach, end);
}
function receive(
  img: PNG,
  hue: number,
  p: Profile,
  side: number,
  start: number,
  d: number,
  reach: number,
  end: number,
) {
  const data = img.data;
  if (reach && end >= reach) {
    const at = (t: number) =>
      Math.round(inkLuminance(toneAt(data, start + d * t)));
    p.near[at(3)]++;
    p.mid[at(Math.round(0.46 * reach))]++;
    p.far[at(reach)]++;
  } else if (!reach && hue === -1) whiteBand(img, p, side, start, d, end);
  else if (!reach) shadow(img, p, side, start, d);
}
function measureShadow(p: Profile) {
  const n = p.shadows.reduce((a, b) => a + b, 0);
  if (n < 48) return;
  const rate = (k: number) => p.shadows[k] / Math.max(48, p.samples[k]);
  const dx = rate(1) - rate(0),
    dy = rate(3) - rate(2),
    length = Math.hypot(dx, dy);
  if (length < 0.49) return;
  return {
    wire: {
      radius: 1.55,
      dx: dx / length,
      dy: dy / length,
      shadow: p.dark.map((v) => v / n),
      light: p.lit.map((v) => v / n),
      directional: true,
      accent: 0,
    },
    inset: 0,
    band: 0,
    bloom: 0,
  };
}
function measureBand(p: Profile, scale: number, width: number) {
  const n = p.sides.reduce((a, b) => a + b, 0);
  const count = p.samples.reduce((a, b) => a + b, 0);
  const [left, right, top, bottom] = p.sides;
  const paired = Math.max(Math.min(left, right), Math.min(top, bottom));
  if (n < 75 || n < count * 0.45 || paired < n * 0.2) return;
  // The crossing test only counts samples above 200 and loses the two
  // partially covered edges. Recover at most one such pixel on a broad stroke.
  const span = Math.min(
    percentile(p.widths, 0.9),
    percentile(p.widths, 0.5) + 1,
  );
  return {
    wire: undefined,
    inset: (percentile(p.near, 0.35) * scale) / 12,
    band: Math.min(span, width * 0.5) * scale,
    bloom: 0,
  };
}
function measureBloom(p: Profile) {
  if (p.far.reduce((a, b) => a + b, 0) < 96) return;
  const low = (hist: Uint32Array) => percentile(hist, 0.22);
  const first = low(p.near),
    middle = low(p.mid),
    last = low(p.far);
  if (first < 227 || middle < 172 || last > first - 54) return;
  return {
    wire: undefined,
    inset: 0,
    band: 0,
    // The relative brightness halfway from the core to the outer rim.
    shoulder: fraction((middle - last) / (first - last)),
    bloom: fraction((middle - 150) / 75) * fraction((first - last - 24) / 65),
  };
}
function eligible(hue: number, soft: boolean, white: boolean, reach: number) {
  if (hue < -1) return false;
  if (soft) return white && reach >= 10;
  return white || hue === -1;
}
export function measureLetteringTrim(
  img: PNG,
  palette: LetteringPalette,
  scale: number,
  { soft, white, blur }: ReturnType<typeof measureLetteringEffects>,
) {
  const {
    inks: [ink],
  } = palette;
  const reach = soft ? Math.round(blur / scale) : 0;
  if (!eligible(ink.hue, soft, white, reach)) return;
  const p = profile();
  for (const s of palette.samples) {
    if (s.width < 6 || difference(s.color, ink.color) > 60) continue;
    sample(img, palette, s, 1, p, reach);
    sample(img, palette, s, -1, p, reach);
  }
  if (soft) return measureBloom(p);
  if (white) return measureShadow(p);
  return measureBand(p, scale, ink.width);
}

// On clean white ink with a second white keyline, a partially transparent
// hairline inside the stroke otherwise receives its own black outline. Never
// close a through-hole, an open notch or a fully transparent counter.
// On measured solid points with no guide counters, tolerate a small
// enclosed hairline if at least four fifths retains partial ink.
function mendLetteringInk(
  mask: Uint8Array,
  w: number,
  band: number,
  buffer: Uint16Array,
  pixels: Uint8Array,
  pointLimit: number,
) {
  if (pixels.byteOffset % 4 || pixels.length !== mask.length * 4) return;
  const marks = new Uint8Array(buffer.buffer, buffer.byteOffset, mask.length);
  for (let i = 0; i < marks.length; i++) marks[i] = Number(mask[i] >= 245);
  const todo = new Uint32Array(pixels.buffer, pixels.byteOffset, mask.length);
  const maximum = Math.min(32, band * 5);
  visitLetteringCounters(
    marks,
    w,
    (queue, n) => {
      if (n > maximum && n > pointLimit) return;
      let faint = 0;
      for (let i = 0; i < n; i++) if (mask[queue[i]] < 32) faint++;
      if (faint && (n > pointLimit || faint > n * 0.2)) return;
      for (let i = 0; i < n; i++) mask[queue[i]] = 255;
    },
    todo,
  );
  pixels.fill(0);
}

function smallPointGap(
  dots: number | undefined,
  outline: LetteringOutline | undefined,
) {
  if (!dots || !outline?.area || outline.holes || outline.components !== dots)
    return 0;
  return Math.min(64, (outline.area / dots) * 0.02);
}
export function matchLetteringOutline(
  mask: Uint8Array,
  w: number,
  model: PNG | undefined,
  paint: {
    brush?: { outline?: LetteringOutline };
    templateOutline?: LetteringOutline;
    dots?: number;
    effects: ReturnType<typeof measureLetteringEffects>;
    trim?: ReturnType<typeof measureLetteringTrim>;
  },
  distances: Uint16Array,
  pixels: Uint8Array,
) {
  if (!model) {
    paint.templateOutline = templateContour(mask, w, distances, pixels);
    return;
  }
  let recovered;
  const band = paint.trim?.band;
  const outline = paint.brush?.outline ?? paint.templateOutline;
  if (outline && !paint.effects.soft && (band || paint.effects.white))
    recovered = separateLetteringContour(
      band ? model.data : undefined,
      mask,
      w,
      outline,
      distances,
      pixels,
    );
  if (band)
    mendLetteringInk(
      mask,
      w,
      band,
      distances,
      pixels,
      smallPointGap(paint.dots, outline),
    );
  // The enclosed gaps often contain gray remnants of the duplicate line.
  // Use measured ink across the reconstructed stroke, including its edge.
  return recovered ? undefined : model;
}

// A model may enlarge each point but leave the correct ink gaps.
// Keep at least a fifth of the narrowest such gap clear after adding
// the white border. Never split connected ink or change the guide.
export function separateDotRims(
  mask: Uint8Array,
  w: number,
  effects: ReturnType<typeof measureLetteringEffects>,
  count?: number,
) {
  if (!count || !effects.white || effects.soft) return;
  let last = -Infinity,
    gap = Infinity,
    runs = 0;
  for (let x = 0; x < w; x++) {
    let i = x;
    while (i < mask.length && mask[i] < 48) i += w;
    if (i >= mask.length) continue;
    if (x !== last + 1) {
      runs++;
      gap = Math.min(gap, x - last - 1);
    }
    last = x;
  }
  const rim = gap * 0.4 - effects.blur;
  if (runs === count && rim >= 1 && rim < effects.rim)
    return { ...effects, rim };
}
