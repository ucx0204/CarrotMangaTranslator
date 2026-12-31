import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import { isRgba, letterArtStage } from "./nativeLettering";

type RGB = [number, number, number];
type Band = BBox & { plate: boolean };
type Gradient = (u: number, v: number, pen: RGB) => Float64Array;
type InkField = { values: Uint8Array; nx: number; ny: number };
type PenCell = BBox & {
  ink: RGB;
  glow: number;
  halo?: RGB;
  paperEdge?: boolean;
  panel?: BBox;
  gradient?: Gradient;
};

function box({ x, y, w, h }: BBox) {
  return [x, y, w, h];
}

export function tryTitleProjection(
  { width, data }: Pick<PNG, "width" | "data">,
  frame: BBox,
) {
  const read = letterArtStage("titleProjection");
  if (!read) return;
  const fields = box(frame);
  if (
    !fields.every(Number.isSafeInteger) ||
    Math.min(...fields) < 0 ||
    Math.max(...fields) > 65535 ||
    frame.w * frame.h > 1_800_000
  )
    return;
  const ink = new Uint8Array(frame.w * frame.h);
  const rows = new Uint32Array(5 * 9);
  const n = read(width, data, Uint32Array.from(fields), ink, rows);
  if (n === undefined) return;
  if (n === 0) return null;
  const spans = Array.from({ length: n }, (_, i) => {
    const [x, y, w, h, count] = rows.subarray(i * 5, i * 5 + 5);
    return { x, y, w, h, count };
  });
  return { ink, spans };
}

export function tryTitleColors(
  src: PNG,
  frame: BBox,
  ink: Uint8Array,
  row: Band,
) {
  const read = letterArtStage("titleColors", src);
  if (!read) return;
  const fields = [...box(frame), ...box(row), Number(row.plate)];
  const n = Math.min(36, row.w);
  if (!fields.every(Number.isSafeInteger) || n < 1) return;
  const colors = new Float64Array(row.plate ? 6 : n * 4);
  const count = read(
    src.width,
    src.data,
    ink,
    Uint32Array.from(fields),
    colors,
  );
  if (count === undefined) return;
  if (row.plate) {
    const [r, g, b, a, v, c] = colors;
    return {
      plate: { paper: [r, g, b] as RGB, pen: [a, v, c] as RGB },
      light: false,
      bins: [],
    };
  }
  const bins = Array.from({ length: n }, (_, i) => {
    const [sum, r, g, b] = colors.subarray(i * 4, i * 4 + 4);
    return { sum, channels: [r, g, b] };
  });
  return { plate: undefined, light: count > n, bins };
}

export function tryTitlePlate(
  layer: PNG,
  plate: BBox,
  paper: RGB,
  trim: number[],
) {
  return (
    letterArtStage("titlePlate", layer)?.(
      layer.width,
      Uint32Array.of(...box(plate), ...paper, ...trim),
      layer.data,
    ) === 1
  );
}

export function tryTitleLight(
  layer: PNG,
  mask: Uint8Array,
  reach: Float32Array,
  gain: Float32Array,
) {
  return (
    letterArtStage("titleLight", layer)?.(
      layer.width,
      mask,
      reach,
      gain,
      layer.data,
    ) === 1
  );
}

export function tryModelPen(model: PNG, cell: PenCell, mask: PNG) {
  const read = letterArtStage("modelPen", model);
  if (!read || !isRgba(mask)) return;
  const settings = Float64Array.of(...box(cell), mask.width, ...cell.ink);
  const result = new Float64Array(5);
  if (read(model.width, model.data, mask.data, settings, result) !== 1) return;
  const [gain, shade, r, g, b] = result;
  return { gain, shade, ink: [r, g, b] as RGB };
}

export function tryColumnShadow(
  layer: PNG,
  cell: PenCell,
  ink: PNG,
  radius: number,
) {
  const draw = letterArtStage("columnShadow", layer, ink);
  if (!draw) return false;
  const base = cell.ink[1] > 138 ? 0 : 255;
  const color = cell.halo ?? [base, base, base];
  const settings = Float64Array.of(
    ...box(cell),
    radius,
    cell.glow,
    Number(!!cell.paperEdge),
    ...color,
  );
  return draw(layer.width, ink.data, settings, layer.data) === 1;
}

// Only gradients made by the title planner have a corresponding grid.
// Preserve the original callable and the live base colour reference.
const grids = new WeakMap<
  Gradient,
  { field: InkField; left: number; width: number; base: RGB }
>();

export function registerTitleGradient(
  gradient: Gradient,
  field: InkField,
  left: number,
  width: number,
  base: RGB,
) {
  grids.set(gradient, { field, left, width, base });
  return gradient;
}

function coverage(gain: number) {
  const curve = new Float64Array(256);
  for (let i = 0; i < 256; i++) curve[i] = (i / 255) ** (0.88 / gain);
  return curve;
}

const plain = coverage(1);
const empty = new Uint8Array(1);

export function tryTitleCell(
  layer: PNG,
  cell: PenCell,
  mask: PNG,
  gain: number,
  shade: number,
) {
  const draw = letterArtStage("titleCell", layer, mask);
  if (!draw) return false;
  const grid = cell.gradient && grids.get(cell.gradient);
  if (cell.gradient && !grid) return false;
  const fields = [
    ...box(cell),
    shade,
    ...cell.ink,
    Number(!!cell.panel),
    ...box(cell.panel ?? cell),
  ];
  if (grid)
    fields.push(
      grid.field.nx,
      grid.field.ny,
      grid.left,
      grid.width,
      ...grid.base,
    );
  return (
    draw(
      layer.width,
      mask.data,
      Float64Array.from(fields),
      gain === 1 ? plain : coverage(gain),
      grid?.field.values ?? empty,
      layer.data,
    ) === 1
  );
}
