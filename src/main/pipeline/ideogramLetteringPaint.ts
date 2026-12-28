import { titleTips, clearTitleTips } from "./ideogramLetteringTitleColumn";
import {
  measureTitleShadow,
  printTitleShadow,
  printSlantedShadow,
  type TitleShadow,
} from "./ideogramLetteringTitleShadow";
import type { LetteringOutline } from "./ideogramLetteringContour";
import {
  measureLetteringTrim,
  matchLetteringOutline,
  separateDotRims,
} from "./ideogramLetteringTrim";
import { flourish, flourishTitle } from "./ideogramLetteringFlourish";
import {
  printLetteringFinish,
  type LetteringMaterial,
  prepareLetteringFinish,
  printLetteringPanels,
} from "./ideogramLetteringFinish";
import {
  contourLength,
  engraveInk,
  type Engraving,
} from "./ideogramLetteringRelief";
import { PNG } from "pngjs";
import { alpha, type RGB } from "./ideogramLetteringPixels";
import { measureLetteringPalette } from "./ideogramLetteringPalette";
import {
  layoutLettering,
  separableLettering,
  type LetteringProjection,
} from "./ideogramLetteringLayout";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import {
  fraction,
  unpack,
  type InkFrame,
  type LetteringColumnStyle,
} from "./ideogramLetteringEdges";
import { interpolateInk, letteringColors } from "./ideogramLetteringColors";
import {
  letteringDistances,
  measureLetteringEffects,
  measureTitleEdges,
  titleCoverage,
} from "./ideogramLetteringEffects";

export type LetteringPaint = LetteringMaterial & {
  frame: InkFrame;
  preserveCaps?: boolean;
  templateOutline?: LetteringOutline;
  edges?: ReturnType<typeof measureTitleEdges>;
  dots?: number;
  shadow?: TitleShadow;
  cast?: NonNullable<LetteringMaterial["finish"]>["wire"];
  tips?: ReturnType<typeof titleTips>;
  brush?: {
    vertical: boolean;
    column?: boolean;
    engraving?: Engraving;
    outline?: LetteringOutline;
  };
};

function guideImage(
  w: number,
  h: number,
  mask: Uint8Array,
  paint: LetteringPaint,
  invert: boolean,
  chroma: boolean,
) {
  const { frame: f, colors } = paint;
  const rgb = new Float64Array(3);
  const guide = new PNG({ width: w, height: h });
  const matte = chroma ? [0, 255, 0] : [255, 255, 255];
  guide.data.fill(Buffer.from([...matte, 255]));
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = ((i % w) + 0.5 - f.x) / f.w,
      y = (Math.floor(i / w) + 0.5 - f.y) / f.h;
    interpolateInk(colors, x, y, rgb);
    for (let j = 0; j < 3; j++) {
      const ink = rgb[j];
      const color = invert ? 255 - ink : ink;
      guide.data[4 * i + j] = Math.round(
        matte[j] + ((color - matte[j]) * mask[i]) / 255,
      );
    }
  }
  // Freeze the inference reference before opening gaps on the display layer.
  paint.spacing?.(mask, w, false);
  return guide;
}

function margin(x: number, y: number, frame: InkFrame) {
  return Math.min(x, y, frame.w - 1 - x, frame.h - 1 - y);
}

