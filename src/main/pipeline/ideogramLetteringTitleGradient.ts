import type { PNG } from "pngjs";
import { registerTitleGradient } from "../runtimeSupport/nativeTitlePrint";
import { tryPalePigment } from "../runtimeSupport/nativeTitleEvidence";
import type { BBox } from "../../shared/textTypes";
import { interpolateInk, letteringColorField } from "./ideogramLetteringColors";
import { toneAt } from "./ideogramLetteringEdges";
import type { RGB } from "./ideogramLetteringPixels";
import { delta } from "./ideogramLetteringTitleEvidence";
import type { columnSamples } from "./ideogramLetteringTitlePanels";

type Samples = ReturnType<typeof columnSamples>;
type Line = BBox & {
  slope?: number;
  ink?: RGB;
  light?: boolean;
  reverse?: boolean;
};
export type TitleGradient = (u: number, v: number, pen: RGB) => Float64Array;
type Cell = BBox & { ink: RGB; gradient?: TitleGradient; angle?: number };
const mass = (a: Samples) => a.reduce((s, p) => s + p.weight, 0);
const light = ([r, g, b]: RGB) => 0.3 * r + 0.5 * g + 0.2 * b;
const gap = (a: RGB, b: RGB) =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const inLine = (line: BBox, x: number, y: number) =>
  x >= line.x && x < line.x + line.w && y >= line.y && y < line.y + line.h;

function average(samples: Samples) {
  const w = mass(samples);
  const rgb: RGB = [0, 0, 0];
  for (const s of samples)
    for (let i = 0; i < 3; i++) rgb[i] += (s.weight * s.rgb[i]) / w;
  return rgb;
}

// Two substantial colours should account for almost all the changed
// stroke centres. Do not promote isolated flecks or gold ornaments.
function pigments(samples: Samples) {
  const groups: Samples[] = [];
  for (const p of samples) {
    const group = groups.find((g) => gap(p.rgb, g[0].rgb) < 54);
    if (group) group.push(p);
    else groups.push([p]);
  }
  const inks = groups
    .map((g) => ({ rgb: average(g), weight: mass(g) }))
    .sort((a, b) => b.weight - a.weight);
  const first = inks[0].rgb;
  const second = inks.find((g) => gap(g.rgb, first) >= 66)?.rgb;
  if (!second) return;
  const main: Samples = [],
    accent: Samples = [];
  for (const p of samples) {
    const a = gap(p.rgb, first),
      b = gap(p.rgb, second);
    if (Math.min(a, b) < 50) (a <= b ? main : accent).push(p);
  }
  const weight = mass(main) + mass(accent);
  if (
    weight < 0.9 * mass(samples) ||
    Math.min(mass(accent), mass(main)) < 0.08 * weight
  )
    return;
  const base = average(main),
    end = average(accent);
  const axis = end.map((v, i) => v - base[i]);
  return {
    main,
    accent,
    base,
    axis,
    norm: axis.reduce((s, x) => s + x * x, 0),
  };
}

type Pair = NonNullable<ReturnType<typeof pigments>>;
function position(data: Buffer, k: number, { base, axis, norm }: Pair) {
  let t = 0;
  for (let c = 0; c < 3; c++) t += (data[k + c] - base[c]) * axis[c];
  t = Math.max(0, Math.min(1, t / norm));
  for (let c = 0; c < 3; c++)
    if (Math.abs(data[k + c] - base[c] - t * axis[c]) > 40) return;
  return t;
}

// Follow one uninterrupted ink stroke from the accent through intermediate
// shades into the base colour. A white break separates different letters.
function crosses(
  src: PNG,
  clean: PNG,
  line: BBox,
  pair: Pair,
  p: Samples[number],
  dx: number,
  dy: number,
) {
  let accent = 0,
    middle = 0,
    base = 0;
  const limit = Math.min(line.h * 0.2, p.width * 2.5 + 4);
  for (let j = 0; j <= limit; j++) {
    const x = p.x + j * dx,
      y = p.y + j * dy;
    if (!inLine(line, x, y)) return false;
    const k = 4 * (y * src.width + x);
    if (delta(k, src, clean) < 55) return false;
    const t = position(src.data, k, pair);
    if (t === undefined) return false;
    if (t >= 0.78) {
      if (middle) return false;
      accent++;
    } else if (t > 0.22) {
      if (accent < 2 || base) return false;
      middle++;
    } else {
      if (middle < 2) return false;
      if (++base >= 3) return true;
    }
  }
  return false;
}

