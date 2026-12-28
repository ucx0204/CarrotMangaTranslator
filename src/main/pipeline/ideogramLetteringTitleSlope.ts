import type { PNG } from "pngjs";
import {
  difference,
  toneAt,
  unpack,
  type InkFrame,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { contain } from "./ideogramLetteringPlacement";
import {
  measureLetteringEffects,
  letteringDistances,
} from "./ideogramLetteringEffects";
import { measureLetteringTrim } from "./ideogramLetteringTrim";

type Direction = { x: number; y: number; angle: number; width: number };
export type TitleSlope = Direction & {
  palette: LetteringPalette;
  halo: { rim: number; fade: number };
};
function foreground(p: LetteringPalette) {
  const [ink, other] = p.inks;
  if (!ink) return false;
  if (!other) return ink.purity > 0.86 && ink.rim > 0.9;
  return (
    p.inks.length === 2 && other.hue === -2 && other.score < ink.score * 0.25
  );
}
function candidate(p: LetteringPalette) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  return (
    foreground(p) &&
    f.h > 1.4 * f.w &&
    f.h < 2.6 * f.w &&
    f.w >= 128 &&
    ink.hue >= 0 &&
    ink.purity > 0.75 &&
    ink.rim > 0.8 &&
    ink.width >= 9 &&
    Math.min(...unpack(ink.surround)) >= 222
  );
}
// A column needs both the color and a coherent path through the crop.
// Fit the advance to the body of the ink instead of a nearby illustration.
function inkBody(src: PNG, p: LetteringPalette) {
  const { width: w } = src,
    {
      frame: f,
      inks: [ink],
    } = p;
  const field = new Uint8Array(w * src.height);
  const bands = new Uint32Array(10);
  let sx = 0,
    sy = 0,
    n = 0;
  for (let y = 0; y < f.h; y++)
    for (let x = 0; x < f.w; x++) {
      const i = f.x + x + (f.y + y) * w;
      if (
        src.data[4 * i + 3] < 180 ||
        difference(toneAt(src.data, i), ink.color) > 28
      )
        continue;
      field[i] = 255;
      sx += f.x + x;
      sy += f.y + y;
      n++;
      bands[Math.floor((10 * y) / f.h)]++;
    }
  const fill = n / (f.w * f.h);
  if (fill < 0.06 || fill > 0.26 || Math.min(...bands) < n * 0.028) return;
  return { field, x: sx / n, y: sy / n, n };
}
function direction(body: NonNullable<ReturnType<typeof inkBody>>, w: number) {
  const { x, y, field, n } = body;
  let xx = 0,
    yy = 0,
    xy = 0;
  for (let i = 0; i < field.length; i++)
    if (field[i]) {
      const u = (i % w) - x,
        v = Math.floor(i / w) - y;
      xx += u * u;
      yy += v * v;
      xy += u * v;
    }
  const slope = xy / yy;
  if (
    Math.abs(xy) < 0.68 * Math.sqrt(xx * yy) ||
    Math.abs(slope) < 0.19 ||
    Math.abs(slope) > 0.55
  )
    return;
  const projected = new Float32Array(n);
  let j = 0;
  for (let i = 0; i < field.length; i++)
    if (field[i])
      projected[j++] = (i % w) - x - (Math.floor(i / w) - y) * slope;
  projected.sort();
  const span =
    projected[Math.floor(n * 0.99)] - projected[Math.floor(n * 0.01)];
  const fixed = (a: number) => Math.round(100 * a) / 100;
  const angle = (fixed((-Math.atan(slope) * 180) / Math.PI) / 180) * Math.PI;
  return {
    x: fixed(x),
    y: fixed(y),
    angle,
    width: fixed(span) * Math.cos(angle),
  };
}
function separate(p: LetteringPalette, axis: Direction) {
  const [ink, other] = p.inks,
    { angle, x, y, width } = axis;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const inside = (v: { x: number; y: number }) =>
    Math.abs((v.x - x) * c + (v.y - y) * s) < width * 0.66;
  const samples = p.samples.filter((v) => difference(v.color, ink.color) < 54);
  const outside = other
    ? p.samples.filter((v) => difference(v.color, other.color) < 54)
    : [];
  if (
    samples.length < 125 ||
    (other && outside.length < 40) ||
    samples.filter(inside).length < samples.length * 0.95 ||
    outside.filter(inside).length > outside.length * 0.05
  )
    return;
  return { ...p, inks: [ink], samples };
}
function upright(field: Uint8Array, w: number, f: InkFrame, axis: Direction) {
  const { x, y, angle } = axis,
    c = Math.cos(angle),
    s = Math.sin(angle);
  const out = new Uint8Array(field.length);
  for (let v = f.y; v < f.y + f.h; v++)
    for (let u = f.x; u < f.x + f.w; u++) {
      const a = Math.round(x + (u - x) * c - (v - y) * s),
        b = Math.round(y + (v - y) * c + (u - x) * s);
      if (a >= 0 && a < w && b >= 0 && b < field.length / w)
        out[u + v * w] = field[a + b * w];
    }
  return out;
}
// An illustration that happens to share the same ink does not follow
// its contour at several successive offsets. Measure the fall of white
// around the ink instead of widening an isolated hard outline.
function measureHalo(src: PNG, f: InkFrame, body: Uint8Array) {
  const w = src.width;
  const distances = letteringDistances(body, w);
  let dark = 0;
  const total = new Uint32Array(24),
    lit = new Uint32Array(24);
  for (let y = f.y; y < f.y + f.h; y++)
    for (let x = f.x; x < f.x + f.w; x++) {
      const i = x + y * w,
        r = Math.round(distances[i] / 12);
      if (r < 1 || r >= total.length) continue;
      const tone = toneAt(src.data, i);
      if (r <= 3 && difference(tone, 0) < 80) dark++;
      total[r]++;
      if (difference(tone, 0xffffff) <= 20) lit[r]++;
    }
  if (dark < 0.07 * (total[1] + total[2] + total[3])) return;
  return haloProfile(total, lit);
}
function haloProfile(total: Uint32Array, lit: Uint32Array) {
  let rim = 0;
  for (let r = 3; r < total.length; r++) {
    if (total[r] < 80) return;
    if (lit[r] >= total[r] * 0.7) rim = r;
    if (rim >= 5 && lit[r] < total[r] * 0.2) return { rim, fade: r - rim };
  }
}

