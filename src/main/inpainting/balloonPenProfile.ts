import {
  contourArc,
  rasterContour,
  type Endpoint,
} from "./dialogueContourTrace";
import { median } from "./qwenSoundRim";
type Arc = NonNullable<ReturnType<typeof contourArc>>;
type Field = {
  gray: Uint8Array;
  data: Uint8Array;
  size: { width: number; height: number };
  bounds: { w: number };
};
// The very end of a rounded pen is thinner and can be displaced from the
// main stroke. Remeasure the uninterrupted rows immediately behind each
// endpoint, accounting for the angle at which they cross the sampling grid.
function section(t: Field, p: Endpoint, flat: boolean, k: number) {
  const a = flat ? p.dx : p.dy,
    b = flat ? p.dy : p.dx;
  const u = flat ? p.x : p.y,
    v = flat ? p.y : p.x;
  const row = Math.round(u - k * Math.sign(a)),
    center = v + ((row - u) * b) / a;
  return widthAt(t, p, flat, row, center, a);
}
function widthAt(
  t: Field,
  p: Endpoint,
  flat: boolean,
  row: number,
  center: number,
  a: number,
) {
  let mass = 0,
    first = 0,
    second = 0;
  for (let j = Math.round(center) - 5; j <= Math.round(center) + 5; j++) {
    const x = flat ? row : j,
      y = flat ? j : row;
    const { width: w, height: h } = t.size;
    if (Math.min(x, y, w - 1 - x, h - 1 - y) < 0) return;
    const i = y * t.size.width + x;
    if (t.data[i]) return;
    const value = 255 - t.gray[i];
    if (value < 8) continue;
    const m = value / 255;
    mass += m;
    first += m * (j - center);
    second += m * (j - center) ** 2;
  }
  const width = mass * Math.abs(a),
    offset = first / mass;
  if (Math.abs(width - p.width) > 0.21 * p.width || Math.abs(offset) > 1.7)
    return;
  // Subtract the variance of the pen itself, and the pixel footprint
  // already present in the shared contour rasterizer.
  const variance =
    (second / mass - offset * offset - (mass * mass) / 12) * a * a;
  return {
    width,
    offset,
    weight: Math.max(0, Math.min(0.24, (variance - 1 / 12) / 2)),
  };
}
function anchor(t: Field, p: Endpoint) {
  const flat = Math.abs(p.dx) > Math.abs(p.dy);
  const rows = [3, 4, 5, 6]
    .map((i) => section(t, p, flat, i))
    .filter((v) => !!v);
  if (rows.length < 3) return;
  const width = median(rows.map((v) => v.width)),
    offset = median(rows.map((v) => v.offset)),
    weight = median(rows.map((v) => v.weight));
  const x = p.x - 3 * p.dx + (flat ? 0 : offset),
    y = p.y - 3 * p.dy + (flat ? offset : 0);
  return { tip: { ...p, x, y, width }, weight };
}
export function traceBalloonPen(t: Field, gap: Arc) {
  const a = anchor(t, gap.p),
    b = anchor(t, gap.q);
  if (!a || !b) return;
  const arc = contourArc(
    a.tip,
    b.tip,
    Math.hypot(a.tip.x - b.tip.x, a.tip.y - b.tip.y),
  );
  if (!arc) return;
  const gray = new Uint8Array(t.gray.length).fill(255);
  rasterContour(t.size, arc, (i, shade) => {
    gray[i] = Math.min(gray[i], shade);
  });
  const weight = (a.weight + b.weight) / 2;
  const w = t.bounds.w;
  const mix = (i: number) =>
    gray[i] + weight * (gray[i - 1] + gray[i + 1] - 2 * gray[i]);
  return (i: number) =>
    Math.round(mix(i) + weight * (mix(i - w) + mix(i + w) - 2 * mix(i)));
}
