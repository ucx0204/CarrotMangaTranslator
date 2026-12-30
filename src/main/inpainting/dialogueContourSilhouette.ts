import {
  sampleContour,
  type ContourField as Field,
  type Endpoint,
} from "./dialogueContourTrace";
import { admitted } from "./dialogueContourBanks";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { median } from "./qwenSoundRim";

type Bank = {
  w: number;
  h: number;
  x: (u: number) => number;
  y: (v: number) => number;
  gray: (u: number, v: number) => number;
};
type Scan = { center: number; slope: number };

// Work outwards from the centre of the associated speech bubble. A white
// reading halo can inflate the silhouette, never eat into the white paper.
function bank(f: Field, word: Rect): Bank | undefined {
  const { w, h } = word;
  const body = sourceBox(f.block, f.page);
  if (
    w < 18 ||
    w > 96 ||
    h < 1.3 * w ||
    h > 3.6 * w ||
    word.y < 16 ||
    word.y + h + 16 >= f.page.height ||
    word.x < 16 ||
    word.x + w + 16 >= f.page.width
  )
    return;
  const right = body.x + body.w / 2 < word.x + w / 2;
  const x = (u: number) => (right ? word.x + u : word.x + w - 1 - u);
  const y = (v: number) => word.y + v;
  const gray = (u: number, v: number) =>
    f.result[4 * (f.page.width * y(v) + x(u)) + 1];
  return { w, h, x, y, gray };
}

function roof({ gray }: Bank, u: number) {
  for (let v = -12; v <= 13; v++) {
    const a = gray(u, v),
      b = gray(u, v + 1);
    if (a > 127 || b <= 127 || gray(u, v - 3) > 33 || gray(u, v + 4) < 220)
      continue;
    return v + (127 - a) / (b - a);
  }
}

function side({ gray, w }: Bank, v: number) {
  for (let u = -1; u < w; u++) {
    const a = gray(u, v),
      b = gray(u + 1, v);
    if (a < 127 || b >= 127 || gray(u - 3, v) < 213) continue;
    return u + (a - 127) / (a - b);
  }
}

// Estimate the two exposed tangents, accepting only a subpixel fit across
// eleven consecutive scan lines. Missing observations are not extrapolated.
function measure(at: (t: number) => number | undefined, sign: number) {
  const series = [];
  for (let t = 1; t <= 11; t++) {
    const value = at(t * sign);
    if (value === undefined) return;
    series.push(value);
  }
  const slope = (sign * series.reduce((a, b, i) => a + (i - 5) * b, 0)) / 110;
  const center = series.reduce((a, b) => a + b, 0) / 11 - 6 * slope * sign;
  const error =
    series.reduce(
      (a, b, i) => a + Math.abs(center + slope * sign * (i + 1) - b),
      0,
    ) / 11;
  if (error < 0.4) return { slope, center };
}

function tip(x: number, y: number, dx: number, dy: number): Endpoint {
  const size = Math.hypot(dx, dy);
  return {
    x,
    y,
    dx: dx / size,
    dy: dy / size,
    shade: 0,
    width: 1,
    noise: 0,
    length: 11,
  };
}

function anchors(b: Bank) {
  const a = measure((t) => roof(b, t), -1),
    c = measure((t) => side(b, b.h + t), 1);
  if (
    !a ||
    !c ||
    a.slope < 0.18 ||
    a.slope > 0.88 ||
    c.slope < 0.035 ||
    c.slope > 0.4
  )
    return;
  if (Math.abs(a.center) > 5 || c.center < 0.39 * b.w || c.center > 0.85 * b.w)
    return;
  const p = tip(0, a.center, 1, a.slope),
    q = tip(c.center, b.h, -c.slope, -1);
  return { p, q, d: Math.hypot(q.x - p.x, q.y - p.y) };
}
type Anchors = NonNullable<ReturnType<typeof anchors>>;

function profile(
  { p, q, d }: Anchors,
  k: number,
  track: (number | undefined)[],
) {
  const { points } = sampleContour(
    { ...p, dx: p.dx * k, dy: p.dy * k },
    q,
    d,
    0.36 * d,
  );
  const rows: Scan[] = [];
  let debt = 0,
    index = 0;
  for (let v = 0; v < track.length; v++) {
    while (index < points.length - 1 && points[index].y < v) index++;
    const a = points[Math.max(0, index - 1)],
      b = points[index];
    const slope = index ? (b.x - a.x) / (b.y - a.y) : p.dx / p.dy;
    const center = a.x + (v - a.y) * slope;
    const gap = (track[v] ?? center) - center;
    if (gap < -0.55 || slope < 0) return;
    debt += Math.max(0, -gap);
    rows.push({ center, slope });
  }
  if (debt <= 0.021 * track.length) return rows;
}

