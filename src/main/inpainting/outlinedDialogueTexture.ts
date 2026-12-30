import {
  contourArc,
  contourEnds,
  rasterContour,
  type Endpoint,
} from "./dialogueContourTrace";
import type { PixelRect } from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";

type Plate = {
  bounds: PixelRect;
  gray: Uint8Array;
  outline: Uint8Array;
  rect: PixelRect;
  em: number;
};

type Bed = {
  level: number;
  mean: number;
  spread: number;
  trusted: Uint8Array;
};

// Bright outlines on pale screens often cover the only useful sample inside
// the detector box. Measure both sides of the whole silhouette instead.
function texture(gray: Uint8Array, distance: Float32Array): Bed | undefined {
  const samples = gray
    .filter((_, i) => distance[i] >= 2.5 && distance[i] <= 8)
    .sort();
  if (samples.length < 250) return;
  const level = samples[samples.length >> 1];
  if (level < 154 || level > 224) return;
  const clean = samples.filter((v) => Math.abs(v - level) <= 15);
  if (clean.length < 0.86 * samples.length) return;
  const mean = clean.reduce((a, v) => a + v, 0) / clean.length;
  const spread = Math.sqrt(
    clean.reduce((a, v) => a + (v - mean) ** 2, 0) / clean.length,
  );
  if (spread > 6 || Math.abs(mean - level) > 2) return;
  const trusted = gray.map((v, i) =>
    Number(Math.abs(v - level) <= 15 && distance[i] >= 2.5),
  );
  return { level, mean, spread, trusted };
}

const cell = 8;
function tileScore(f: Plate, t: Bed, x: number, y: number) {
  const {
    gray,
    bounds: { w },
  } = f;
  let sum = 0,
    sq = 0;
  for (let v = y; v < y + cell; v++) {
    let i = v * w + x;
    for (let k = 0; k < cell; k++, i++) {
      if (!t.trusted[i]) return Infinity;
      const d = gray[i] - t.mean;
      sum += d;
      sq += d * d;
    }
  }
  return (
    Math.abs(sum / (cell * cell)) +
    Math.abs(Math.sqrt(sq / (cell * cell)) - t.spread)
  );
}

function neighbour(f: Plate, t: Bed, x: number, y: number) {
  const { w, h } = f.bounds;
  let best = Infinity,
    at = 0;
  // Preserve the source compression grid when possible. Reject an entire
  // donor if even a single pixel could belong to the lettering or the art.
  for (let dy = -40; dy <= 40; dy += 4) {
    if (y + dy < 0 || y + dy + cell > h) continue;
    for (let dx = -40; dx <= 40; dx += 4) {
      if (x + dx < 0 || x + dx + cell > w) continue;
      const cost = (dx * dx + dy * dy) * 0.00042;
      if (cost >= best) continue;
      const score = cost + tileScore(f, t, x + dx, y + dy);
      if (score < best) {
        best = score;
        at = dy * w + dx;
      }
    }
  }
  if (best < 3.5) return at;
}

function reconstruct(f: Plate, t: Bed, data: Uint8Array) {
  const {
    gray,
    bounds: { w, h },
  } = f;
  const filled = gray.slice();
  function copyCell(x: number, y: number) {
    let offset: number | undefined;
    for (let row = y; row < Math.min(h, y + cell); row++) {
      for (let i = row * w + x; i < row * w + Math.min(w, x + cell); i++) {
        if (!data[i]) continue;
        offset ??= neighbour(f, t, x, y);
        if (offset === undefined) return false;
        filled[i] = gray[i + offset];
      }
    }
    return true;
  }
  for (let y = 0; y < h; y += cell)
    for (let x = 0; x < w; x += cell) if (!copyCell(x, y)) return;
  return filled;
}

type Print = Plate & {
  distance: Float32Array;
  data: Uint8Array;
  filled: Uint8Array;
  level: number;
};

function ends(f: Print) {
  const {
    bounds: { w: width, h: height },
    filled,
    rect,
    em,
    distance,
    level,
  } = f;
  const normalized = Buffer.alloc(4 * filled.length, 255);
  for (let i = 0; i < filled.length; i++)
    normalized.fill(
      Math.min(255, Math.round((255 * filled[i]) / level)),
      i * 4,
      i * 4 + 3,
    );
  return contourEnds(normalized, { width, height }, rect, em, "local").filter(
    (p) => distance[Math.round(p.y) * width + Math.round(p.x)] <= 2.5,
  );
}

function crossing(f: Print, a: Endpoint, b: Endpoint) {
  const gap = Math.hypot(a.x - b.x, a.y - b.y);
  if (
    gap > 1.2 * f.em ||
    gap < 6 ||
    Math.max(a.width, b.width) >
      Math.min(4, 1.65 * Math.min(a.width, b.width)) ||
    Math.max(a.noise, b.noise) > 0.18
  )
    return;
  const arc = contourArc(a, b, gap);
  if (!arc) return;
  const {
    bounds: { w },
    distance,
  } = f;
  const within = arc.points.filter(
    (p) => distance[Math.round(p.y) * w + Math.round(p.x)] === 0,
  );
  if (within.length >= 0.76 * arc.points.length) return arc;
}

// Require one unambiguous pair of pen tips pointing into the gap. Never join
// a loose end to a parallel border or to an unconfirmed second line.
function continueInk(f: Print) {
  const tips = ends(f);
  if (!tips.length) return true;
  if (tips.length !== 2) return false;
  const arc = crossing(f, tips[0], tips[1]);
  if (!arc) return false;
  const {
    bounds: { w: width, h: height },
    data,
    gray,
    distance,
    level,
    filled,
  } = f;
  rasterContour({ width, height }, arc, (i, v) => {
    if (!data[i] && (distance[i] > 1.5 || gray[i] < level - 24)) return;
    // The sampler revisits a pixel along the curve. Reuse the original
    // carrier at this point instead of darkening the same pixel repeatedly.
    data[i] = 1;
    filled[i] = Math.min(filled[i], Math.round((level * v) / 255));
  });
  return true;
}

export function restoreOutlinedTexture(f: Plate) {
  const { bounds, outline, gray } = f;
  const distance = distanceToMask(outline, bounds.w, bounds.h);
  const bed = texture(gray, distance);
  if (!bed) return;
  const { level } = bed;
  const data = outline.map((v, i) =>
    Number(
      !!v ||
        (distance[i] <= 1.5 && gray[i] > level + 5) ||
        (distance[i] <= 2 && gray[i] > level + 11),
    ),
  );
  const filled = reconstruct(f, bed, data);
  if (!filled || !continueInk({ ...f, distance, data, filled, level })) return;
  const pixels = new Uint8Array(gray.length * 3);
  for (let i = 0; i < gray.length; i++)
    if (data[i]) pixels.fill(filled[i], i * 3, 3 * i + 3);
  return { bounds, data, pixels };
}
