import { registeredReading } from "./crossingDialogueInk";
import { restoreContourBanks } from "./dialogueContourBanks";
import {
  contourArc,
  contourEnds,
  sampleContour,
  type ContourField as Field,
  type Endpoint,
} from "./dialogueContourTrace";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import { pointInRect, type PixelRect as Rect } from "./maskGeometry";

type Bubble = Field["segmentation"]["detections"][number];
type Curve = NonNullable<ReturnType<typeof contourArc>>;
type Lane = {
  word: Rect;
  peers: Rect[];
  print: Mask;
  balloon: Mask;
  sign: number;
};

function penTip(p: Endpoint) {
  return (
    p.noise < 0.26 &&
    p.length >= 9 &&
    p.shade < 65 &&
    p.width >= 1.4 &&
    p.width <= 6.5
  );
}

function reverse(p: Endpoint) {
  return { ...p, dx: -p.dx, dy: -p.dy };
}

function opposing(p: Endpoint, q: Endpoint, r: Rect, axis: number) {
  return (
    p.dy <= -axis && q.dy >= axis && pointInRect(p, r) && pointInRect(q, r)
  );
}

// The residual is itself a short, double-ended fragment of the *same* pen.
// Do not infer a scalloped edge from isolated dots or from the text alone.
function brokenPen(ends: Endpoint[], r: Rect) {
  const choices = [];
  for (const p of ends)
    for (const q of ends) {
      if (!opposing(p, q, r, 0.88)) continue;
      if (q.y - p.y < 7 || q.y - p.y > Math.min(38, r.h * 0.18)) continue;
      if (
        Math.abs(p.x - q.x) > 0.42 * (q.y - p.y) ||
        p.dx * q.dx + p.dy * q.dy > -0.96
      )
        continue;
      if (Math.abs(p.x - r.x - r.w * 0.5) < 0.15 * r.w) continue;
      choices.push({ p, q, sign: p.x - r.x < 0.5 * r.w ? -1 : 1 });
    }
  return choices.length === 1 ? choices[0] : undefined;
}

type Fragment = NonNullable<ReturnType<typeof brokenPen>>;

function containsFragment(arc: Curve, part: Fragment) {
  return [part.p, part.q].every((p) =>
    arc.points.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 0.8 * q.width),
  );
}

function sourceArc(p: Endpoint, q: Endpoint, word: Rect, fragment: Fragment) {
  if (!opposing(p, q, word, 0.7)) return;
  const span = q.y - p.y;
  if (
    span < Math.max(30, word.h * 0.12) ||
    span > word.h * 0.55 ||
    Math.abs(p.x - q.x) > span * 0.32
  )
    return;
  if (
    p.y > fragment.p.y - 4 ||
    q.y < fragment.q.y + 4 ||
    Math.abs(p.width - q.width) > 0.23 * p.width
  )
    return;
  const arc = contourArc(reverse(p), reverse(q), Math.hypot(p.x - q.x, span));
  if (arc && containsFragment(arc, fragment)) return arc;
}

function penBody(f: Field, lane: Lane, fragment: Fragment) {
  const { word } = lane;
  const ends = contourEnds(f.original, f.page, word, 26).filter(
    (p) => penTip(p) && p.length >= 12,
  );
  const curves = [];
  for (const p of ends)
    for (const q of ends) {
      const arc = sourceArc(p, q, word, fragment);
      if (arc && onBoundary(f, lane, arc)) curves.push(arc);
    }
  return curves.length === 1 ? curves[0] : undefined;
}

// Require a nearly solid source line independent of the segmented lettering,
// paper inside the bubble and a screened strip clearly outside.
function onBoundary(f: Field, lane: Lane, arc: Curve) {
  const { balloon, print, sign } = lane;
  let dark = 0,
    erased = 0,
    letters = 0,
    inner = 0,
    outer = 0,
    dots = 0,
    light = 0;
  for (const p of arc.points) {
    const x = Math.round(p.x),
      y = Math.round(p.y),
      i = f.page.width * y + x;
    if (x < 22 || x >= f.page.width - 22) return false;
    const a = f.original[4 * i + 1],
      b = f.result[4 * i + 1];
    dark += Number(a < 106);
    erased += Number(f.changed[i] && b > 150);
    letters += read(print, x, y);
    inner += read(balloon, x - 14 * sign, y);
    outer += read(balloon, x + 10 * sign, y);
    for (let d = 10; d <= 18; d++) {
      const value = f.original[4 * (i + sign * d) + 1];
      dots += Number(value < 175);
      light += Number(value > 229);
    }
  }
  const n = arc.points.length;
  return (
    dark > 0.94 * n &&
    erased > 0.55 * n &&
    letters < 0.58 * n &&
    inner > 0.76 * n &&
    outer < 0.08 * n &&
    screenedBank(dots, light, n)
  );
}

function screenedBank(dots: number, light: number, length: number) {
  return dots > 0.48 * length && dots < 4.6 * length && light > 2.65 * length;
}

