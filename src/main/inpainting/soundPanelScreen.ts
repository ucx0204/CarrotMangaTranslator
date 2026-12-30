import type { PixelRect } from "./maskGeometry";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { rasterContour, sampleContour } from "./dialogueContourTrace";
import { fitPanelScreen } from "./screenedSoundTexture";
type Field = {
  sx: number;
  sy: number;
  w: number;
  h: number;
  r: PixelRect;
  o: PaperSelection;
  data: Uint8Array;
  gray: Uint8Array;
  index: (u: number, v: number) => number;
  value: (u: number, v: number) => number;
};
type Gap = { x: number; start: number; end: number };

type PanelSamples = {
  gray: Uint8Array;
  w: number;
  h: number;
  points: number[];
  offset: number;
};

function gridPoint(gray: Uint8Array, w: number, i: number) {
  let sum = 0,
    square = 0,
    dots = 0,
    light = 0,
    black = 0;
  for (let a = -2; a <= 2; a++)
    for (let b = -2; b <= 2; b++) {
      const g = gray[i + a * w + b];
      sum += g;
      square += g * g;
      dots += Number(g < 90);
      light += Number(g >= 220);
      black += Number(g < 19);
    }
  const mean = sum / 25;
  return (
    mean > 136 &&
    mean < 210 &&
    square / 25 - mean * mean >= 41 ** 2 &&
    dots >= 2 &&
    dots <= 8 &&
    light >= 3 &&
    black <= 5
  );
}

function readSample(c: Field, u: number, v: number) {
  const { sx, sy, r, o } = c;
  const x = sx > 0 ? r.x + u : r.x + r.w - 1 - u;
  const y = sy > 0 ? r.y + v : r.y + r.h - 1 - v;
  if (x < 0 || x >= o.width) return;
  const p = (y * o.width + x) * 4,
    g = o.bitmap[p + 1];
  if (g !== o.bitmap[p] || g !== o.bitmap[p + 2] || o.bitmap[p + 3] !== 255)
    return;
  return u < c.w && c.data[c.index(u, v)] ? 255 : g;
}
function samples(c: Field, start: number): PanelSamples | undefined {
  const w = 40,
    h = c.h;
  if (h < 45 || h > 110 || w < c.w - start + 5) return;
  const gray = new Uint8Array(w * h);
  const points = [];
  for (let v = 0; v < h; v++)
    for (let t = 0; t < w; t++) {
      const g = readSample(c, start + t, v);
      if (g === undefined) return;
      gray[v * w + t] = g;
    }
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      if (gridPoint(gray, w, i)) points.push(i);
    }
  return { gray, w, h, points, offset: start };
}

function haloExtent(c: Field, col: Gap) {
  const start = col.x + 1;
  if (c.w - start < 6 || c.w - start > 0.29 * c.w) return;
  const lengths = new Uint8Array(c.h);
  let count = 0,
    marked = 0;
  for (let v = col.start; v <= col.end; v++) {
    let u = start,
      owned = 0;
    while (u < c.w && c.value(u, v) >= 204) {
      owned += c.data[c.index(u, v)];
      u++;
    }
    if (u >= c.w - 1 || u - start > 0.22 * c.w) return;
    if (u - start >= 3) {
      lengths[v] = u - start;
      count += u - start;
      marked += owned;
    }
  }
  if (count >= 110 && marked > 0.32 * count) return lengths;
}
export function fillHalftone(c: Field, col: Gap, pixels: Uint8Array) {
  const edge = haloExtent(c, col);
  if (!edge) return;
  const s = samples(c, col.x + 1);
  const fit = s && fitPanelScreen(s);
  if (!fit || !s || !verifiedBank(s, edge, fit)) return;
  for (let v = 0; v < c.h; v++) {
    if (!edge[v]) continue;
    for (let x = 0; x < edge[v]; x++) {
      const i = c.index(s.offset + x, v);
      const k = v * s.w + x;
      const value = Math.min(
        255,
        Math.max(
          0,
          Math.round(fit.center + fit.gain * (fit.value(k) - fit.center)),
        ),
      );
      if (!c.data[i] && c.gray[i] - value <= 10) continue;
      c.data[i] = 1;
      pixels.fill(value, i * 3, i * 3 + 3);
    }
  }
  continuePen(c, s, edge, pixels);
}