function measuredInks(src: PNG, clean: PNG, line: BBox, samples: Samples) {
  const local = samples.filter((p) => inLine(line, p.x, p.y));
  const marks = local.filter(
    (p) =>
      p.flank &&
      p.opposite &&
      p.width >= 3 &&
      Math.min(light(p.flank), light(p.opposite)) > 181 &&
      light(p.rgb) < 172 &&
      Math.max(...p.rgb) - Math.min(...p.rgb) >= 40 &&
      delta(4 * (p.y * src.width + p.x), src, clean) > 60,
  );
  if (marks.length < 64 || mass(marks) < 0.8 * mass(local)) return;
  const pair = pigments(marks);
  if (!pair) return;
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const votes = pair.accent.filter((p) =>
    directions.some(([dx, dy]) => crosses(src, clean, line, pair, p, dx, dy)),
  );
  const span = (k: "x" | "y") =>
    Math.max(...votes.map((p) => p[k])) - Math.min(...votes.map((p) => p[k]));
  // A rule or a stripe through the text only has extent in one direction.
  if (
    votes.length < 7 ||
    span("x") < line.w * 0.25 ||
    span("y") < line.h * 0.18
  )
    return;
  return [...pair.main, ...pair.accent];
}

export function titleInkGradient(
  field: ReturnType<typeof letteringColorField>,
  left: number,
  width: number,
  base: RGB,
): TitleGradient {
  const colors = { ...field, rows: undefined, split: undefined };
  const rgb = new Float64Array(3);
  const unit = (v: number) => Math.max(0, Math.min(0.9999, v));
  const paint: TitleGradient = (u, v, pen) => {
    interpolateInk(colors, unit(left + u * width), unit(v), rgb);
    for (let c = 0; c < 3; c++) rgb[c] += pen[c] - base[c];
    return rgb;
  };
  return registerTitleGradient(paint, field, left, width, base);
}

// Small reversed type can use a pale accent for one word and white for
// the next. Inspect the exposed cores, since most antialiased edges still
// contain more of the colored stock than of the actual printing ink.
function liftedInk(src: PNG, clean: PNG, i: number) {
  const k = 4 * i,
    p = src.data,
    b = clean.data;
  if (p[k + 3] < 240 || b[k + 3] < 240) return;
  const paper: RGB = [b[k], b[k + 1], b[k + 2]];
  if (Math.max(...paper) - Math.min(...paper) < 65) return;
  const color: RGB = [p[k], p[k + 1], p[k + 2]];
  if (light(color) < 198 || light(color) - light(paper) < 51) return;
  return color;
}

function palePigment(src: PNG, clean: PNG, cell: Cell, slope: number) {
  const native = tryPalePigment(src, clean, cell, slope);
  if (native !== undefined) return native ?? undefined;
  const { x, y, w, h } = cell;
  const samples: RGB[] = [];
  const right = Math.min(src.width, Math.ceil(x + w));
  for (let u = Math.max(0, Math.round(x)); u < right; u++) {
    const top = y + (u - x - w / 2) * slope;
    const bottom = Math.min(src.height, Math.ceil(top + h));
    for (let v = Math.max(0, Math.round(top)); v < bottom; v++) {
      const color = liftedInk(src, clean, v * src.width + u);
      if (color) samples.push(color);
    }
  }
  if (samples.length < Math.max(9, w * h * 0.04)) return;
  samples.sort((a, b) => light(b) - light(a));
  const core = samples.slice(0, Math.max(5, Math.ceil(samples.length * 0.26)));
  const ink: RGB = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const channel = core.map((rgb) => rgb[c]).sort((a, b) => a - b);
    ink[c] = channel[channel.length >> 1];
  }
  if (core.filter((rgb) => gap(ink, rgb) < 24).length >= core.length * 0.68)
    return ink;
}
function whiteInk(ink?: RGB) {
  return ink && Math.min(...ink) >= 246;
}
function lightCaption(src: PNG, clean: PNG, line: Line, cells: Cell[]) {
  if (!whiteInk(line.ink) || cells.length < 2) return;
  const slope = line.slope ?? 0;
  if (Math.abs(slope) > 0.32) return;
  const inks = cells.map((c) => palePigment(src, clean, c, slope));
  if (inks.filter(Boolean).length < cells.length * 0.56) return;
  for (const [i, cell] of cells.entries()) {
    if (!whiteInk(cell.ink)) continue;
    const ink = inks[i];
    if (ink && Math.max(...ink) - Math.min(...ink) >= 36) cell.ink = ink;
    if (!cell.angle && Math.abs(slope) > 0.04) cell.angle = Math.atan(slope);
  }
}

// Measure across the full row but fit the height to each new glyph. Only a
// coarse colour field survives. The sheet supplies all outlines and alpha.
export function applyTitleGradient(
  src: PNG,
  clean: PNG,
  line: Line,
  samples: Samples,
  cells: Cell[],
) {
  if (line.reverse || src.width !== clean.width || src.height !== clean.height)
    return;
  if (line.light) return lightCaption(src, clean, line, cells);
  if (line.slope || line.ink) return;
  const hits = measuredInks(src, clean, line, samples);
  if (!hits) return;
  const field = letteringColorField(
    hits.map(({ x, y, weight }) => ({
      x,
      y,
      weight,
      color: toneAt(src.data, y * src.width + x),
      flank: 0xffffff,
      opposite: 0xffffff,
    })),
    line,
  );
  for (const cell of cells)
    cell.gradient = titleInkGradient(
      field,
      (cell.x - line.x) / line.w,
      cell.w / line.w,
      cell.ink,
    );
}
