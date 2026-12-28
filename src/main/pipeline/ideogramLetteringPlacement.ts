import type { PNG } from "pngjs";
import {
  difference,
  toneAt,
  type InkFrame as Box,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { letteringRegions } from "./ideogramLetteringRegions";

type Point = { u: number; v: number; ray: InkSample };
type Axis = "x" | "y" | "u" | "v";
type Band = { center: number; span: number };
type Coordinates = {
  vertical: boolean;
  angle: number;
  along: Band;
  across: Band;
};
export type LetteringLayout = {
  title?: boolean;
  subtitle?: boolean;
  numbered?: boolean;
  sampledInk?: number;
  text: string;
  vertical: boolean;
  brush?: { auto: boolean; ink?: number; panelGuards?: Box[] };
  balloon?: { left: number; bottom: number; panelBottom?: number };
};
const degree = Math.PI / 180;

function pointValue(p: Point, axis: Axis) {
  return axis === "x" || axis === "y" ? p.ray[axis] : p[axis];
}

const mass = (points: Point[]) => points.reduce((n, p) => n + p.ray.weight, 0);

function interval(points: Point[], axis: Axis, low: number, high = low) {
  const ordered = points
    .slice()
    .sort((a, b) => pointValue(a, axis) - pointValue(b, axis));
  const total = mass(points);
  let start = 0,
    end = 0,
    n = 0;
  for (const p of ordered) {
    if (n < low * total) start = pointValue(p, axis);
    end = pointValue(p, axis);
    n += p.ray.weight;
    if (n >= high * total) break;
  }
  return { center: (start + end) / 2, span: end - start };
}

function projection(
  samples: InkSample[],
  f: Box,
  angle: number,
  vertical: boolean,
) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return samples.map((ray) => {
    const x = ray.x - f.x - f.w / 2,
      y = ray.y - f.y - f.h / 2;
    const dx = x * c + y * s,
      dy = y * c - x * s;
    return { ray, u: vertical ? dy : dx, v: vertical ? dx : dy };
  });
}

// Estimate the direction in which the centers advance. A single slanted
// glyph or an offset second line does not define a slanted baseline.
function baseline(samples: InkSample[], vertical: boolean) {
  let xx = 0,
    xy = 0,
    yy = 0,
    xm = 0,
    ym = 0,
    n = 0;
  for (const { x, y, weight } of samples) {
    xx += x * x * weight;
    xy += x * y * weight;
    yy += y * y * weight;
    xm += x * weight;
    ym += y * weight;
    n += weight;
  }
  xx = xx / n - (xm / n) ** 2;
  yy = yy / n - (ym / n) ** 2;
  xy = xy / n - (xm * ym) / (n * n);
  if (Math.abs(xy) < 0.42 * Math.sqrt(xx * yy)) return 0;
  const slope = vertical ? -xy / yy : xy / xx;
  return Math.max(-39 * degree, Math.min(39 * degree, Math.atan(slope)));
}

function edgeGradient({ width: w, data: p }: PNG, edge: number) {
  let dx = 0,
    dy = 0,
    power = 0;
  for (let j = 0; j < 3; j++) {
    const gx = p[4 * (edge + 1) + j] - p[4 * (edge - 1) + j];
    const gy = p[4 * (edge + w) + j] - p[4 * (edge - w) + j];
    if (gx * gx + gy * gy <= power) continue;
    power = gx * gx + gy * gy;
    dx = gx;
    dy = gy;
  }
  return { dx, dy, power };
}

function orientation(img: PNG, points: Point[]) {
  let x = 0,
    y = 0,
    n = 0;
  for (const { ray } of points) {
    const start =
      ray.y * img.width + ray.x - Math.floor(ray.width / 2) * ray.step;
    for (const edge of [start, start + ray.width * ray.step]) {
      const { dx, dy, power } = edgeGradient(img, edge);
      if (!power) continue;
      // The fourth angular moment combines horizontal and vertical stems.
      const a = (dx * dx - dy * dy) / power,
        b = (2 * dx * dy) / power;
      x += (a * a - b * b) * ray.weight;
      y += 2 * a * b * ray.weight;
      n += ray.weight;
    }
  }
  return {
    slope: Math.atan2(y, x) / 4,
    coherence: Math.hypot(x, y) / Math.max(1, n),
  };
}

function clusters(points: Point[], band: Band, count: number) {
  const centers = Array.from(
    { length: count },
    (_, i) => band.center + band.span * ((i + 0.5) / count - 0.5),
  );
  let groups: Point[][] = [];
  for (let k = 0; k < 4; k++) {
    groups = centers.map(() => []);
    for (const p of points) {
      let slot = 0;
      while (slot + 1 < count && p.u > (centers[slot] + centers[slot + 1]) / 2)
        slot++;
      groups[slot].push(p);
    }
    for (const [i, group] of groups.entries()) {
      if (!group.length) continue;
      centers[i] =
        group.reduce((sum, p) => sum + p.u * p.ray.weight, 0) / mass(group);
    }
  }
  return groups;
}