// A nearby diagonal can end at the white outline of the sound. Require
// consecutive dark pairs on the exposed side and a short extrapolation
// wholly inside the same white gap. A single dark dot is never an anchor.
type Ridge = { x: number; y: number; width: number };
function ridge(s: PanelSamples, x: number, y: number) {
  if (x < 0 || x >= s.w || y < 4 || y > s.h - 5) return;
  const k = y * s.w + x,
    d = s.w;
  if (s.gray[k] >= 72) return;
  let a = 0,
    b = 0;
  while (a < 4 && s.gray[k - (a + 1) * d] < 82) a++;
  while (b < 4 && s.gray[k + (b + 1) * d] < 82) b++;
  if (a + b < 1 || a + b > 5) return;
  return { x, y: y + (b - a) / 2, width: a + b + 1 };
}
function nextRidge(s: PanelSamples, p: Ridge, prev: Ridge, k: number) {
  const y = prev.y + (k === 1 ? 0 : (prev.y - p.y) / (k - 1));
  const options: Ridge[] = [];
  for (let j = Math.round(y) - 2; j <= Math.round(y) + 2; j++) {
    const q = ridge(s, p.x + k, j);
    if (!q || Math.abs(q.y - y) > 1.5 || Math.abs(q.y - prev.y) > 1.6) continue;
    if (!options.some((t) => t.y === q.y)) options.push(q);
  }
  if (options.length === 1) return options[0];
}
function follow(s: PanelSamples, p: Ridge) {
  const line = [p];
  for (let k = 1; k <= 11; k++) {
    const q = nextRidge(s, p, line[line.length - 1], k);
    if (!q) break;
    line.push(q);
  }
  if (line.length < 10 || line.length < p.x + 3) return;
  const center = (line.length - 1) / 2;
  let y = 0,
    num = 0,
    den = 0;
  for (const [j, t] of line.entries()) {
    y += t.y;
    num += (j - center) * t.y;
    den += (j - center) ** 2;
  }
  const m = num / den,
    b = y / line.length - m * (center + p.x);
  const err = Math.max(...line.map((t) => Math.abs(t.y - m * t.x - b)));
  if (err > 0.92 || Math.abs(m) > 1.05 || b < 3 || b > s.h - 4) return;
  const width = line.map((t) => t.width).sort((a, b) => a - b)[
    Math.floor(line.length / 2)
  ];
  return { m, b, width, n: line.length, start: p.x, err };
}
function underpass(s: PanelSamples, edge: Uint8Array) {
  const tracks = [];
  for (let y = 4; y < s.h - 4; y++) {
    if (edge[y] < 3 || edge[y] > 9) continue;
    for (let dx = 0; dx <= 1; dx++) {
      const p = ridge(s, edge[y] + dx, y);
      if (!p) continue;
      const fit = follow(s, p);
      if (!fit) continue;
      tracks.push(fit);
    }
  }
  return tracks;
}

function continuePen(
  c: Field,
  s: PanelSamples,
  edge: Uint8Array,
  pixels: Uint8Array,
) {
  const tracks = underpass(s, edge),
    fit = tracks[0];
  if (!fit || tracks.some((t) => Math.abs(t.b - fit.b) > 1)) return;
  const { b, m, start, width } = fit;
  const slope = Math.hypot(1, m);
  const endpoint = (x: number, d: number) => ({
    x: x + 1,
    y: b + m * x,
    dx: d / slope,
    dy: (m * d) / slope,
    width: width / slope,
    noise: fit.err,
    length: fit.n,
    shade: 12,
  });
  const dist = start * slope;
  const bridge = sampleContour(
    endpoint(0, 1),
    endpoint(start, -1),
    dist,
    dist / 3,
  );
  const allowed = (x: number, y: number) =>
    x >= 0 && x < s.w && x < edge[y] + 1 && s.gray[y * s.w + x] > 165;
  for (let x = 0; x < start; x++)
    if (!allowed(x, Math.round(b + m * x))) return;
  rasterContour({ width: s.w + 2, height: s.h }, bridge, (q, v) => {
    const x = (q % (s.w + 2)) - 1,
      y = Math.floor(q / (s.w + 2));
    if (!allowed(x, y)) return;
    const i = c.index(s.offset + x, y);
    if (v < Math.min(pixels[3 * i], s.gray[y * s.w + x])) {
      c.data[i] = 1;
      pixels.fill(v, 3 * i, 3 * i + 3);
    }
  });
}
// Check the unseen samples closest to the hole separately. The page can
// have the same pitch in several places but a different phase in each.
function verifiedBank(
  s: PanelSamples,
  edge: Uint8Array,
  fit: NonNullable<ReturnType<typeof fitPanelScreen>>,
) {
  let n = 0,
    xx = 0,
    xy = 0,
    yy = 0,
    err = 0,
    dots = 0,
    close = 0;
  for (let j = 0; j < s.points.length; j += 5) {
    const k = s.points[j],
      x = k % s.w,
      y = Math.floor(k / s.w);
    if (!edge[y] || x - edge[y] > 16) continue;
    n++;
    const a = s.gray[k] - fit.center,
      b = fit.value(k) - fit.center;
    xx += a * a;
    xy += a * b;
    yy += b * b;
    err += Math.abs(a - b);
    if (a < -60) {
      dots++;
      if (b < -12) close++;
    }
  }
  return (
    n >= 64 &&
    dots >= 12 &&
    close > 0.82 * dots &&
    err < 32 * n &&
    xy > 0.78 * Math.sqrt(xx * yy)
  );
}