// Add at most half a pixel of measured ink without changing the alpha
// silhouette or introducing another full-size mask. Use the current
// layer's own contour so heavier model replies keep their stroke width.
function columnPressure(mask: Uint8Array, w: number, width: number) {
  let mass = 0;
  for (const a of mask) mass += a;
  const thickness = (2 * mass) / (255 * Math.max(1, contourLength(mask, w)));
  return Math.min(0.48, Math.max(0, (width * 0.9 - thickness) * 0.5));
}
function edgeInk(
  mask: Uint8Array,
  w: number,
  i: number,
  pressure: number,
  weight: number,
  fade: number,
) {
  const value = mask[i];
  if (!pressure || value === 255 || fade < 1) return value / 255;
  const near = Math.max(
    value,
    mask[i - 1],
    mask[i + 1],
    mask[i - w],
    mask[i + w],
  );
  return Math.min(weight, (value + pressure * (near - value)) / 255);
}
function paintSurface(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  paint: LetteringPaint,
  distances: Uint16Array,
  model?: PNG,
  locate?: (i: number) => number,
) {
  const { frame, effects: e } = paint;
  const { w: width, h: height } = frame;
  const rgb = new Float64Array(6);
  const { band: outer, bloom } = paint.trim ?? { band: 0, bloom: 0 };
  const inset = paint.trim?.inset
    ? Math.min(e.rim + outer * 0.28, paint.trim.inset)
    : e.rim;
  const limit = e.rim + outer + e.blur + 0.5;
  const project = model && locate;
  const sourceAt = (i: number) => (project && mask[i] ? project(i) : i) * 4;
  const minimum = paint.finish ? 185 : -1;
  const neutral = paint.finish?.base;
  const pigment = paint.pigment?.(model, frame, Boolean(paint.edges));
  // Retain the measured white ink under a double outline. A large color
  // residual here would turn small model artifacts into gray scratches.
  const strength = outer ? 0.18 : 0.76;
  const pressure = e.glow ? columnPressure(mask, w, e.glow.width) : 0;

  function halo(falloff: number) {
    return e.soft ? falloff * (1 + 1.64 * bloom * (1 - falloff)) : 1;
  }
  function coverage(i: number, weight: number, fade: number) {
    const raw = edgeInk(mask, w, i, pressure, weight, fade);
    return paint.edges && weight === 1
      ? titleCoverage(paint.edges, raw, rgb, mask, i, w)
      : raw;
  }

  function pixel(i: number, x: number, y: number) {
    const distance = distances[i] / 12;
    if (!mask[i] && distance > limit) return;
    const a = mask[i] / 255;
    const fade = fraction((margin(x, y, frame) - 1) / Math.max(2, e.rim));
    const falloff = fraction((limit - distance) / e.blur);
    const weight = a + (1 - a) * fade * falloff * halo(falloff);
    if (weight < 0.003) return;
    interpolateInk(paint.colors, (x + 0.5) / width, (y + 0.5) / height, rgb);
    const raw = coverage(i, weight, fade);
    const k = (y * width + x) * 4;
    const band = outer ? fraction(distance - inset) : 0;
    const at = sourceAt(i);
    const ink = model && model.data[at + 3] > minimum;
    for (let j = 0; j < 3; j++) {
      const base = rgb[j],
        diffuse = rgb[j + 3];
      const rim = e.glow
        ? diffuse +
          (e.glow.rgb[j] - diffuse) *
            fraction((distance - 3 * e.rim) / (e.blur * 0.25))
        : e.white
          ? diffuse * 0.42 + 255 * 0.58
          : diffuse + (base - diffuse) * band;
      // Keep small changes in brush pressure and grain. The model can add
      // detail to the measured ink without replacing the original palette.
      const delta = ink
        ? model.data[at + j] - (neutral ? neutral[j] : base)
        : 0;
      const body = base + Math.max(-28, Math.min(28, delta)) * strength;
      layer.data[k + j] = Math.round(
        (body * raw + rim * (weight - raw)) / weight,
      );
    }
    pigment?.(rgb, at, layer.data, k, mask[i]);
    layer.data[k + 3] = Math.round(255 * weight);
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixel((y + frame.y) * w + x + frame.x, x, y);
}

function dryBrush(paint: LetteringPaint) {
  return (
    paint.brush?.engraving?.dry &&
    !paint.trim &&
    !paint.finish &&
    paint.effects.white &&
    !paint.effects.soft
  );
}
function composite(
  mask: Uint8Array,
  w: number,
  paint: LetteringPaint,
  model?: PNG,
  template?: boolean,
) {
  const { frame, finish } = paint;
  const layer = new PNG({ width: frame.w, height: frame.h });
  const distances = new Uint16Array(mask.length);
  if (printLetteringPanels(layer, mask, w, distances, paint)) return layer;
  if (paint.shadow?.curl)
    flourishTitle(mask, w, frame, paint.shadow.curl, distances, layer.data);
  const dry = engraveInk(
    mask,
    w,
    paint.brush?.engraving,
    dryBrush(paint)
      ? { distances, pixels: layer.data, rim: paint.effects.rim }
      : undefined,
  );
  const ink =
    model || template
      ? matchLetteringOutline(mask, w, model, paint, distances, layer.data)
      : undefined;
  const locate = finish?.geometry
    ? flourish(
        mask,
        w,
        frame,
        finish.width,
        distances,
        layer.data,
        paint.preserveCaps,
      )
    : dry;
  letteringDistances(mask, w, distances);
  paintSurface(layer, mask, w, paint, distances, ink, locate);
  if (paint.shadow) printTitleShadow(layer, w, frame, paint.shadow, distances);
  if (paint.cast) printSlantedShadow(layer, mask, w, frame, paint.cast);
  else printLetteringFinish(layer, mask, w, frame, paint, distances);
  clearTitleTips(layer, paint.tips);
  return layer;
}

// No template pixels enter this step. Refuse the optional trim if inference
// moved any ink outside the planned display frame.
export function finishLetteringLayer(model: PNG, paint?: LetteringPaint) {
  if (!paint) return model;
  const mask = alpha(model),
    w = model.width,
    f = paint.frame;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && margin((i % w) - f.x, Math.floor(i / w) - f.y, f) < 2)
      return model;
  }
  paint.spacing?.(mask, w, true);
  const effects = separateDotRims(mask, w, paint.effects, paint.dots);
  return composite(mask, w, effects ? { ...paint, effects } : paint, model);
}

