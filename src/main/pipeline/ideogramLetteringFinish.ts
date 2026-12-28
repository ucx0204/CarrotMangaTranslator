import { prepareTitleInk, type LetteringInk } from "./ideogramLetteringPigment";
import { printScreen, type screenedBrush } from "./ideogramLetteringScreen";
import { titleNumeral, printNumeral } from "./ideogramLetteringNumeral";
import { noise, printWear, type WearSource } from "./ideogramLetteringWear";
import { prepareWear } from "./ideogramLetteringTitlePen";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import { byte, interpolateInk } from "./ideogramLetteringColors";
import { drawCell, type layoutLettering } from "./ideogramLetteringLayout";
import {
  letteringPanelBoxes,
  measureLetteringPanels,
  type LetteringPanels,
} from "./ideogramLetteringTitlePanels";
import type { measureLetteringTrim } from "./ideogramLetteringTrim";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { PNG } from "pngjs";
import {
  measureLetteringFinish,
  type LetteringFinish as Finish,
} from "./ideogramLetteringSurface";
import { fraction, type InkFrame } from "./ideogramLetteringEdges";
import { letteringDistances } from "./ideogramLetteringEffects";
import { percentile } from "./ideogramLetteringPixels";

function fibers(i: number, w: number, s: Finish, rim = false) {
  const x = i % w,
    y = Math.floor(i / w);
  const u = s.grainAngle ? y : x,
    v = s.grainAngle ? x : y;
  const longitudinal = u / 15,
    n = Math.floor(longitudinal);
  const q = longitudinal - n,
    k = 86 * v + n;
  const line = noise(k) * (1 - q) + noise(k + 1) * q;
  const alternating =
    (v % 2 ? 1 : -1) * (0.85 + noise(Math.floor(v / 3) + 39 * n) * 0.14);
  const strength = s.line * (rim ? 0.72 : 1);
  return (
    noise(i) * (0.84 - 0.435 * strength) +
    (line * 0.63 + alternating * 0.67) * strength
  );
}
// Estimate the outline normal at two scales so the dark side does not
// alternate on and off at individual steps of a diagonal.
function axis(d: Uint16Array, i: number, offset: number, span: number) {
  return (
    (d[i + offset * span] ?? 0) -
    (d[i - offset * span] ?? 0) +
    ((d[i + offset] ?? 0) - (d[i - offset] ?? 0)) * 0.35
  );
}
function edging(
  layer: PNG,
  d: Uint16Array,
  i: number,
  k: number,
  w: number,
  style: Finish,
) {
  const s = style.wire;
  if (!s) return;
  const radius = s.radius,
    r = d[i] / 12,
    t = radius - r;
  const grain =
    t > 0 && style.rim ? fibers(i, w, style, true) * style.rim * 0.78 : 0;
  const span = style.base ? 4 : 2;
  const vx = axis(d, i, 1, span),
    vy = axis(d, i, w, span);
  const light = s.directional
    ? (s.dx * vx + s.dy * vy) / Math.max(1, Math.sqrt(vx * vx + vy * vy))
    : 1;
  const shade =
    fraction((light - 0.065) * 1.98) * fraction(1.45 - Math.abs(t + 0.22));
  const glint =
    s.accent * fraction(light * 2) * fraction(1.1 - Math.abs(r - 1.2));
  const enamel = fraction(1 - t);
  const p = layer.data;
  for (let j = 0; j < 3; j++) {
    const base = p[k + j];
    const rim =
      base + 2 + (base - style.outer[j]) * 0.11 + grain + glint * (255 - base);
    const halo = s.light[j] + 0.44 * (255 - s.light[j]);
    const tinted = rim + (halo - rim) * enamel;
    p[k + j] = byte(tinted + shade * (s.shadow[j] * 0.65 - tinted));
  }
}
// Remap the neutral fill by matching percentiles inside opaque strokes.
// A change in glyph coverage must not move the midtone through its outline.
function mapTones(img: PNG, mask: Uint8Array, style: Finish) {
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
function volume(
  layer: PNG,
  d: Uint16Array,
  i: number,
  k: number,
  w: number,
  style: Finish,
  mapping: Float32Array | undefined,
) {
  const grain = fibers(i, w, style) * style.fill;
  if (style.base) {
    const p = layer.data;
    const level = Math.round((p[k] * 2 + p[k + 1] * 5 + p[k + 2]) * 0.125);
    const fade = Math.max(
      0.4,
      Math.min(1.5, 1 + (style.mean - level) * 0.0075),
    );
    const boost = (mapping?.[level] ?? 0) * 0.83;
    for (let j = 0; j < 3; j++)
      p[k + j] = byte(p[k + j] + boost + grain * fade * 1.21);
    return;
  }
  const depth = d[i] / 12;
  const x = i % w,
    y = Math.floor(i / w),
    offset = x * 0.028 + y * 0.017;
  const nx = (d[i + 3] ?? 0) - (d[i - 3] ?? 0),
    ny = (d[i + w * 3] ?? 0) - (d[i - w * 3] ?? 0);
  const light =
    (nx * 0.75 - ny * 0.66) / Math.max(72, Math.sqrt(nx * nx + ny * ny));
  const arc = fraction(
    1.42 - Math.abs(depth / style.scale - 3.1 - 1.75 * Math.sin(offset)) * 0.72,
  );
  const face = fraction(1.06 - depth / (0.32 * style.width));
  const gleam =
    arc *
    fraction(0.65 + light) *
    fraction(0.45 + 0.83 * Math.cos((x - y) * 0.021));
  const phase = (x + y * 0.95 + 48 * Math.sin(offset * 0.35)) % 251;
  const glint =
    fraction(1.2 - Math.abs(phase - 112) / 49) * fraction((phase - 93) * 0.35);
  // Surface grit alone does not imply a polished bevel or a reflected band.
  const polish = style.wire ? fraction(style.wire.accent * 2.5) : 0;
  const level =
    style.fill * polish * (0.5 + face * light * 1.65 + gleam * 6 + glint * 4.2);
  for (let j = 0; j < 3; j++) {
    const base = layer.data[k + j];
    layer.data[k + j] = byte(
      base + (base - style.body[j]) * 0.19 + grain + level,
    );
  }
}
export function printLetteringFinish(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  paint: LetteringMaterial,
  d: Uint16Array,
) {
  const style = paint.finish;
  if (paint.screen) return printScreen(layer, mask, w, f, paint.screen);
  if (!style) return printWear(layer, mask, w, f, paint.wear);
  if (style.wire) addEdge(layer, mask, w, f, style, d);
  if (!style.fill) return;
  const map = mapTones(layer, mask, style);
  if (!map) letteringDistances(mask, w, d, true);
  for (let y = 1; y < f.h - 1; y++)
    for (let x = 1; x < f.w - 1; x++) {
      const i = (f.y + y) * w + f.x + x,
        k = (y * f.w + x) * 4;
      if (mask[i] >= 128) volume(layer, d, i, k, w, style, map);
    }
}

function addEdge(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  style: Finish,
  d: Uint16Array,
) {
  for (let y = 1; y < f.h - 1; y++)
    for (let x = 1; x < f.w - 1; x++) {
      const i = (f.y + y) * w + f.x + x,
        k = (y * f.w + x) * 4;
      if (layer.data[k + 3] && mask[i] < 80) edging(layer, d, i, k, w, style);
    }
}

export type LetteringMaterial = WearSource &
  LetteringInk & {
    screen?: ReturnType<typeof screenedBrush>;
    numbered?: ReturnType<typeof titleNumeral>;
    finish?: Finish;
    wear?: ReturnType<typeof prepareWear>;
    panels?: LetteringPanels;
    trim?: ReturnType<typeof measureLetteringTrim>;
  };
function inkField(paint: LetteringMaterial) {
  if (!paint.panels && !paint.wear && !paint.numbered) return paint.colors;
}
// The template can supply the model reference, but never the mask of
// a generated title. All letter cells below come from the current layer.
export function prepareLetteringFinish(
  source: PNG,
  palette: LetteringPalette,
  scale: number,
  paint: LetteringMaterial,
  layout: LetteringLayout,
  projection: NonNullable<ReturnType<typeof layoutLettering>>,
) {
  const { effects, trim } = paint;
  const wire = trim?.wire;
  const finish = measureLetteringFinish(source, palette, scale, effects, wire);
  if (finish) {
    paint.finish = finish;
    return;
  }
  if (trim || projection.angle) return;
  if (projection.brush) {
    if ("screen" in projection.brush) paint.screen = projection.brush.screen;
    return;
  }
  paint.numbered = titleNumeral(source, palette, layout, projection.placed);
  const { split } = paint.colors;
  const { text } = layout;
  if (layout.title && !layout.balloon && split?.axis === "x")
    paint.panels = measureLetteringPanels(source, palette, text, split.source);
  if (!paint.panels)
    paint.wear = prepareWear(source, palette, layout, projection, paint, scale);
  prepareTitleInk(palette, layout, inkField(paint), paint, projection.area);
}

function projectPanels(
  plan: LetteringPanels,
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
) {
  const boxes = letteringPanelBoxes(mask, w, plan.cells.length);
  if (!boxes) return false;
  const dst = new Uint8Array(d.buffer, 0, mask.length).fill(0),
    h = mask.length / w;
  const f = plan.frame,
    scale = { x: w / f.w, y: h / f.h };
  for (const [i, r] of plan.cells.entries()) {
    const ex = r.w * 0.5,
      ey = r.h * 0.5;
    drawCell(
      {
        box: boxes[i],
        x: r.x + ex - f.w * 0.5,
        y: r.y + ey - f.h * 0.5,
        width: r.w,
        height: r.h,
        ex,
        ey,
        c: 1,
        s: 0,
        angle: 0,
      },
      mask,
      dst,
      w,
      h,
      scale,
    );
  }
  mask.set(dst);
  return true;
}

// Recreate loose flecks independently from the measured amounts. Avoid
// touching strokes or carrying any of the original letter coordinates.
function flecks(
  b: LetteringPanels["boxes"][number],
  w: number,
  h: number,
  mask: Uint8Array,
) {
  if (b.spots < 3) return;
  const radius = Math.sqrt(b.area / (b.spots * Math.PI));
  for (let n = 0; n < Math.min(24, b.spots); n++) {
    const seed = n + b.x * 97 + b.y * 193;
    const rand = (k: number) => fraction(0.5 + noise(seed + k) * 0.22);
    const x = Math.round(b.x + b.w * (0.06 + 0.88 * rand(0)));
    const y = Math.round(b.y + b.h * (0.06 + 0.88 * rand(128)));
    const r = radius * (0.5 + rand(256));
    if (
      x < r + 2 ||
      x > w - r - 3 ||
      y < r + 2 ||
      y > h - r - 3 ||
      mask[y * w + x]
    )
      continue;
    const k = Math.ceil(r);
    for (let dy = -k; dy <= k; dy++)
      for (let dx = -k; dx <= k; dx++) {
        const i = (y + dy) * w + x + dx;
        mask[i] = Math.max(
          mask[i],
          byte(255 * fraction(r * r - dx * dx - 0.65 * dy * dy)),
        );
      }
  }
}

function paintPanel(
  layer: PNG,
  mask: Uint8Array,
  p: LetteringPanels,
  b: InkFrame,
) {
  const { width: w, data } = layer;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const i = y * w + x,
        t = mask[i] / 255;
      for (let j = 0; j < 3; j++)
        data[i * 4 + j] = byte(p.paper[j] * (1 - t) + p.body[j] * t);
      data[i * 4 + 3] = 255;
      mask[i] = 0;
    }
}