function desired(p: LetteringPalette, box: Box, layout: LetteringLayout) {
  const { vertical, text } = layout;
  const elongated = vertical ? box.h > box.w * 1.55 : box.w > box.h * 1.55;
  const angle =
    elongated && !text.includes("\n") ? baseline(p.samples, vertical) : 0;
  const points = projection(p.samples, p.frame, angle, vertical);
  const along = interval(points, "u", 0.01, 0.99),
    across = interval(points, "v", 0.01, 0.99);
  const short = Math.min(p.frame.w, p.frame.h);
  along.span +=
    1.22 *
    Math.min(short * 0.14, Math.max(p.inks[0].width, 0.048 * along.span));
  across.span +=
    1.3 * Math.min(short * 0.2, Math.max(p.inks[0].width, 0.08 * across.span));
  return { points, axes: { vertical, angle, along, across } };
}

function fittedSize(box: Box, width: number, height: number) {
  const ratio = (width * box.h) / (height * box.w);
  if (ratio < 0.58) height *= ratio / 0.58;
  if (ratio > 1.68) width *= 1.68 / ratio;
  return { width, height };
}

function cellSize(box: Box, axes: Coordinates, major: number, cross: number) {
  return axes.vertical
    ? fittedSize(box, cross, major)
    : fittedSize(box, major, cross);
}

export function contain(
  frame: Box,
  cx: number,
  cy: number,
  angle: number,
  size: ReturnType<typeof fittedSize>,
  box: Box,
  clearance = 0.453,
) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const ex = (size.width * c + size.height * Math.abs(s)) * 0.5;
  const ey = (size.height * c + size.width * Math.abs(s)) * 0.5;
  const mx = frame.w * clearance,
    my = frame.h * clearance;
  const ratio = Math.min(
    1,
    Math.max(0.2, (mx - Math.abs(cx) * 0.72) / ex),
    Math.max(0.2, (my - Math.abs(cy) * 0.72) / ey),
    mx / ex,
    my / ey,
  );
  const x = Math.max(-mx + ex * ratio, Math.min(mx - ex * ratio, cx));
  const y = Math.max(-my + ey * ratio, Math.min(my - ey * ratio, cy));
  return {
    x,
    y,
    width: size.width * ratio,
    height: size.height * ratio,
    ex: ex * ratio,
    ey: ey * ratio,
    c,
    s,
    angle,
    box,
  };
}

type Cell = ReturnType<typeof contain>;
function groupedPosition(
  group: Point[],
  frame: Box,
  axes: Coordinates,
  slot: number,
  count: number,
) {
  const { angle, along, across, vertical } = axes;
  const u = along.center + ((slot + 0.5) / count - 0.5) * along.span;
  const v = across.center;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const x = vertical ? v * c - u * s : u * c - v * s;
  const y = vertical ? v * s + u * c : u * s + v * c;
  const mx = interval(group, "x", 0.5).center - frame.x - frame.w / 2;
  const my = interval(group, "y", 0.5).center - frame.y - frame.h / 2;
  return { x: x * 0.32 + mx * 0.68, y: y * 0.32 + my * 0.68 };
}

function localAngle(img: PNG, points: Point[], baseline: number) {
  const { slope, coherence } = orientation(img, points);
  if (coherence <= 0.4 || Math.abs(slope) >= 0.64) return 0.7 * baseline;
  const offset = Math.max(-0.6, Math.min(0.6, slope - baseline));
  return baseline + offset * Math.min(0.83, coherence * 1.35);
}

function avoidOverlap(cells: Cell[], axes: Coordinates) {
  const { vertical, angle } = axes;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const along = (p: Cell) => (vertical ? p.y * c - p.x * s : p.x * c + p.y * s);
  function occupied(p: Cell) {
    const q = Math.abs(p.angle - angle);
    return (
      Math.cos(q) * (vertical ? p.height : p.width) +
      Math.sin(q) * (vertical ? p.width : p.height)
    );
  }
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1],
      b = cells[i],
      span = along(b) - along(a);
    const fit =
      (2 * span - Math.min(9, span * 0.09)) / (occupied(a) + occupied(b));
    // An ambiguous split must not squeeze strokes into the next syllable.
    if (fit < 0.7) return false;
    for (const cell of [a, b]) {
      cell.width *= Math.min(1, fit);
      cell.height *= Math.min(1, fit);
    }
  }
  return true;
}

// A small, detached trailing sound should stay in its own patch of artwork.
// Penalize nearby texture not explained by either side of the sampled stroke.
export function occlusion(
  img: PNG,
  p: LetteringPalette,
  cell: Pick<Cell, "x" | "y" | "ex" | "ey">,
) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  const left = Math.round(f.x + f.w / 2 + cell.x - cell.ex);
  const top = Math.round(f.y + f.h / 2 + cell.y - cell.ey);
  let cost = 0,
    n = 0;
  for (let y = top; y < top + 2 * cell.ey; y += 2)
    for (let x = left; x < left + 2 * cell.ex; x += 2) {
      const i = y * img.width + x,
        c = toneAt(img.data, i);
      const distance = Math.min(
        difference(c, ink.color),
        difference(c, ink.surround),
      );
      const edge = difference(toneAt(img.data, i - 1), toneAt(img.data, i + 1));
      cost += Math.min(90, distance) + 0.3 * edge;
      n++;
    }
  return cost / Math.max(1, n);
}

