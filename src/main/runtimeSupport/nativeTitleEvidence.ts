import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import { letterArtStage } from "./nativeLettering";

type Size = Pick<PNG, "width" | "height">;
type Point = { x: number; y: number; weight: number };

// At least five of the 180 projection bins belong to each line.
const lineFields = 6;
const lineCapacity = (180 / 5) * lineFields;
function lines(data: Float64Array, n?: number) {
  if (n === undefined) return;
  return Array.from({ length: n }, (_, i) => {
    const start = i * lineFields;
    const [x, y, w, h, capacity, slope] = data.subarray(
      start,
      start + lineFields,
    );
    return { x, y, w, h, capacity, slope };
  });
}

function word(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

export function tryTitleLines(
  points: Point[],
  vertical: boolean,
  { width, height }: Size,
  angle: number,
) {
  const read = letterArtStage("titleLines");
  if (
    !read ||
    !points.length ||
    points.length > 262144 ||
    ![width, height, angle].every(word)
  )
    return;
  const params = Uint32Array.of(height, Number(vertical), angle);
  const coords = new Float64Array(points.length * 3);
  let i = 0;
  for (const { x, y, weight } of points) {
    coords[i++] = vertical ? x : y;
    coords[i++] = vertical ? y : x;
    coords[i++] = weight;
  }
  const out = new Float64Array(lineCapacity);
  return lines(out, read(width, params, coords, out));
}

// A reversed caption starts immediately below the last measured row.
// Vertical sound effects use the entire erased region.
export function tryTitleTracks(src: PNG, clean: PNG, after?: number) {
  const read = letterArtStage("titleTracks", src, clean);
  if (!read) return;
  if (after !== undefined && !(after > 0 && after <= src.height)) return;
  const params = Uint32Array.of(
    Number(after === undefined),
    Math.ceil(after ?? 0),
  );
  const out = new Float64Array(lineCapacity);
  return lines(out, read(src.width, src.data, clean.data, params, out));
}

export function tryPalePigment(
  src: PNG,
  clean: PNG,
  { x, y, w, h }: BBox,
  slope: number,
) {
  const read = letterArtStage("palePigment", src, clean);
  if (!read) return;
  const params = Float64Array.of(x, y, w, h, slope);
  const out = new Uint8Array(3);
  const n = read(src.width, src.data, clean.data, params, out);
  if (n === 1) return [out[0], out[1], out[2]] as [number, number, number];
  if (n === 0) return null;
}