function shape(bank: Bank) {
  const ends = anchors(bank);
  if (!ends) return;
  const track = Array.from({ length: bank.h }, (_, v) => side(bank, v));
  // Keep the fullest curve contained by all visible portions of the rim.
  for (let k = 22; k >= 8; k--) {
    const rows = profile(ends, k / 20, track);
    if (rows) return { rows, track };
  }
}
type Shape = NonNullable<ReturnType<typeof shape>>;

function solid(b: Bank, s: Shape, mask: Mask) {
  const shades = [];
  let inside = 0,
    aligned = 0,
    raised = 0;
  for (const [v, { center }] of s.rows.entries()) {
    const u = Math.round(center),
      edge = s.track[v];
    if (edge === undefined) continue;
    const y = b.y(v);
    if (read(mask, b.x(u - 10), y) && !read(mask, b.x(u + 12), y)) aligned++;
    if (b.gray(u - 5, v) >= 230) inside++;
    if (edge - center > b.w * 0.14) raised++;
    const outer = Math.round(edge);
    const dark = Math.max(b.gray(outer + 2, v), b.gray(outer + 4, v));
    if (dark < 58) shades.push(dark);
  }
  if (
    Math.min(
      inside / 0.94,
      aligned / 0.86,
      raised / 0.27,
      shades.length / 0.69,
    ) >= b.h
  )
    return median(shades);
}

// Stop at the first dark edge of each exposed white patch. In particular
// never run through it to a bright object behind the balloon.
function limit(b: Bank, near: Mask, v: number) {
  const y = b.y(v);
  let cap = -1;
  for (let u = 0; u < b.w; u++) {
    if (b.gray(u, v) < 128 || !read(near, b.x(u), y)) continue;
    let q = u + 1;
    while (q < b.w && b.gray(q, v) > 78) q++;
    if (q >= b.w) break;
    cap = q + Number(b.gray(q + 1, v) < 29 && b.gray(q + 2, v) < 20);
    u = q;
  }
  return Math.min(cap, b.w - 1);
}

function plan(f: Field, b: Bank, s: Shape, peers: Rect[], dark: number) {
  const { bounds, data } = f.owner;
  const near = {
    bounds,
    data: dilateBinaryMaskDisk(data, bounds.w, bounds.h, 5),
  };
  const points = [];
  let erased = 0;
  for (const [v, { center, slope }] of s.rows.entries()) {
    const end = limit(b, near, v),
      y = b.y(v);
    for (let u = 0; u <= end; u++) {
      const x = b.x(u),
        i = f.page.width * y + x;
      const d = (u - center) / Math.hypot(1, slope);
      if (d < -2.65 || !read(near, x, y)) continue;
      const tone = Math.round(dark + (255 - dark) / (1 + Math.exp(d * 2.39)));
      if (b.gray(u, v) <= tone) continue;
      if (!admitted(f, peers, x, y, i)) return;
      if (f.changed[i] && read(f.owner, x, y) && f.original[4 * i + 1] < 143)
        erased++;
      points.push({ i, tone });
    }
  }
  if (erased >= 0.08 * points.length && erased >= b.h) return points;
}

export function restoreSilhouette(
  f: Field,
  word: Rect,
  bubbles: Field["segmentation"]["detections"],
  peers: Rect[],
) {
  if (!f.readingBounds || bubbles.length !== 1) return;
  const b = bank(f, word);
  const s = b && shape(b);
  if (!b || !s) return;
  const mask = nativeKoharuTextInstance(bubbles[0], f.page, "bubble");
  if (!mask) return;
  const shade = solid(b, s, mask);
  if (shade === undefined || shade > 15) return;
  const points = plan(f, b, s, peers, shade);
  if (!points) return;
  for (const { i, tone } of points) {
    f.result.fill(tone, 4 * i, 4 * i + 3);
    f.changed[i] = 1;
  }
  return true;
}
