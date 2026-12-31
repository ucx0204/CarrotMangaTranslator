import { PNG } from "pngjs";
import {
  tryColumnShadow,
  tryModelPen,
  tryTitleCell,
} from "../runtimeSupport/nativeTitlePrint";
import type { BBox } from "../../shared/textTypes";
import type { RGB } from "./ideogramLetteringPixels";
import { letteringDistances } from "./ideogramLetteringEffects";
import { byte } from "./ideogramLetteringColors";
import type { TitleGradient } from "./ideogramLetteringTitleGradient";
import type { columnSamples } from "./ideogramLetteringTitlePanels";

export type ColumnCell = BBox & {
  angle?: number;
  ink: RGB;
  glow: number;
  halo?: RGB;
  paperEdge?: boolean;
  gradient?: TitleGradient;
  panel?: BBox;
};
type InkSample = ReturnType<typeof columnSamples>[number];

// Ink pairs vote only when their two edges enclose a consistent stroke.
// Smooth gradients on the illustration must not decide the face or tone.
function inkGroups(samples: InkSample[]) {
  const groups = new Map<number, { weight: number; size: number; rgb: RGB }>();
  for (const s of samples) {
    const rgb = s.rgb,
      k = s.hue === -3 && rgb[1] > 130 ? -4 : s.hue;
    const entry = groups.get(k) ?? {
      weight: 0,
      size: 0,
      rgb: [0, 0, 0] as RGB,
    };
    entry.weight += s.weight;
    entry.size += s.weight * s.width;
    for (let i = 0; i < 3; i++) entry.rgb[i] += s.weight * rgb[i];
    groups.set(k, entry);
  }
  const total = samples.reduce((sum, s) => sum + s.weight, 0);
  return Array.from(groups, ([id, g]) => ({
    id,
    share: g.weight / total,
    width: g.size / g.weight,
    rgb: g.rgb.map((n) => byte(n / g.weight)) as RGB,
  })).sort((a, b) => b.share - a.share);
}

function tone(groups: ReturnType<typeof inkGroups>, reverse: boolean) {
  const bright = groups.find((g) => g.id === -1);
  const silver = groups.find((g) => g.id === -4);
  const accent = groups.find((g) => g.id >= 0 && g.share > 0.16);
  if (accent) return { ink: accent.rgb, scale: 1, glow: 0.085 };
  const deep = groups.find((g) => g.id === -2 || g.id === -3);
  let ink: RGB = deep?.rgb ?? [15, 15, 15],
    scale = 1,
    glow = 0.085;
  if (reverse) {
    if (silver && silver.share > 0.29) {
      ink = silver.rgb;
      glow = 0.17;
    } else if (bright && bright.share > 0.4) {
      ink = [255, 255, 255];
      scale = Math.min(1.65, 1 + bright.width / 32);
      glow = 0.21;
    } else scale = 0.78;
  }
  if (deep && deep.width < 6) scale = Math.min(scale, 0.82);
  return { ink, scale, glow };
}
export function measureColumnInk(
  samples: InkSample[],
  x: number,
  y: number,
  w: number,
  h: number,
  reverse: boolean,
) {
  const local = samples.filter(
    (s) => Math.abs(s.x - x) <= w * 0.48 && Math.abs(s.y - y) <= h * 0.49,
  );
  return tone(inkGroups(local), reverse);
}