function glow(
  layer: PNG,
  mask: Uint8Array,
  d: Uint16Array,
  paint: LetteringMaterial,
  plan: LetteringPanels,
) {
  const { width: w, height: h, data } = layer;
  const rgb = new Float64Array(6);
  const { start, frame: f, center, light, reach } = plan;
  const scale = Math.min(w / f.w, h / f.h);
  const left = Math.round((start * w) / f.w);
  letteringDistances(mask, w, d);
  for (let y = 0; y < h; y++)
    for (let x = left; x < w; x++) {
      const i = y * w + x,
        dist = d[i] / 12;
      if (dist > h * 0.15) continue;
      const sx = ((x + 0.5) * f.w) / w;
      const u =
        sx < center
          ? light - ((center - sx) * (light - start)) / (center - start)
          : light + ((sx - center) * (f.w - light)) / (f.w - center);
      interpolateInk(paint.colors, u / f.w, (y + 0.5) / h, rgb);
      const min = Math.min(rgb[3], rgb[4], rgb[5]),
        max = Math.max(rgb[3], rgb[4], rgb[5]);
      const sat =
        fraction((max - min - 8) / 52) *
        fraction(2.45 - (Math.abs(sx - center) * 3) / reach);
      const radius = (0.042 + sat * 0.104) * f.h * scale;
      const fade = fraction(
        (Math.min(w - x - 1, x - left, y, h - y - 1) - 1) / 4,
      );
      const t = mask[i] / 255;
      const halo =
        (1 - t) *
        (0.78 - 0.08 * sat) *
        fraction(1 - dist / radius) ** 1.6 *
        fade;
      if (t + halo < 0.002) continue;
      for (let j = 0; j < 3; j++) {
        const rim = rgb[j + 3] * (1 + sat * 0.75) + sat * 10;
        data[i * 4 + j] = byte((plan.white[j] * t + rim * halo) / (t + halo));
      }
      data[i * 4 + 3] = byte((t + halo) * 255);
    }
}

export function printLetteringPanels(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  paint: LetteringMaterial,
) {
  if (paint.numbered) return printNumeral(layer, mask, paint.numbered, d);
  const p = paint.panels;
  if (!p || layer.width !== w || layer.height * w !== mask.length) return false;
  if (!projectPanels(p, mask, w, d)) return false;
  const x = (v: number) => Math.round((v * w) / p.frame.w);
  const y = (v: number) => Math.round((v * layer.height) / p.frame.h);
  for (const b of p.boxes) {
    const target = {
      x: x(b.x),
      y: y(b.y),
      w: x(b.x + b.w) - x(b.x),
      h: y(b.y + b.h) - y(b.y),
    };
    flecks({ ...target, spots: b.spots, area: b.area }, w, layer.height, mask);
    paintPanel(layer, mask, p, target);
  }
  glow(layer, mask, d, paint, p);
  return true;
}
