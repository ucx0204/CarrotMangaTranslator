import { expandRect, pointInRect, type PixelRect } from "./maskGeometry";
import { median } from "./qwenSoundRim";

type Point = { x: number; y: number };
type Run = { center: number; ink: number; dark: number };
export type Endpoint = Point & {
  dx: number;
  dy: number;
  noise: number;
  width: number;
  shade: number;
  length: number;
};
export type ContourSample = Point & { width: number };

function sampleLine(image: Buffer, start: number, step: number, n: number) {
  const row: Run[] = [];
  const shade = (p: number) => image[start + p * step];
  for (let p = 0; p < n;) {
    if (shade(p) >= 180) {
      p++;
      continue;
    }
    const left = p++;
    while (p < n && shade(p) < 180) p++;
    if (left <= 1 || p >= n - 1 || p - left > 10) continue;
    let ink = 0,
      weighted = 0,
      dark = 255;
    for (let i = left - 1; i <= p; i++) {
      const v = shade(i),
        mass = (255 - v) / 255;
      ink += mass;
      weighted += i * mass;
      dark = Math.min(v, dark);
    }
    if (dark <= 127 && ink >= 0.72 && ink <= 8.2)
      row.push({ center: weighted / ink, ink, dark });
  }
  return row;
}

// A tip must end in empty paper and have an unbranched, nearly constant
// width pen behind it. Fit its tangent in the original pixel grid.
function follow(rows: Run[][], t: number, head: Run, step: number) {
  if (rows[t + step].some((r) => Math.abs(r.center - head.center) < 2.2))
    return;
  const chain = [head];
  let prev = head.center,
    slope = 0;
  for (let i = 1; i < 15; i++) {
    const row = rows[t - i * step];
    if (!row) break;
    const matches = row.filter(
      (r) => Math.abs(r.center - prev - slope) < (i > 1 ? 1.75 : 2.55),
    );
    if (matches.length !== 1 || Math.abs(matches[0].center - prev) > 2.5) break;
    chain.push(matches[0]);
    prev = matches[0].center;
    slope = (prev - head.center) / i;
  }
  return chain.length >= 9 ? chain : undefined;
}

function tangent(
  chain: Run[],
  step: number,
  horizontal: boolean,
  tip: Point,
): Endpoint | undefined {
  const mass = median(chain.map((v) => v.ink));
  if (chain.filter((v) => Math.abs(v.ink - mass) > mass * 0.38).length > 4)
    return;
  const length = chain.length,
    middle = (length - 1) / 2;
  let a = 0,
    b = 0,
    c = 0;
  for (const [k, run] of chain.entries()) {
    a += (k - middle) * run.center;
    b += (k - middle) ** 2;
    c += run.center;
  }
  const slope = a / b,
    intercept = c / length - slope * middle;
  const noise =
    chain.reduce((s, v, i) => s + (v.center - intercept - i * slope) ** 2, 0) /
    length;
  if (noise > 0.32) return;
  const scale = Math.hypot(1, slope);
  return {
    ...tip,
    dx: (horizontal ? step : -slope) / scale,
    dy: (horizontal ? -slope : step) / scale,
    noise,
    width: mass / scale,
    shade: median(chain.map((v) => v.dark)),
    length,
  };
}

function scan(
  image: Buffer,
  stride: number,
  frame: PixelRect,
  near: PixelRect,
  horizontal: boolean,
) {
  const { x, y, w, h } = frame;
  const lines = horizontal ? w : h,
    pixels = horizontal ? h : w,
    step = horizontal ? stride : 1;
  const rows = Array.from({ length: lines }, (_, t) => {
    const at = (y * stride + x + t * (horizontal ? 1 : stride)) * 4 + 1;
    return sampleLine(image, at, 4 * step, pixels);
  });
  const ends: Endpoint[] = [];
  function consider(t: number, run: Run, point: Point) {
    for (const direction of [1, -1]) {
      const chain = follow(rows, t, run, direction);
      const end = chain && tangent(chain, direction, horizontal, point);
      if (end) ends.push(end);
    }
  }
  for (let t = 1; t < lines - 1; t++)
    for (const run of rows[t]) {
      const point = {
        x: x + (horizontal ? t : run.center),
        y: y + (horizontal ? run.center : t),
      };
      if (!pointInRect(point, near)) continue;
      consider(t, run, point);
      if (ends.length > 48) return [];
    }
  return ends;
}

export function contourEnds(
  result: Buffer,
  size: { width: number; height: number },
  word: PixelRect,
  em: number,
) {
  const { width, height } = size;
  const frame = expandRect(word, width, height, Math.ceil(em * 1.8)),
    near = expandRect(word, width, height, Math.ceil(em * 0.8));
  const ends = [
    ...scan(result, width, frame, near, false),
    ...scan(result, width, frame, near, true),
  ].sort((a, b) => b.length - a.length || a.noise - b.noise);
  return ends.filter(
    (a, i) =>
      !ends
        .slice(0, i)
        .some(
          (b) =>
            Math.hypot(b.x - a.x, b.y - a.y) < 3 &&
            a.dx * b.dx + a.dy * b.dy > 0.8,
        ),
  );
}

export function contourArc(p: Endpoint, q: Endpoint, dist: number) {
  const dx = (q.x - p.x) / dist,
    dy = (q.y - p.y) / dist;
  const c0 = dx * p.dx + dy * p.dy,
    c1 = -dx * q.dx - dy * q.dy,
    dot = -p.dx * q.dx - p.dy * q.dy;
  // Each end must face the gap. Reject the straight double lines of an
  // inset frame and heavily asymmetric hooks in individual glyphs.
  const bisector = Math.sqrt(Math.max(0, (1 + dot) / 2));
  if (
    Math.min(c0, c1) < 0.62 ||
    dot < 0.06 ||
    dot > 0.9985 ||
    c0 + c1 < Math.max(1.62, 1.84 * bisector)
  )
    return;
  const scale = (dist * 2) / 3 / (1 + bisector);
  const points: ContourSample[] = [];
  const steps = Math.ceil(dist);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps,
      r = 1 - t,
      a = 3 * t * r * r * scale,
      b = 3 * t * t * r * scale,
      u = (3 - 2 * t) * t * t;
    points.push({
      x: p.x + u * (q.x - p.x) + a * p.dx + b * q.dx,
      y: p.y + u * (q.y - p.y) + a * p.dy + b * q.dy,
      width: p.width * r + q.width * t,
    });
  }
  return { p, q, points, dx, dy };
}