function modelPen(model: PNG, cell: ColumnCell, alpha: PNG) {
  const native = tryModelPen(model, cell, alpha);
  if (native) return native;
  const { data, width: w, height: h } = model;
  const light = cell.ink[1] > 138;
  let total = 0,
    weight = 0,
    tone = 0,
    hits = 0;
  const colors = [0, 0, 0];
  for (
    let y = Math.max(0, Math.floor(cell.y));
    y < Math.min(h, cell.y + cell.h);
    y++
  )
    for (
      let x = Math.max(0, Math.floor(cell.x));
      x < Math.min(w, cell.x + cell.w);
      x++
    ) {
      const k = (y * w + x) * 4;
      const value = data[k + 1];
      const i =
        Math.floor((y * alpha.height) / h) * alpha.width +
        Math.floor((x * alpha.width) / w);
      const coverage = alpha.data[i * 4 + 3] / 255;
      const strength = (light ? value : 255 - value) / 255;
      weight += strength;
      total += coverage;
      tone += coverage * strength;
      if (strength > 0.64 && coverage > 0.5) {
        colors[0] += data[k];
        colors[1] += data[k + 1];
        colors[2] += data[k + 2];
        hits++;
      }
    }
  const gain = Math.max(0.65, Math.min(1.75, weight / Math.max(1, total)));
  const mix = Math.max(...cell.ink) - Math.min(...cell.ink) > 36 ? 0.085 : 0.28;
  const ink = cell.ink.map((v, c) =>
    hits ? byte(v * (1 - mix) + (colors[c] / hits) * mix) : v,
  ) as RGB;
  return { gain, shade: tone / Math.max(1, total), ink };
}
// Separable, bounded box filters approximate the soft spread of printed
// shadows. Each letter casts its own halo behind the entire run.
export function softenPrintAxis(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  r: number,
) {
  const h = src.length / w;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x < w; x++) {
      if (x + r < w) sum += src[y * w + x + r];
      if (x > r) sum -= src[y * w + x - r - 1];
      if (x >= 0) dst[x * h + y] = sum / (2 * r + 1);
    }
  }
}

function glowCoverage(
  glow: number,
  alpha: number,
  r: number,
  distances: Uint16Array | undefined,
  index: number,
) {
  const edge = distances
    ? Math.min(1, r * 0.95 + 0.88 - distances[index] / 12)
    : 0;
  return Math.max(edge, Math.min(0.99, alpha * (glow < 0.1 ? 5.25 : 2.75)));
}

function shadow(
  layer: PNG,
  cell: ColumnCell,
  mask: Float32Array,
  w: number,
  ox: number,
  oy: number,
  r: number,
) {
  const { data, width, height } = layer;
  const distances = cell.paperEdge
    ? letteringDistances(
        Uint8Array.from(mask, (v) => Math.round(v * 255)),
        w,
      )
    : undefined;
  const temp = new Float32Array(mask.length);
  for (let i = 0; i < 3; i++) {
    softenPrintAxis(mask, temp, w, r);
    softenPrintAxis(temp, mask, temp.length / w, r);
  }
  // In a long stack the letters can be very short on the model grid.
  // Keep a continuous light keyline across dark artwork even when the
  // typesetter squeezed just one axis. Do not expand the soft shadow.
  const edgeRadius = Math.max(
    r,
    Math.min(r * 2.2, Math.sqrt(cell.w * cell.h) * 0.112),
  );
  const base = cell.ink[1] > 138 ? 0 : 255;
  const color = cell.halo ?? [base, base, base];
  for (let j = 0; j < mask.length; j++) {
    const x = ox + (j % w),
      y = oy + Math.floor(j / w);
    const a = glowCoverage(cell.glow, mask[j], edgeRadius, distances, j);
    if (a < 0.004 || x < 0 || x >= width || y < 0 || y >= height) continue;
    const k = 4 * (y * width + x),
      b = ((1 - a) * data[k + 3]) / 255;
    for (let c = 0; c < 3; c++)
      data[k + c] = byte((color[c] * a + data[k + c] * b) / (a + b));
    data[k + 3] = byte(255 * (a + b));
  }
}