function hasOffsetShadow(src: PNG, palette: LetteringPalette) {
  const e = measureLetteringEffects(src, palette, 1, true);
  if (!e.white || e.soft) return;
  const trim = measureLetteringTrim(src, palette, 1, e);
  return trim?.wire?.directional;
}
// A narrow black offset against a bright outer halo must be visible
// independently of the stem contrast before changing the reading direction.
export function measureTitleSlope(src: PNG, p: LetteringPalette) {
  if (!candidate(p)) return;
  const body = inkBody(src, p);
  if (!body) return;
  const axis = direction(body, src.width);
  if (!axis) return;
  const f = p.frame;
  if (axis.width < f.w * 0.28 || axis.width > f.w * 0.54) return;
  const palette = separate(p, axis);
  if (!palette) return;
  if (!hasOffsetShadow(src, palette)) return;
  const halo = measureHalo(src, f, body.field);
  if (!halo) return;
  const field = upright(body.field, src.width, f, axis);
  const slope = {
    ...axis,
    palette,
    halo,
    x: axis.x - f.x - f.w * 0.5,
    y: axis.y - f.y - f.h * 0.5,
  };
  return { field, slope };
}

function words(rows: Uint32Array, box: InkFrame, text: string) {
  const single = [{ box, span: 1, offset: 0 }];
  const [left, right] = text.split(" ");
  if (!right) return single;
  const split = left.length / (left.length + right.length);
  const step = box.h / (left.length + right.length);
  let a = 0,
    b = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]) continue;
    const start = i;
    while (i < rows.length && !rows[i]) i++;
    if (i - start > b - a) {
      a = start;
      b = i;
    }
  }
  if (b - a < step * 0.44 || Math.abs((a + b) / 2 - split * box.h) > step * 0.3)
    return single;
  const total = box.h - (b - a) * 0.62;
  return [
    { box: { ...box, h: a }, span: a / total, offset: (0.5 * a) / total - 0.5 },
    {
      box: { ...box, y: box.y + b, h: box.h - b },
      span: (box.h - b) / total,
      offset: 0.5 - (0.5 * (box.h - b)) / total,
    },
  ];
}
export function slopingColumn(
  slope: TitleSlope,
  box: InkFrame,
  rows: Uint32Array,
  text: string,
) {
  const { angle, x, y, palette: p } = slope,
    f = p.frame;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const stem = Math.min(
    slope.width * 1.168,
    slope.width + p.inks[0].width * 1.25,
  );
  // Reserve horizontal room for both ends. Clamping the words
  // independently bends a straight baseline.
  const span = ((f.h * 0.965 - stem * Math.abs(s)) / c) * 1.02;
  const fit = Math.min(
    1,
    Math.max(
      0.72,
      (f.w * 0.976 - 2 * Math.abs(x)) / (stem * c + span * Math.abs(s)),
    ),
  );
  const height = fit * span,
    width = fit * stem;
  const cells = words(rows, box, text).map((part) =>
    contain(
      f,
      x - part.offset * height * s,
      y + part.offset * height * c,
      angle,
      { width, height: height * part.span },
      part.box,
      0.488,
    ),
  );
  return { cells, angle };
}
export function sharpenColumn(mask: Uint8Array, slope?: TitleSlope) {
  if (!slope) return;
  for (let i = 0; i < mask.length; i++)
    mask[i] = Math.max(
      0,
      Math.min(255, Math.round((mask[i] - 127.5) * 1.55 + 127.5)),
    );
}