function keyCollision(rgb: RGB) {
  return rgb[1] - Math.max(rgb[0], rgb[2]) > 38;
}

// Only automatic white sound effects with a measured double border can
// borrow the guide's ink area. If a balloon forced template placement,
// the guide has no brush topology, so measure it once during compositing.
function needTemplateOutline(
  layout: LetteringLayout,
  paint: LetteringPaint,
  area: number,
) {
  if (
    !layout.brush?.auto ||
    layout.brush.ink !== undefined ||
    !paint.trim?.band
  )
    return false;
  if (paint.brush?.outline) paint.brush.outline.area = area;
  return !!layout.balloon && !paint.brush;
}
// An explicit dot count helps the model preserve separated points on
// keyed or hard-edged ink. Keep soft white glows on the original prompt.
function solidDots(
  layout: LetteringLayout,
  paint: LetteringPaint,
  chroma: boolean,
) {
  if (!layout.title || !/^[…‥.]+$/u.test(layout.text)) return;
  const { effects, trim } = paint;
  if (!chroma && (effects.soft || (!trim?.band && !effects.white))) return;
  const count = layout.text.normalize("NFKC").length;
  if (count > 1) return count;
}

function guidePalette(
  source: PNG,
  template: PNG,
  layout: LetteringProjection,
  column?: LetteringColumnStyle,
) {
  if (template.width !== source.width || template.height !== source.height)
    return;
  return (
    layout.slope?.palette ??
    measureLetteringPalette(
      source,
      separableLettering(layout) ? layout.vertical : undefined,
      column,
      layout.subtitle,
    )
  );
}
export function prepareLetteringPaint(
  source: PNG,
  template: PNG,
  layout: LetteringProjection,
  column?: LetteringColumnStyle,
  face?: { fineContrast?: number; heavy?: boolean; halo?: number },
) {
  const { width: w, height: h } = source;
  const palette = guidePalette(source, template, layout, column);
  if (!palette) return;
  const { inks, paper, noise } = palette;
  const ink = inks.map((g) => unpack(g.color));
  const invert = inks.length === 1 && inks[0].hue === -1;
  const chroma = !invert && inks.some((g) => g.hue === -1);
  if (chroma && ink.some(keyCollision)) return;
  const projection = layoutLettering(source, template, palette, layout);
  if (!projection) return;
  const { frame, scale, angle, brush } = projection;
  const unit = Math.min(scale.x, scale.y);
  const effects = measureLetteringEffects(
    source,
    palette,
    unit,
    layout.title && layout.vertical,
    face,
  );
  const colors = letteringColors(palette, projection.placed, w, frame, layout);
  const trim = measureLetteringTrim(source, palette, unit, effects);
  const paint: LetteringPaint = { frame, effects, colors, brush, trim };
  if (face?.heavy) paint.heavy = true;
  paint.dots = solidDots(layout, paint, chroma);
  prepareLetteringFinish(source, palette, unit, paint, layout, projection);
  const { placed, area, coverage } = projection;
  finishColumn(source, palette, unit, paint, layout);
  if (face)
    paint.edges = measureTitleEdges(source, palette, effects.soft, face);
  const tips = titleTips(source, palette, layout);
  if (tips) paint.tips = tips;
  const measureTemplate = needTemplateOutline(
    layout,
    paint,
    Math.round(coverage * placed.length),
  );
  const stats = {
    area,
    bw: area.w,
    bh: area.h,
    theta: (-angle * 180) / Math.PI,
    paper,
    noise,
    ink,
    coverage,
    clear: true,
    invert,
    chroma,
  };
  const guide = guideImage(w, h, placed, paint, invert, chroma);
  return {
    guide,
    layer: composite(placed, w, paint, undefined, measureTemplate),
    stats,
    paint,
  };
}

function finishColumn(
  source: PNG,
  palette: NonNullable<ReturnType<typeof measureLetteringPalette>>,
  unit: number,
  paint: LetteringPaint,
  layout: LetteringProjection,
) {
  const { effects } = paint;
  if (layout.slope && paint.finish?.wire) {
    paint.cast = paint.finish.wire;
    const r = paint.finish.wire.radius;
    effects.soft = true;
    effects.rim = Math.min(5 * r, layout.slope.halo.rim * unit);
    effects.blur = Math.min(11.6, layout.slope.halo.fade * unit * 3.5);
    return;
  }
  if (
    paint.brush?.column &&
    effects.white &&
    !paint.trim &&
    !paint.finish &&
    !paint.panels
  ) {
    const shadow = measureTitleShadow(source, palette, unit);
    if (shadow) {
      paint.shadow = shadow;
      effects.soft = false;
      effects.rim = shadow.rim;
      effects.blur = 1.6;
    }
  }
}