function printShadow(layer: PNG, cell: ColumnCell, ink: PNG, shade: number) {
  if (cell.panel || cell.glow === 0) return;
  const r = Math.max(
    1,
    Math.round(cell.glow * Math.min(cell.w, cell.h) * (0.65 + 0.22 * shade)),
  );
  if (tryColumnShadow(layer, cell, ink, r)) return;
  const left = Math.floor(cell.x),
    top = Math.floor(cell.y);
  const pad = r * 3 + 2,
    w = Math.ceil(cell.w) + 2 * pad + 2,
    h = Math.ceil(cell.h) + 2 * pad + 2;
  const mask = new Float32Array(w * h);
  for (let y = top; y < Math.min(ink.height, cell.y + cell.h); y++)
    for (let x = left; x < Math.min(ink.width, cell.x + cell.w); x++) {
      const k = 4 * (y * ink.width + x);
      mask[(y - top + pad) * w + x - left + pad] = ink.data[k + 3] / 255;
    }
  shadow(layer, cell, mask, w, left - pad, top - pad, r);
}

function printCell(
  layer: PNG,
  cell: ColumnCell,
  mask: PNG,
  gain: number,
  shade: number,
) {
  if (tryTitleCell(layer, cell, mask, gain, shade)) return;
  const { ink, panel } = cell,
    { width: w, height: h, data } = layer;
  const b = panel ?? cell;
  for (let y = Math.max(0, Math.floor(b.y)); y < Math.min(h, b.y + b.h); y++)
    for (
      let x = Math.max(0, Math.floor(b.x));
      x < Math.min(w, b.x + b.w);
      x++
    ) {
      const k = 4 * (y * w + x);
      const a = (mask.data[k + 3] / 255) ** (0.88 / gain);
      const bg = (1 - a) * (panel ? 1 : data[k + 3] / 255);
      if (a + bg < 0.004) continue;
      const paint =
        a && cell.gradient
          ? cell.gradient(
              (x + 0.5 - cell.x) / cell.w,
              (y + 0.5 - cell.y) / cell.h,
              ink,
            )
          : ink;
      for (let c = 0; c < 3; c++) {
        const body = paint[c] + shade * (paint[c] > 140 ? -2 : 3);
        data[k + c] = byte(
          (body * a + (panel ? 0 : data[k + c]) * bg) / (a + bg),
        );
      }
      data[k + 3] = byte((a + bg) * 255);
    }
}

function scaleCell(cell: ColumnCell, scale: number, sy: number) {
  const fit = (b: BBox) => ({
    x: b.x * scale,
    y: b.y * sy,
    w: b.w * scale,
    h: b.h * sy,
  });
  return { ...cell, ...fit(cell), panel: cell.panel && fit(cell.panel) };
}

function printBounds(c: ColumnCell) {
  if (!c.angle || Math.abs(c.angle) > 0.65) return c;
  const s = Math.abs(Math.sin(c.angle)),
    k = Math.cos(c.angle);
  const w = c.w * k + c.h * s,
    h = c.h * k + c.w * s;
  return {
    ...c,
    x: Math.max(0, c.x - (w - c.w) / 2),
    y: Math.max(0, c.y - (h - c.h) / 2),
    w,
    h,
  };
}

// Only print parameters cross from generated text to long titles. Neither
// a newly invented radical nor an omitted syllable can change the spelling.
export function printColumnInk(mask: PNG, cells: ColumnCell[], model?: PNG) {
  const layer = new PNG({ width: mask.width, height: mask.height });
  cells = cells.map(printBounds);
  const pens = cells.map((cell) =>
    model ? modelPen(model, cell, mask) : { gain: 1, shade: 0, ink: cell.ink },
  );
  if (model && (model.width !== mask.width || model.height !== mask.height))
    cells = cells.map((c) =>
      scaleCell(c, mask.width / model.width, mask.height / model.height),
    );
  cells.forEach((cell, i) => printShadow(layer, cell, mask, pens[i].shade));
  cells.forEach((cell, i) =>
    printCell(
      layer,
      { ...cell, ink: pens[i].ink },
      mask,
      pens[i].gain,
      pens[i].shade,
    ),
  );
  return layer;
}