function detached(img: PNG, p: LetteringPalette, group: Point[], prior: Cell) {
  const { frame: f } = p;
  const dx = interval(group, "x", 0.06, 0.94).span,
    dy = interval(group, "y", 0.06, 0.94).span;
  const pad = 1.6 * p.inks[0].width;
  const fit = (size: number, span: number) =>
    Math.min(size, Math.max(40, size * 0.65, span + pad));
  const width = fit(prior.width, dx),
    height = fit(prior.height, dy);
  const cx = interval(group, "x", 0.5).center - f.x - f.w / 2,
    cy = interval(group, "y", 0.5).center - f.y - f.h / 2;
  let selected = prior,
    best = Infinity;
  for (let i = -3; i <= 3; i++)
    for (let j = -2; j <= 2; j++) {
      const cell = contain(
        f,
        cx + 0.11 * i * width,
        cy + 0.09 * j * height,
        prior.angle,
        { width, height },
        prior.box,
        0.485,
      );
      const cost = occlusion(img, p, cell) + 0.22 * (i * i + j * j);
      if (cost < best) {
        selected = cell;
        best = cost;
      }
    }
  return selected;
}

function separate(
  img: PNG,
  p: LetteringPalette,
  axes: Coordinates,
  points: Point[],
  boxes: Box[],
  dense: boolean,
) {
  const count = boxes.length,
    mean = mass(points) / count;
  const groups = clusters(points, axes.along, count);
  if (groups.some((g) => g.length < 12 || mass(g) < 0.18 * mean)) return;
  const cells = groups.map((group, i) => {
    const { x, y } = groupedPosition(group, p.frame, axes, i, count);
    const angle = localAngle(img, group, axes.angle);
    const relative = mass(group) / mean;
    const scale = Math.max(0.6, Math.min(1.08, Math.pow(relative, 0.33)));
    const short =
      interval(group, "v", 0.13, 0.87).span * 1.24 + p.inks[0].width;
    const major = (axes.along.span / count) * scale * 0.88;
    const cross = Math.min(
      major * 1.28,
      axes.across.span * scale,
      Math.max(0.72 * major, short),
    );
    const cap = relative < 0.7 ? Math.max(0.57, Math.sqrt(relative)) : 1;
    const size = cellSize(boxes[i], axes, major, cross);
    size.width *= cap * (dense ? 0.92 : 1);
    size.height *= cap * (dense ? 0.89 : 1);
    const cell = contain(p.frame, x, y, angle, size, boxes[i]);
    return relative < 0.65 ? detached(img, p, group, cell) : cell;
  });
  if (avoidOverlap(cells, axes)) return cells;
}

export function placeLettering(
  img: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  box: Box,
  glyphs: Box[],
  fill: number,
) {
  const boxes = /^[가-힣]$/.test(layout.text) ? [box] : glyphs;
  const parts = letteringRegions(p, layout.vertical, boxes);
  if (parts) {
    const f = p.frame;
    const cells = parts.map((part) => {
      const group = projection(part.samples, f, 0, layout.vertical);
      const tilt = localAngle(img, group, 0);
      const size = fittedSize(part.box, part.w, part.h);
      const x = part.x - f.x - f.w / 2,
        y = part.y - f.y - f.h / 2;
      return contain(f, x, y, tilt, size, part.box, 0.47);
    });
    return { cells, angle: 0 };
  }
  if (p.interior) return;
  const { axes, points } = desired(p, box, layout);
  if (axes.angle && glyphs.length > 1) {
    const cells = separate(img, p, axes, points, glyphs, fill > 0.55);
    if (cells) return { cells, angle: axes.angle };
  }
  const { frame } = p;
  const angle = axes.angle || uprightTilt(img, points);
  const size = cellSize(box, axes, axes.along.span, axes.across.span);
  const shrink = Math.min(
    1,
    Math.sqrt((0.5 * frame.w * frame.h) / (size.width * size.height * fill)),
  );
  size.width *= shrink;
  size.height *= shrink;
  const cx = axes.vertical ? axes.across.center : axes.along.center;
  const cy = axes.vertical ? axes.along.center : axes.across.center;
  return { cells: [contain(frame, cx, cy, angle, size, box)], angle };
}

function uprightTilt(img: PNG, points: Point[]) {
  const { slope, coherence } = orientation(img, points);
  return coherence > 0.4 && Math.abs(slope) < 0.18 && Math.abs(slope) > 0.055
    ? slope
    : 0;
}
