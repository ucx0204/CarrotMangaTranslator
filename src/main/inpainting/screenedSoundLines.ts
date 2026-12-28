import type { screenedSoundBoundary } from "./qwenSoundPen";

type Face = NonNullable<ReturnType<typeof screenedSoundBoundary>>;
type Point = { x: number; y: number };
type Pen = Point & { dx: number; dy: number; radius: number };
type Gap = { a: Pen; b: Pen; cost: number; length: number };
const span = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function tip(p: Face["ends"][number]) {
  const { rect: r, data, area } = p;
  let x = 0,
    y = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    x += i % r.w;
    y += Math.floor(i / r.w);
  }
  return { x: x / area + r.x, y: y / area + r.y };
}

function direction(f: Face, mark: Face["ends"][number]): Pen | undefined {
  const { x, y } = tip(mark);
  let dx = 0,
    dy = 0,
    count = 0,
    weight = 0;
  const { w } = f.bounds;
  if (Math.max(mark.rect.w, mark.rect.h) > 8) return;
  for (let v = Math.floor(y) - 8; v <= y + 8; v++) {
    for (let u = Math.floor(x) - 8; u <= x + 8; u++) {
      const r = Math.hypot(x - u, y - v),
        i = v * w + u;
      if (!f.art[i] || r < 4 || r > 8) continue;
      dx += x - u;
      dy += y - v;
      count++;
      weight += (255 - f.gray[i]) / 200;
    }
  }
  const norm = Math.hypot(dx, dy);
  if (count < 3 || norm < 2 * count) return;
  const radius = Math.min(
    2.2,
    Math.max(0.65, Math.min(1.6, weight / 8), mark.area / 3.5),
  );
  return { x, y, dx: dx / norm, dy: dy / norm, radius };
}

function gap(f: Face, a: Pen, b: Pen): Gap | undefined {
  const length = span(a, b);
  if (length < 6 || length > Math.min(55, 9 * f.radius)) return;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const start = (a.dx * dx + a.dy * dy) / length;
  const end = -(b.dx * dx + b.dy * dy) / length;
  if (Math.min(start, end) < 0.64 || start + end < 1.55) return;
  let through = 0;
  for (let k = 2; k <= 18; k++) {
    const x = Math.round(a.x + (k * dx) / 20),
      y = Math.round(a.y + (k * dy) / 20);
    through += f.data[y * f.bounds.w + x];
  }
  if (through >= 14)
    return { a, b, length, cost: length / Math.min(start, end) };
}

// Never join endpoints across exposed paper. Draw into the already owned
// pixels only, following both tangents and the ink weight on the banks.
function paint(f: Face, shade: Uint8Array, point: Point, r: number) {
  const { x, y } = point;
  for (let v = Math.ceil(y - 3); v <= y + 3; v++) {
    for (let u = Math.ceil(x - 3); u <= x + 3; u++) {
      const at = v * f.bounds.w + u;
      if (!f.data[at]) continue;
      const coverage = Math.min(
        1,
        Math.max(0, (r + 0.58 - Math.hypot(x - u, y - v)) / 1.16),
      );
      shade[at] = Math.min(shade[at], Math.round(255 - 244 * coverage));
    }
  }
}

function curve(f: Face, shade: Uint8Array, { a, b, length }: Gap) {
  const step = 0.25 / length;
  const slope = 0.38 * length;
  const minWidth = Math.min(a.radius, b.radius);
  for (let t = 0; t <= 1 + step; t += step) {
    const u = 1 - t;
    const x =
      u * u * (1 + 2 * t) * a.x +
      t * t * (1 + 2 * u) * b.x +
      3 * u * t * slope * (u * a.dx + t * b.dx);
    const y =
      u * u * (1 + 2 * t) * a.y +
      t * t * (1 + 2 * u) * b.y +
      3 * u * t * slope * (u * a.dy + t * b.dy);
    const taper = Math.max(0, 1 - (Math.min(t, u) * length) / 9);
    const radius = Math.min(
      minWidth + 0.38 + taper * taper,
      u * a.radius + t * b.radius,
    );
    paint(f, shade, { x, y }, radius);
  }
}

export function continueSoundLines(f: Face, shade: Uint8Array) {
  if (!f.ends.length) return true;
  if (f.ends.length > 12) return false;
  const pens: Pen[] = [];
  for (const mark of f.ends) {
    const p = direction(f, mark);
    if (!p) return false;
    pens.push(p);
  }
  const pairs: Gap[] = [];
  for (const [i, p] of pens.entries()) {
    for (let j = i + 1; j < pens.length; j++) {
      const join = gap(f, p, pens[j]);
      if (join) pairs.push(join);
    }
  }
  const used = new Set<Pen>();
  for (const join of pairs.sort((a, b) => a.cost - b.cost)) {
    if (used.has(join.a) || used.has(join.b)) continue;
    used.add(join.a);
    used.add(join.b);
    curve(f, shade, join);
  }
  return pens.every((p) => Array.from(used).some((q) => span(p, q) <= 5.5));
}
