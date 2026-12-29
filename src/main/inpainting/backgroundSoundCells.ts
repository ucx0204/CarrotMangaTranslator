import type { SoundStroke, SoundStrokes } from "./backgroundSoundStrokes";
import { median } from "./qwenSoundRim";
import type { BackgroundGlyph } from "../application/backgroundSoundEvidence";

type Center = { x: number; y: number };
type Crossing = { point: Center; stroke: SoundStroke; cost: number };
type Cell = { bar: SoundStroke; stem?: Crossing; diagonal?: Crossing };
type Surface = { gray: Uint8Array; w: number; h: number };

function crossing(a: SoundStroke, s: SoundStroke) {
  const dx = s.x - a.x,
    dy = s.y - a.y;
  const denom = s.vertical ? 1 - s.slope * a.slope : s.slope - a.slope;
  if (Math.abs(denom) < 0.21) return;
  const u = (s.vertical ? dx - s.slope * dy : s.slope * dx - dy) / denom;
  const point = { x: a.x + u, y: a.y + u * a.slope };
  const step = (s.width + a.width) / 2;
  const beyond = Math.max(0, Math.abs(u) - a.length / 2);
  const gap = Math.max(
    0,
    Math.abs(s.vertical ? point.y - s.y : point.x - s.x) - s.length / 2,
  );
  if (beyond > step * 3.65 || gap > step * 4.7) return;
  return {
    point,
    stroke: s,
    cost: (beyond + gap * 0.77) / step + Math.abs(Math.log(s.width / a.width)),
  };
}
// Where two possible stems approach the same bar, favour uninterrupted
// pigment. Only use this as a tie breaker: a real arm can be occluded.
function gapPenalty({ point, stroke }: Crossing, page: Surface) {
  const dx = stroke.x - point.x,
    dy = stroke.y - point.y;
  const steps = Math.ceil(Math.hypot(dx, dy));
  let gaps = 0;
  for (let t = 0; t < steps; t++) {
    const x = Math.round(point.x + (t * dx) / steps);
    const y = Math.round(point.y + (t * dy) / steps);
    if (
      x < 0 ||
      y < 0 ||
      x >= page.w ||
      y >= page.h ||
      page.gray[y * page.w + x] > 160
    )
      gaps++;
  }
  return (6 * gaps) / Math.max(steps, 1);
}
function nearest(bar: SoundStroke, group: SoundStroke[], page: Surface) {
  let best: Crossing | undefined;
  let cost = Infinity;
  for (const s of group) {
    const hit = crossing(bar, s);
    if (!hit) continue;
    const score = hit.cost + gapPenalty(hit, page);
    if (score < cost) {
      best = hit;
      cost = score;
    }
  }
  return best;
}

// Solve the intersection of two visible arms. When one arm is behind
// an object, preserve the offset inferred from the other glyphs.
function cell(bar: SoundStroke, strokes: SoundStrokes, page: Surface): Cell {
  return {
    bar,
    stem: nearest(bar, strokes.stems, page),
    diagonal: nearest(
      { ...bar, y: bar.y + bar.width * 0.91 },
      strokes.diagonal,
      page,
    ),
  };
}

function box(
  c: Cell,
  s: SoundStrokes,
  offset: number,
  side: number,
): BackgroundGlyph {
  const { bar, stem, diagonal } = c;
  const stroke = median([
    bar.width,
    stem?.stroke.width ?? bar.width,
    diagonal?.stroke.width ?? s.nib,
  ]);
  const h = Math.max(s.nib * 5.8, Math.min(stroke * 8.1, s.nib * 13));
  const w = h;
  const center =
    stem?.point ??
    (diagonal ? { x: diagonal.point.x - offset * stroke, y: bar.y } : bar);
  // A much broader leading sign can expose just its left arm. Avoid
  // aligning its full width on a stem belonging to the edge of the glyph.
  const broad = !diagonal && stroke > 1.3 * s.nib;
  const anchor = broad
    ? { x: bar.x + side * 0.2 * w, y: bar.y + 0.08 * h }
    : center;
  const top = anchor.y - 0.4 * h;
  return {
    x: anchor.x - (0.5 + side * 0.115) * w,
    y: top,
    w,
    h,
    angle: Math.atan(bar.slope),
    slant: stem?.stroke.slope ?? s.direction,
    visible: 0,
    stroke,
    paper: 0,
  };
}
export function backgroundCells(s: SoundStrokes, page: Surface) {
  const cells = s.bars
    .map((b) => cell(b, s, page))
    .filter((c) => c.stem || c.diagonal);
  const strong = cells.filter((c) => c.stem && c.stem.cost < 3.6);
  if (
    cells.length < 2 ||
    strong.length < 2 ||
    !cells.some((c) => c.diagonal && c.diagonal.cost < 4.25)
  )
    return;
  const samples = strong.flatMap((c) =>
    c.diagonal && c.stem
      ? [(c.diagonal.point.x - c.stem.point.x) / c.bar.width]
      : [],
  );
  const offset = samples.length ? median(samples) : 0;
  const side = Math.sign(-median(s.diagonal.map((k) => k.slope))) || 1;
  return cells
    .map((c) => box(c, s, offset, side))
    .sort((a, b) => a.y + 0.4 * a.h - b.y - 0.4 * b.h || b.x - a.x);
}
function exposure(
  g: BackgroundGlyph,
  open: Uint8Array,
  { gray, w: width, h: height }: Surface,
) {
  let count = 0,
    light = 0,
    sum = 0;
  const right = Math.min(width, Math.round(g.x + g.w)),
    bottom = Math.min(height, Math.round(g.y + g.h));
  for (let y = Math.max(0, Math.round(g.y)); y < bottom; y++) {
    for (let x = Math.max(0, Math.round(g.x)); x < right; x++) {
      const i = y * width + x;
      if (!open[i]) continue;
      count++;
      if (gray[i] > 156) {
        sum += gray[i];
        light++;
      }
    }
  }
  g.visible = Math.min(1, count / (g.w * g.h));
  g.paper = light ? Math.round(sum / light) : 255;
}
export function clipBackgroundCells(
  cells: BackgroundGlyph[],
  open: Uint8Array,
  page: Surface,
) {
  for (const g of cells) exposure(g, open, page);
  return cells.filter((c) => c.visible > 0.09);
}
