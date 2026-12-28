import type { PixelRect } from "./maskGeometry";
import type { printMaskGrid } from "./qwenPrintedPigment";
import { screenLuma } from "./ideogramScreen";

type Layer = { b: PixelRect; grid: ReturnType<typeof printMaskGrid> };
type Input = { bitmap: Buffer; width: number; reviewedRow?: boolean };
export type Foil = { bounds: PixelRect; edges: Array<[number, number]> };

function gold(a: number, g: number, r: number) {
  return (
    r >= 88 &&
    r < 217 &&
    r > g &&
    g - a >= 28 &&
    g - a >= 0.35 * (r - a) &&
    r - a >= 67
  );
}
function redInk(a: number, g: number, r: number) {
  return r >= 145 && r - g > 85 && r - a > 86;
}
function primaryRed(a: number, g: number, r: number) {
  return r - g > 136 && r - a > 132 && r >= 165;
}
function classify(
  o: Input,
  l: Layer,
  anchor: Uint8Array,
  accent: Uint8Array,
  d: Float32Array,
) {
  const { b } = l,
    n = anchor.length;
  const ink = new Uint8Array(n),
    foil = new Uint8Array(n),
    chips = new Uint8Array(n);
  let red = 0,
    yellow = 0,
    face = 0,
    trim = 0;
  for (let i = 0; i < n; i++) {
    const p = 4 * ((b.y + Math.floor(i / b.w)) * o.width + b.x + (i % b.w));
    const a = o.bitmap[p],
      g = o.bitmap[p + 1],
      r = o.bitmap[p + 2];
    ink[i] = Number(redInk(a, g, r));
    foil[i] = Number(gold(a, g, r));
    if (!anchor[i] && primaryRed(a, g, r) && d[i] < 18) chips[i] = 1;
    if (anchor[i]) {
      red += ink[i];
      face++;
    }
    if (accent[i]) {
      yellow += foil[i];
      trim++;
    }
  }
  if (red >= 0.75 * face && yellow >= 0.78 * trim && trim >= 0.006 * n)
    return { ink, foil, chips };
}

function connected(
  l: Layer,
  mask: Uint8Array,
  min: number,
  accept: (points: number[]) => boolean,
) {
  const result = new Uint8Array(mask.length);
  for (const { rect: r, data } of l.grid.components(mask, min)) {
    const points: number[] = [];
    for (let i = 0; i < data.length; i++)
      if (data[i])
        points.push((r.y + Math.floor(i / r.w)) * l.b.w + r.x + (i % r.w));
    if (accept(points)) for (const i of points) result[i] = 1;
  }
  return result;
}

function edgePigment(a: number, g: number, r: number) {
  return (
    r >= 132 &&
    r <= 212 &&
    r - g > 58 &&
    g - a > 20 &&
    r - a > 90 &&
    g - a <= 0.45 * (r - a)
  );
}
function reference(blue: number, green: number, red: number) {
  return (
    green >= 70 &&
    red >= 90 &&
    red < 174 &&
    red - green >= 12 &&
    red - green <= 42 &&
    green - blue > 62
  );
}
// Match only the warm, mixed edge between the measured red ink and a
// gold contour. A reference inside the original ornament must explain its
// brightness. Preserve the exact integer luminance and the entire core.
function foilEdge(o: Input, l: Layer, i: number, accent: Uint8Array) {
  const {
      b: { x, y, w, h },
    } = l,
    { bitmap: s, width } = o;
  const u = i % w,
    v = Math.floor(i / w),
    k = (y + v) * width + x + u,
    p = 4 * k;
  const a = s[p],
    g = s[p + 1],
    r = s[p + 2];
  if (!edgePigment(a, g, r)) return;
  let best = Infinity,
    value;
  const light = screenLuma(s, p);
  for (let j = Math.max(0, v - 8); j <= Math.min(h - 1, v + 8); j++)
    for (let t = Math.max(0, u - 8); t <= Math.min(w - 1, u + 8); t++) {
      if (!accent[j * w + t]) continue;
      const q = 4 * ((y + j) * width + x + t),
        blue = s[q],
        green = s[q + 1],
        red = s[q + 2];
      if (!reference(blue, green, red)) continue;
      const shift = light - screenLuma(s, q);
      if (Math.abs(shift) > 12 || blue + shift < 0) continue;
      const score = shift ** 2 + (u - t) ** 2 + (v - j) ** 2;
      if (score >= best) continue;
      best = score;
      value = blue + shift + 256 * (green + shift) + 65536 * (red + shift);
    }
  if (value !== undefined) return [k, value] as [number, number];
}

function adjust(
  d: number,
  tip: number,
  protect: number,
  preserve: number,
  ink: number,
) {
  if (preserve || (protect <= 1.45 && !ink)) return Infinity;
  const next = Math.min(d, tip + 3);
  return ink && protect <= 2.5 && next <= 18 ? Math.min(next, 13) : next;
}
function measureFoil(
  o: Input,
  l: Layer,
  anchor: Uint8Array,
  accent: Uint8Array,
  d: Float32Array,
  protect: Float32Array,
) {
  const m = classify(o, l, anchor, accent, d);
  if (!m) return;
  const keep = connected(
    l,
    m.foil,
    24,
    (points) =>
      points.reduce((n, k) => n + accent[k], 0) >= 0.32 * points.length,
  );
  // A tiny terminal cut away by the foil can fall under the ordinary minimum
  // stroke size. Require both nearby face ink and a visible crossing.
  const stumps = connected(
    l,
    m.chips,
    5,
    (points) =>
      points.length <= 0.0015 * d.length &&
      points.reduce((n, k) => n + Number(protect[k] < 5), 0) >= 3,
  );
  if (
    !stumps.some(Boolean) ||
    !keep.some((v, i) => !!v && protect[i] > 1.45 && d[i] <= 13)
  )
    return;
  const tips = l.grid.distance(stumps);
  const edges: Foil["edges"] = [];
  for (let j = 0; j < d.length; j++) {
    if (anchor[j]) continue;
    if (
      !accent[j] &&
      d[j] <= 4 &&
      (keep[j] || (protect[j] <= 1.45 && !m.ink[j]))
    ) {
      const edge = foilEdge(o, l, j, accent);
      if (edge) {
        edges.push(edge);
        continue;
      }
    }
    d[j] = adjust(d[j], tips[j], protect[j], accent[j] | keep[j], m.ink[j]);
  }
  return { bounds: l.b, edges };
}
export function protectFoil(
  o: Input,
  l: Layer,
  anchor: Uint8Array,
  accent: Uint8Array,
  d: Float32Array,
) {
  const protect = l.grid.distance(accent);
  if (o.reviewedRow) {
    const proof = measureFoil(o, l, anchor, accent, d, protect);
    if (proof) return proof;
  }
  for (let j = 0; j < d.length; j++)
    if (!anchor[j] && protect[j] <= 1.45) d[j] = Infinity;
}
