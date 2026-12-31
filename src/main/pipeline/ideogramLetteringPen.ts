import type { PenStroke } from "./ideogramLetteringHangul";
import {
  tryPenPaths,
  type PenRaster as Raster,
  type PenSection as Segment,
} from "../runtimeSupport/nativeInkPen";

export type Brush = {
  tilt: number;
  lean: number;
  thickness: number;
  taper: number;
  bend: number;
  rough: number;
  dry: number;
  round: number;
  sharp: number;
  lift?: boolean;
  flare?: number;
  flatTail?: number;
};
export type PenBox = { x: number; y: number; w: number; h: number };
type Point = Segment["a"];
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
function noise(i: number, j: number) {
  let h = Math.imul(40921, i | 0) ^ Math.imul(11177, j | 0);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return ((h ^ (h >> 16)) & 65535) / 32768 - 1;
}
function joint(strokes: PenStroke[], self: PenStroke, x: number, y: number) {
  for (const stroke of strokes) {
    if (stroke === self) continue;
    const p = stroke.xy;
    for (let k = 2; k < p.length; k += 2) {
      const dx = p[k] - p[k - 2],
        dy = p[k + 1] - p[k - 1],
        rx = x - p[k - 2],
        ry = y - p[k - 1];
      const u = clamp((dx * rx + dy * ry) / (dx * dx + dy * dy), 0, 1);
      if (
        (rx - u * dx) ** 2 + (ry - u * dy) ** 2 <
        (stroke.thickness * 0.55) ** 2
      )
        return true;
    }
  }
  return false;
}
function scar(
  brush: Brush,
  x: number,
  y: number,
  s: number,
  t: number,
  seed: number,
) {
  const grain =
    brush.rough *
    (0.78 * noise(x, y) +
      0.65 * noise(x >> 1, y >> 1) +
      0.45 * noise(x >> 2, y >> 2));
  if (!brush.dry) return grain;
  const trace = noise(((s + seed) * 6) | 0, seed * 100);
  return (
    grain +
    brush.dry *
      (trace * (0.24 + 0.65 * Math.abs(t - 0.5)) +
        Math.min(0, trace + 0.75) * 1.3)
  );
}
function sectionShape(a: Point, b: Point, brush: Brush, tail: boolean) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    len = Math.max(0.01, Math.hypot(dx, dy)),
    cx = dx || dy ? dx / len : 1,
    cy = dy / len;
  const margin = Math.max(a.r, b.r) * (brush.flare ? 1.88 : 1.4) + 1;
  const cut = brush.flare ? 0.26 : brush.round * 0.8 + 0.17,
    // For a level trailing cut, cy * angle + cx = 0 in page coordinates.
    angle =
      tail && brush.flatTail && cx < -0.3 && cy > 0.3
        ? -cx / cy
        : brush.flare
          ? brush.flare * 0.48
          : brush.sharp * 0.38;
  return { len, cx, cy, margin, cut, angle, reach: brush.flare ? 1.95 : 1.5 };
}
// Widen only a free slanted terminal. The other end joins its neighbor.
function flaredEnd(
  { head, tail }: Segment,
  flare: number,
  len: number,
  p: number,
  q: number,
  r: number,
) {
  if (!head && !tail) return -Infinity;
  const edge = head ? -p : p - len;
  const slant = head ? q : -q;
  const amount = flare * clamp(0.7 + edge / (1.6 * r), 0, 1);
  const taper = 0.26 * r - 0.48 * slant * flare;
  const wedge = r - Math.abs(q) + amount * Math.max(0, -slant) * 0.215;
  return Math.min(taper - edge, wedge) + 0.5;
}
function section(raster: Raster, seg: Segment, brush: Brush) {
  const { a, b, head, tail, seed } = seg,
    { mask, w, h } = raster;
  const { len, cx, cy, margin, reach, angle, cut } = sectionShape(
    a,
    b,
    brush,
    tail,
  );
  const left = Math.max(1, Math.floor(Math.min(a.x, b.x) - margin)),
    top = Math.max(1, Math.floor(Math.min(a.y, b.y) - margin));
  const right = Math.min(w - 2, Math.ceil(Math.max(a.x, b.x) + margin)),
    bottom = Math.min(h - 2, Math.ceil(Math.max(a.y, b.y) + margin));
  for (let y = top; y <= bottom; y++)
    for (let x = left; x <= right; x++) {
      const p = (x - a.x) * cx + (y - a.y) * cy,
        q = (y - a.y) * cx - (x - a.x) * cy;
      const u = clamp(p / len, 0, 1);
      const r = a.r + (b.r - a.r) * u;
      const extra = p - u * len;
      const d = Math.sqrt(q * q + extra * extra);
      if (d > r * reach + 1) continue;
      const side = q / Math.max(1, r);
      const strength = scar(brush, x, y, side, u, seed);
      let alpha = r - d + 0.5 + strength * Math.min(2.1, r * 0.27);
      if (brush.flare)
        alpha = Math.max(alpha, flaredEnd(seg, brush.flare, len, p, q, r));
      if (head)
        alpha = Math.min(
          alpha,
          p - cutAngle(q, r, cut, angle) + 0.5 + strength * 3.2,
        );
      if (tail)
        alpha = Math.min(
          alpha,
          len - p - cutAngle(-q, r, cut, angle) + 0.5 + strength * 2,
        );
      if (seg.dry > 0) {
        const ridge = 0.44 + 0.22 * Math.sin(seed);
        const split = Math.abs(side - ridge) * r;
        const scratch = seg.dry * (0.59 + 0.08 * noise(x >> 2, y >> 2));
        alpha = Math.min(alpha, split + 1.4 - (1.1 + r * 0.22) * scratch);
      }
      if (alpha > 0)
        mask[y * w + x] = Math.max(
          mask[y * w + x],
          Math.round(255 * clamp(alpha, 0, 1)),
        );
    }
}
function cutAngle(q: number, r: number, cut: number, angle: number) {
  return -cut * r + q * angle;
}
function arcPoint(
  box: PenBox,
  brush: Brush,
  x: number,
  y: number,
  r: number,
  unit: number,
): Point {
  const u = (x / unit - 50) / 100,
    v = (y - 50) / 100;
  const sx = box.w / (1.12 + (Math.abs(brush.lean) * 0.83) / unit),
    sy = box.h / (1.12 + Math.abs(brush.tilt) * 0.83 * unit);
  return {
    x: box.x + sx * (u + (v * brush.lean) / unit),
    y: box.y + sy * (v + u * brush.tilt * unit),
    r: (r * Math.min(sx / unit, sy)) / 100,
  };
}
function freeEnds(strokes: PenStroke[], stroke: PenStroke) {
  const { xy } = stroke,
    n = xy.length;
  const closed = stroke.round || (xy[0] === xy[n - 2] && xy[1] === xy[n - 1]);
  const first = !closed && !joint(strokes, stroke, xy[0], xy[1]),
    last = !closed && !joint(strokes, stroke, xy[n - 2], xy[n - 1]);

  return { first, last, free: first || last };
}
// Lift and extend only the free terminals. Component joints need the
// full nib width even when the reference shows very sharp whiskers.
function sample(
  brush: Brush,
  phase: number,
  t: number,
  start: boolean,
  end: boolean,
  speed: number,
  strain: number,
  length: number,
  round?: boolean,
) {
  const a = start ? (0.19 + 0.35 * speed) * (1 - t) ** 3 : 0;
  const b = end ? 1.02 * t ** 2 : 0;
  const pressure = Math.max(
    0.073,
    1 +
      Math.sin(phase + t * 2.7) * (round ? 0.018 : 0.11) * brush.bend +
      strain * (0.33 * Math.sin(t * Math.PI) - 0.1) -
      brush.taper * (a + b) * clamp(length / 28, 0.25, 1),
  );
  const u =
    t +
    (end ? t * t * strain * 0.12 : 0) -
    (start ? (1 - t) ** 2 * strain * 0.103 : 0);
  return { u, pressure };
}
// Short descending branches finish a longer gesture. Preserve their terminal
// taper without stretching the upright stroke over the final consonant.
function penTravel(
  brush: Brush,
  length: number,
  free: boolean,
  tail: boolean,
  dx: number,
  dy: number,
) {
  const speed = brush.sharp * clamp((length - 27) / 30, 0, 1);
  if (brush.lift && tail && dy > 0 && dx !== 0 && length < 28)
    return { speed, strain: brush.sharp * 0.85, travel: 28 };
  return { speed, strain: free ? speed : 0, travel: length };
}
function terminalBrush(brush: Brush, dx: number, dy: number, tail: boolean) {
  return brush.flatTail && dx < -10 && dy > 10 && tail
    ? { ...brush, taper: brush.taper * brush.flatTail }
    : brush;
}
function addPath(
  paths: Segment[],
  strokes: PenStroke[],
  index: number,
  brush: Brush,
  box: PenBox,
  unit: number,
  seed: number,
) {
  const stroke = strokes[index];
  const { xy, thickness } = stroke;
  const n = xy.length;
  if (stroke.dot) {
    const a = arcPoint(box, brush, xy[0], xy[1], thickness * 0.5, unit);
    paths.push({ a, b: a, seed, head: false, tail: false, dry: 0 });
    return;
  }
  const { first, last, free } = freeEnds(strokes, stroke);
  const radius = thickness * 0.5;
  const phase = seed * 2.3 + index * 1.7;
  let prev: Point | undefined;
  for (let i = 2; i < n; i += 2) {
    const x = xy[i - 2],
      y = xy[i - 1],
      dx = xy[i] - x,
      dy = xy[i + 1] - y;
    const length = Math.hypot(dx, dy);
    const count = Math.ceil(length / 11);
    const curve =
      brush.bend *
      Math.sin(phase + i) *
      Math.min(stroke.round ? 0.002 : 0.052, (0.36 * radius) / length);
    const { speed, strain, travel } = penTravel(
      brush,
      length,
      free,
      last && i === n - 2,
      dx,
      dy,
    );
    for (let j = i === 2 ? 0 : 1; j <= count; j++) {
      const t = j / count;
      const bend = t * (1 - t) * 4 * curve;
      const start = i === 2 && first,
        end = i === n - 2 && last;
      const { u, pressure } = sample(
        terminalBrush(brush, dx, dy, end),
        phase + i,
        t,
        start,
        end,
        speed,
        strain,
        travel,
        stroke.round,
      );
      const point = arcPoint(
        box,
        brush,
        x + u * dx + dy * bend,
        y + u * dy - dx * bend,
        radius * pressure,
        unit,
      );
      if (prev)
        paths.push({
          a: prev,
          b: point,
          seed: phase,
          head: start && j === 1,
          tail: end && j === count,
          dry:
            (speed * 0.6 + 0.4) * brush.dry * clamp((length - 18) / 28, 0, 1),
        });
      prev = point;
    }
  }
}
export function writePen(
  raster: Raster,
  box: PenBox,
  letter: { unit: number; strokes: PenStroke[] },
  brush: Brush,
  seed: number,
) {
  const paths: Segment[] = [];
  const { strokes, unit } = letter;
  for (let i = 0; i < strokes.length; i++)
    addPath(paths, strokes, i, brush, box, unit, seed);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const { a, b } of paths)
    for (const p of [a, b]) {
      left = Math.min(left, p.x - p.r);
      right = Math.max(right, p.x + p.r);
      top = Math.min(top, p.y - p.r);
      bottom = Math.max(bottom, p.y + p.r);
    }
  const sx = box.w / (right - left),
    sy = box.h / (bottom - top);
  const drift = (p: Point) => ({
    x: box.x + (p.x - 0.5 * (left + right)) * sx,
    y: box.y + (p.y - 0.5 * (top + bottom)) * sy,
    r:
      p.r *
      Math.sqrt(sx * sy) *
      Math.sqrt(1 - Math.max(0, brush.tilt * brush.lean)),
  });
  for (const s of paths) {
    s.a = drift(s.a);
    s.b = drift(s.b);
  }
  if (tryPenPaths(raster, paths, brush)) return;
  for (const s of paths) section(raster, s, brush);
}