// Follow the intact upper shoulder to the point where the ink turns back.
// A simple diagonal endpoint does not imply a corner.
function turn(f: Field, p: Endpoint, sign: number) {
  let previous = Math.round(p.y),
    deepest = previous,
    x = Math.round(p.x);
  for (let step = 1; step <= 4 * p.width; step++) {
    const next = x + sign;
    if (
      next < 1 ||
      next >= f.page.width - 1 ||
      previous < 4 ||
      previous >= f.page.height - 4
    )
      return;
    let n = 0,
      sum = 0;
    for (let y = previous - 3; y <= previous + 3; y++) {
      const i = y * f.page.width + next;
      if (f.result[4 * i + 1] >= 145 || f.original[4 * i + 1] >= 145) continue;
      n++;
      sum += y;
    }
    if (!n) break;
    previous = Math.round(sum / n);
    deepest = Math.max(deepest, previous);
    x = next;
  }
  if (deepest - previous < 2 || Math.abs(x - p.x) < p.width) return;
  return { ...p, x, y: previous, dy: -p.dy };
}

function brackets(f: Field, lane: Lane, ends: Endpoint[], body: Curve) {
  const { word: r, sign } = lane;
  const outer = ends.filter(
    (p) => p.width > 0.73 * body.p.width && p.width < 1.3 * body.p.width,
  );
  const corners = outer.filter(
    (p) =>
      p.dx * sign > 0.44 &&
      p.dy > 0.42 &&
      Math.abs(p.x - (sign > 0 ? r.x : r.x + r.w - 1)) < 0.2 * r.w &&
      Math.abs(p.y - r.y) < r.h * 0.23 &&
      (body.p.x - p.x) * sign > 0.32 * r.w &&
      p.y < body.p.y - 8,
  );
  if (corners.length !== 1) return;
  const tip = turn(f, corners[0], sign);
  if (!tip || Math.abs(tip.x - body.p.x) > r.w || tip.y >= body.p.y - 5) return;
  const lower = outer.filter(
    (q) =>
      q.dy < -0.72 &&
      Math.abs(q.y - r.y - r.h) < r.h * 0.16 &&
      q.y > body.q.y + 22 &&
      Math.abs(q.x - body.q.x) < 0.32 * r.w,
  );
  const foot = lower.sort((a, b) => a.y - b.y)[0];
  if (!foot) return;
  const top = reverse(body.p),
    base = reverse(body.q);
  const d = Math.hypot(tip.x - top.x, tip.y - top.y);
  const upper = sampleContour(tip, top, d, d * 0.395);
  const bottom = contourArc(
    base,
    foot,
    Math.hypot(foot.x - base.x, foot.y - base.y),
  );
  if (bottom) return [upper, body, bottom];
}

function neutral(pixels: Buffer, i: number) {
  const k = i * 4,
    v = pixels[k + 1];
  return (
    pixels[k + 3] === 255 &&
    Math.abs(pixels[k] - v) <= 4 &&
    Math.abs(pixels[k + 2] - v) <= 4
  );
}

function verifiedSpan(f: Field, lane: Lane, arc: Curve) {
  let erased = 0,
    original = 0,
    covered = 0,
    changed = 0;
  for (const point of arc.points) {
    const x = Math.round(point.x),
      y = Math.round(point.y);
    if (
      !pointInRect({ x, y }, lane.word) ||
      lane.peers.some((r) => pointInRect({ x, y }, r))
    )
      return false;
    const i = y * f.page.width + x;
    if (
      f.protectedMask?.[i] ||
      !neutral(f.original, i) ||
      !neutral(f.result, i)
    )
      return false;
    const a = f.original[4 * i + 1],
      b = f.result[4 * i + 1];
    original += Number(a < 154);
    erased += Number(a < 154 && b - a > 64);
    covered += Number(!!read(lane.print, x, y));
    changed += Number(!!f.changed[i]);
  }
  const n = arc.points.length;
  return (
    original > 0.26 * n &&
    erased > 0.2 * n &&
    covered > 0.13 * n &&
    changed > 0.57 * n
  );
}

function selectedLane(f: Field, word: Rect, bubbles: Bubble[], peers: Rect[]) {
  if (
    f.readingBounds ||
    f.owner.outlinedReading ||
    bubbles.length !== 1 ||
    bubbles[0].score < 0.78
  )
    return;
  const reading = registeredReading(
    {
      bitmap: f.original,
      page: f.page,
      owner: f.owner,
      word,
      peers,
      reading: f.block.sourceText,
    },
    f.segmentation,
  );
  const balloon =
    reading && nativeKoharuTextInstance(bubbles[0], f.page, "bubble");
  if (reading && balloon) return { ...reading, word, balloon };
}

export function joinInterruptedPen(
  f: Field,
  word: Rect,
  candidates: Endpoint[],
  bubbles: Bubble[],
  peers: Rect[],
) {
  if (word.w < 35 || word.h < 1.7 * word.w) return;
  const ends = candidates.filter(penTip);
  const part = brokenPen(ends, word);
  if (!part) return;
  const selected = selectedLane(f, word, bubbles, peers);
  if (!selected) return;
  const lane = { ...selected, sign: part.sign };
  const body = penBody(f, lane, part);
  const arcs = body && brackets(f, lane, ends, body);
  if (
    !arcs ||
    !verifiedSpan(f, lane, arcs[0]) ||
    !verifiedSpan(f, lane, arcs[2])
  )
    return;
  const owner = restoreContourBanks(f, lane, arcs);
  return { arcs, owner, peers: lane.peers };
}
