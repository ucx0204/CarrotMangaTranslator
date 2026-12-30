import { drawArc, type Crop, type Arc } from "./ideogramPatchPaper";
import {
  contourEnds,
  sampleContour,
  type Endpoint,
} from "./dialogueContourTrace";
import { alignedBarrier, rayArc, paperBank } from "./ideogramHollowCrossing";
import type { PixelRect } from "./maskGeometry";
type BoundaryTip = { end: Endpoint; sign: number; owned: number };
function horizontalPen(t: Endpoint, list: BoundaryTip[]) {
  if (
    Math.abs(t.dx) < 0.79 ||
    t.shade > 85 ||
    t.length < 10 ||
    t.noise > 0.3 ||
    t.width > 3 ||
    t.width < 1.2
  )
    return false;
  return !list.some(
    (a) =>
      Math.hypot(t.x - a.end.x, t.y - a.end.y) < 2.6 && a.end.dx * t.dx > 0,
  );
}

function measureBank(
  c: Crop,
  mask: Uint8Array,
  draft: Buffer,
  t: Endpoint,
  list: BoundaryTip[],
) {
  if (!horizontalPen(t, list)) return;
  const [upper, lower, shaded, pale, net, owned] = paperBank(c, mask, draft, t);
  const sign =
    upper > 0.7 && shaded > 0.53 && net > 24
      ? 1
      : lower > 0.7 && pale > 0.53 && net < -24
        ? -1
        : 0;
  if (sign) list.push({ end: t, sign, owned });
}
// Removing the candidate strokes from the tip search exposes interrupted
// tangents even where a stroke touches printed foreground.
function boundaryTips(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  frame: PixelRect,
) {
  const hidden = Buffer.from(c.original);
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) hidden.fill(255, i * 4, 4 * i + 3);
  const list: BoundaryTip[] = [],
    upright: Endpoint[] = [];
  for (let y = frame.y; y < frame.y + frame.h; y += 84) {
    const zone = { ...frame, y, h: Math.min(102, frame.y + frame.h - y) };
    for (const t of contourEnds(hidden, c, zone, 24)) {
      if (
        Math.abs(t.dy) > 0.92 &&
        t.shade < 75 &&
        t.length >= 13 &&
        t.noise < 0.125
      )
        upright.push(t);
      measureBank(c, mask, draft, t, list);
    }
    for (const t of contourEnds(draft, c, zone, 24))
      measureBank(c, mask, draft, t, list);
  }
  return { list, upright };
}

function boundaryArc(
  c: Crop,
  mask: Uint8Array,
  a: BoundaryTip,
  b: BoundaryTip,
) {
  const { end: p } = a,
    { end: q } = b,
    d = Math.hypot(q.x - p.x, q.y - p.y);
  if (
    a.sign !== b.sign ||
    Math.max(a.owned, b.owned) < 0.8 ||
    p.dx < 0.78 ||
    q.dx > -0.78 ||
    d < 6 ||
    d > 56 ||
    q.x < p.x ||
    Math.abs(q.y - p.y) > 0.45 * d ||
    p.dx * q.dx + p.dy * q.dy > -0.7 ||
    Math.abs(q.width - p.width) > 0.29 * Math.max(p.width, q.width)
  )
    return;
  return heldArc(c, mask, sampleContour(p, q, d, 0.32 * d));
}
function heldArc(c: Crop, mask: Uint8Array, arc: Arc) {
  let selected = 0,
    dark = 0,
    bright = 0,
    inside = 0;
  for (const t of arc.points) {
    const i = Math.round(t.x) + Math.round(t.y) * c.width;
    selected += mask[i];
    dark += Number(mask[i] && c.original[4 * i + 1] < 135);
    bright += Number(mask[i] && c.original[4 * i + 1] > 204);
    inside += Number(mask[i] && c.stencil[i]);
  }
  if (
    selected < 0.78 * arc.points.length ||
    dark < 0.28 * selected ||
    bright < 0.12 * selected ||
    inside < 0.28 * selected
  )
    return;
  return arc;
}
function transferTone(draft: Buffer, i: number, donor: number) {
  const value = draft[4 * i + 1],
    shade = draft[4 * donor + 1];
  if ((value < 115 || value > 232) && shade > 90 && shade < 236)
    draft.fill(shade, i * 4, i * 4 + 3);
}

function restoreBank(
  c: Crop,
  mask: Uint8Array,
  draft: Buffer,
  arc: Arc,
  sign: number,
) {
  const { width: w } = c;
  const seen = new Set<number>();
  for (const point of arc.points) {
    const x = Math.round(point.x),
      y = Math.round(point.y);
    if (seen.has(x)) continue;
    seen.add(x);
    const center = y * w + x;
    for (let k = -8; k <= 5; k++) {
      const i = center + k * w * sign;
      if (!mask[i]) continue;
      if (k < 0) draft.fill(250, i * 4, i * 4 + 3);
      else transferTone(draft, i, i + 8 * w * sign);
    }
  }
  drawArc(c, draft, mask, arc);
}

export function restoreBoundaries(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  all: Endpoint[],
  frame: PixelRect,
) {
  const rays = all
    .map((t) => rayArc(c, draft, mask, t))
    .filter((z): z is Arc => !!z);
  for (const a of rays) drawArc(c, draft, mask, a);
  const { list: tips, upright } = boundaryTips(c, draft, mask, frame);
  if (tips.length > 42) return;
  for (const a of tips) {
    const arcs = tips
      .map((b) => boundaryArc(c, mask, a, b))
      .filter((z): z is Arc => !!z);
    if (!arcs.length && a.owned > 0.15 && a.end.length >= 10) {
      const candidates = upright
        .map((t) => alignedBarrier(c, mask, draft, a.end, a.sign, t))
        .filter((z): z is Arc => !!z)
        .sort((m, n) => m.points.length - n.points.length);
      if (candidates.length > 0) arcs.push(candidates[0]);
    }
    if (arcs.length !== 1) continue;
    const arc = arcs[0];
    restoreBank(c, mask, draft, arc, a.sign);
  }
}
