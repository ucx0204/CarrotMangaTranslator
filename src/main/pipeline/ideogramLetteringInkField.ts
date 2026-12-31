import type { PNG } from "pngjs";
import { letterArtStage } from "../runtimeSupport/nativeLettering";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { measureTitleEdges } from "./ideogramLetteringEffects";
import type { LetteringMaterial } from "./ideogramLetteringFinish";
import {
  contourLength,
  engraveInk,
  type Engraving,
} from "./ideogramLetteringRelief";

type Field = Pick<
  LetteringMaterial,
  "colors" | "effects" | "finish" | "pigment" | "trim"
> & {
  frame: InkFrame;
  edges?: ReturnType<typeof measureTitleEdges>;
  brush?: { engraving?: Engraving };
};

// Add at most half a pixel of measured ink without changing the alpha
// silhouette or introducing another full-size mask. Use the current
// layer's own contour so heavier model replies keep their stroke width.
export function columnPressure(mask: Uint8Array, w: number, width: number) {
  let mass = 0;
  for (const a of mask) mass += a;
  const thickness = (2 * mass) / (255 * Math.max(1, contourLength(mask, w)));
  return Math.min(0.48, Math.max(0, (width * 0.9 - thickness) * 0.5));
}

function dryBrush(paint: Field) {
  return (
    paint.brush?.engraving?.dry &&
    !paint.trim &&
    !paint.finish &&
    paint.effects.white &&
    !paint.effects.soft
  );
}

export function engraveField(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  paint: Field,
  distances: Uint16Array,
) {
  return engraveInk(
    mask,
    w,
    paint.brush?.engraving,
    dryBrush(paint)
      ? { distances, pixels: layer.data, rim: paint.effects.rim }
      : undefined,
  );
}

// A measured color field stores three body and three rim channels per
// lattice point. Discrete row and split palettes use their own lookup.
function fieldSpec(
  { frame: { x, y, w, h }, colors: { nx, ny, rows, split } }: Field,
  first: boolean,
  second: boolean,
) {
  if (rows || split) return;
  const shape = [x, y, w, h, nx, ny];
  if (!shape.every((v) => Number.isInteger(v) && v >= 0 && v <= 65535)) return;
  return Uint32Array.of(...shape, Number(first), Number(second));
}

export function tryGuideField(
  guide: PNG,
  mask: Uint8Array,
  paint: Field,
  invert: boolean,
  chroma: boolean,
) {
  const stage = letterArtStage("inkGuide", guide);
  const spec = stage && fieldSpec(paint, invert, chroma);
  return (
    !!spec &&
    stage?.(guide.width, mask, paint.colors.values, spec, guide.data) === 1
  );
}

export function inkTrim({ trim, effects }: Field) {
  const { band: outer, bloom } = trim ?? { band: 0, bloom: 0 };
  const inset = trim?.inset
    ? Math.min(effects.rim + outer * 0.28, trim.inset)
    : effects.rim;
  return { outer, bloom, inset };
}

export function tryPaintField(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  paint: Field,
  distances: Uint16Array,
  model: PNG | undefined,
  { outer, bloom, inset }: ReturnType<typeof inkTrim>,
) {
  const e = paint.effects;
  if (paint.finish || paint.pigment || paint.edges || e.glow) return false;
  const stage = letterArtStage("inkPaint", layer);
  const spec = stage && fieldSpec(paint, e.white, e.soft);
  if (!stage || !spec) return false;
  return (
    stage(
      w,
      mask,
      paint.colors.values,
      spec,
      Float64Array.of(e.rim, e.blur, outer, bloom, inset),
      model?.data ?? Uint8Array.of(0),
      distances,
      layer.data,
    ) === 1
  );
}
