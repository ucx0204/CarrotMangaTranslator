import { rasterStage } from "./nativeRaster";

type Point = { x: number; y: number };
type Size = { width: number; height: number };
function pack(points: Point[]) {
  const input = new Float64Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    input[2 * i] = points[i].x;
    input[2 * i + 1] = points[i].y;
  }
  return input;
}

function rect(coords: Float64Array, i = 0) {
  return { x: coords[i], y: coords[i + 1], w: coords[i + 2], h: coords[i + 3] };
}
function layout(grid: Size, vertical: boolean) {
  return Float64Array.of(grid.width, grid.height, Number(vertical));
}
function eligible(points: Point[]) {
  return points.length >= 96 && points.length <= 262144;
}
export function trySoundExtent(points: Point[], trim: number) {
  if (!eligible(points)) return;
  const read = rasterStage("soundExtent");
  if (!read) return;
  const out = new Float64Array(4);
  if (read(points.length, pack(points), Float64Array.of(trim), out) === 1)
    return rect(out);
}
export function tryClusters(
  points: Point[],
  count: number,
  vertical: boolean,
  grid: Size,
) {
  if (!eligible(points) || count < 2 || count > 256 || !Number.isInteger(count))
    return;
  const read = rasterStage("soundClusters");
  if (!read) return;
  const out = new Float64Array(count * 4);
  const n = read(count, pack(points), layout(grid, vertical), out);
  if (n === 0) return null;
  if (n === count)
    return Array.from({ length: count }, (_, i) => rect(out, i * 4));
}
export function tryRun(
  points: Point[],
  count: number,
  vertical: boolean,
  grid: Size,
) {
  if (!eligible(points) || count < 2 || count > 256 || !Number.isInteger(count))
    return;
  const read = rasterStage("soundRun");
  if (!read) return;
  const out = new Uint32Array(points.length + count);
  if (read(count, pack(points), layout(grid, vertical), out) !== count) return;
  const groups: Point[][] = [];
  let at = count;
  for (let j = 0; j < count; j++) {
    const end = at + out[j];
    if (end > out.length) return;
    const group: Point[] = [];
    for (; at < end; at++) {
      const p = points[out[at]];
      if (!p) return;
      group.push(p);
    }
    groups.push(group);
  }
  if (at === out.length) return groups;
}
export function tryLocalPress(
  points: Point[],
  y: number,
  pitch: number,
  span: number,
  center: number,
) {
  if (!eligible(points)) return;
  const read = rasterStage("soundPress");
  if (!read) return;
  const out = new Float64Array(2);
  if (
    read(
      points.length,
      pack(points),
      Float64Array.of(y, pitch, span, center),
      out,
    ) === 1
  )
    return { x: out[0], width: out[1] };
}
