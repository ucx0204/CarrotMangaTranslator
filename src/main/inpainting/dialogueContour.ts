import { restoreJoinedContour } from "./dialogueContourJoin";
import { coveredPixel, touchesEdit } from "./dialogueContourBanks";
import { joinInterruptedPen } from "./dialogueContourFragment";
import { restoreSplitBorder } from "./dialogueFringeScreen";
import { restoreSilhouette } from "./dialogueContourSilhouette";
import {
  finishOutlinePaper,
  recoverScreenedContour,
} from "./dialogueContourPaper";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  contourArc,
  contourEnds,
  type ContourField as Field,
  rasterContour,
  type Endpoint,
} from "./dialogueContourTrace";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect,
} from "./maskGeometry";

type Arc = NonNullable<ReturnType<typeof contourArc>>;
type Bubble = Field["segmentation"]["detections"][number];

function nearbyBalloons(f: Field, word: PixelRect) {
  const { width, height } = f.page,
    frame = expandRect(word, width, height, 21);
  return f.segmentation.detections.filter((d) => {
    const [x, y, right, bottom] = d.box,
      w = right - x,
      h = bottom - y;
    return (
      d.label === "bubble" &&
      d.score >= 0.65 &&
      d.mask &&
      w * h < 600000 &&
      rectsTouchOrOverlap(frame, { x, y, w, h })
    );
  });
}

// A crossing in a white patch is not by itself a balloon edge. The same
// detected balloon must consistently be on one side and absent on the other.
function boundary(arc: Arc, masks: InpaintingWindowMask[], wide: number) {
  for (const mask of masks) {
    let left = 0,
      right = 0;
    for (const { x, y, width } of arc.points) {
      const d = wide || 11 + Math.round(width);
      const at = (side: number) =>
        readWindowMaskPixel(
          mask,
          Math.round(x - side * arc.dy),
          Math.round(y + side * arc.dx),
        );
      const edge = at(d) - at(-d);
      if (edge > 0) left++;
      if (edge < 0) right++;
    }
    if (Math.max(left, right) >= (wide ? 0.92 : 0.76) * arc.points.length)
      return true;
  }
  return false;
}
function reserved(f: Field, word: PixelRect) {
  const frame = expandRect(word, f.page.width, f.page.height, 26);
  return f.page.blocks
    .filter((b) => b.id !== f.block.id)
    .map((b) => sourceBox(b, f.page))
    .filter((r) => rectsTouchOrOverlap(r, frame));
}
function openWindow(f: Field, x: number, y: number, peers: PixelRect[]) {
  const { width, height } = f.page;
  return (
    x >= 5 &&
    y >= 5 &&
    x < width - 5 &&
    y < height - 5 &&
    !peers.some((r) => pointInRect({ x, y }, r))
  );
}
function cleared(f: Field, arc: Arc, word: PixelRect, peers: PixelRect[]) {
  const { dx, dy, points } = arc,
    { width } = f.page;
  let blank = 0,
    flat = 0,
    change = 0,
    source = 0,
    covered = 0,
    letter = 0;
  for (let i = 2; i < points.length - 2; i++) {
    const { x, y } = points[i];
    if (!openWindow(f, x, y, peers)) return false;
    const at = (v: number) =>
      Math.round(x - v * dy) + Math.round(y + v * dx) * width;
    const before = (v: number) => f.original[4 * at(v) + 1];
    const after = (v: number) => f.result[4 * at(v) + 1];
    if (f.protectedMask?.[at(0)]) return false;
    const shade = after(0);
    blank += Number(shade > 215);
    flat += Number(Math.min(after(-2), after(2)) > 180);
    change += Number(shade - Math.min(before(-1), before(0), before(1)) > 48);
    source += Number(
      Math.min(before(-3), before(-2), before(0), before(2), before(3)) < 163,
    );
    covered += Number(coveredPixel(f, at(0)));
    letter += Number(pointInRect({ x, y }, word));
  }
  return gapEvidence(points.length - 4, {
    blank,
    flat,
    letter,
    covered,
    source,
    change,
  });
}
function gapEvidence(
  len: number,
  s: {
    blank: number;
    flat: number;
    letter: number;
    covered: number;
    source: number;
    change: number;
  },
) {
  const { blank, flat, letter, covered, source, change } = s;
  const long =
    Math.min(
      blank / 0.95,
      flat / 0.96,
      letter / 0.96,
      covered / 0.68,
      source / 0.46,
      change / 0.29,
    ) >= len;
  if (
    blank >= len * 0.83 &&
    flat >= len * 0.79 &&
    change >= len * 0.38 &&
    source >= len * 0.65 &&
    covered >= len * 0.84 &&
    letter >= len * 0.69
  )
    return "clear";
  return long ? "open" : undefined;
}

function reservedPoint(
  f: Field,
  point: { x: number; y: number },
  peers: PixelRect[],
) {
  return (
    (f.readingBounds && !pointInRect(point, f.readingBounds)) ||
    peers.some((r) => pointInRect(point, r))
  );
}

function nearEdit(f: Field, i: number, peers: PixelRect[], window?: PixelRect) {
  const { width } = f.page;
  const point = { x: i % width, y: Math.floor(i / width) };
  if (f.protectedMask?.[i] || reservedPoint(f, point, peers)) return false;
  if (
    window &&
    pointInRect(point, window) &&
    readWindowMaskPixel(f.owner, point.x, point.y)
  )
    return true;
  return touchesEdit(f, i, !!f.readingBounds && !window);
}

function paint(f: Field, arc: Arc, peers: PixelRect[], window?: PixelRect) {
  const ink = new Map<number, number>();
  rasterContour(f.page, arc, (i, shade) => {
    if (!nearEdit(f, i, peers, window)) return;
    const j = i * 4;
    const a = f.result[j],
      b = f.result[j + 1],
      c = f.result[j + 2];
    if (f.result[j + 3] !== 255 || Math.max(a, b, c) - Math.min(a, b, c) > 5)
      return;
    if (shade < Math.min(a, b, c, ink.get(i) ?? 255)) ink.set(i, shade);
  });
  for (const [i, shade] of ink) {
    f.result.fill(shade, 4 * i, 4 * i + 3);
    f.changed[i] = 1;
  }
}

function gap(p: Endpoint, q: Endpoint, max: number) {
  const dist = Math.hypot(q.x - p.x, q.y - p.y),
    thin = Math.min(p.width, q.width);
  if (
    dist < 7 ||
    dist > max ||
    Math.abs(p.shade - q.shade) > 66 ||
    thin < Math.max(1.06, 0.66 * Math.max(p.width, q.width))
  )
    return;
  return contourArc(p, q, dist);
}

export function finishDialogueContour(f: Field) {
  const word = f.readingBounds ?? sourceBox(f.block, f.page);
  if (f.owner.splitReading)
    restoreSplitBorder(
      f,
      word,
      f.owner.splitReading,
      nearbyBalloons(f, word),
      reserved(f, word),
    );
  if (word.w * word.h > 80000 || Math.min(word.w, word.h) < 12) return;
  const bubbles = nearbyBalloons(f, word);
  if (!bubbles.length) return;
  if (f.readingBounds && restoreSilhouette(f, word, bubbles, reserved(f, word)))
    return;
  continuePen(f, word, bubbles);
}

function continuePen(f: Field, word: PixelRect, bubbles: Bubble[]) {
  if (f.owner.outlinedReading)
    finishOutlinePaper(f, f.owner.outlinedReading, bubbles);
  const em = Math.max(15, Math.min(40, f.block.sourceFontFacePx || 26));
  const ends = contourEnds(f.result, f.page, word, em);
  if (ends.length < 2 || ends.length > 32) return;
  const best = chooseArc(f, word, em, ends, bubbles);
  if (!best) return finishPattern(f, word, ends, bubbles);
  restoreJoinedContour(f, best.arc, best.masks, (i) =>
    nearEdit(f, i, best.peers),
  );
  paint(f, best.arc, best.peers, best.wide ? word : undefined);
}

function finishPattern(
  f: Field,
  word: PixelRect,
  ends: Endpoint[],
  bubbles: Bubble[],
) {
  const peers = reserved(f, word);
  const screen = recoverScreenedContour(f, word, ends, bubbles, peers);
  if (screen) return paint(f, screen.arc, screen.peers, word);
  const joined = joinInterruptedPen(f, word, ends, bubbles, peers);
  if (!joined) return;
  const band = { ...f, owner: joined.owner, readingBounds: word };
  for (const arc of joined.arcs) paint(band, arc, joined.peers, word);
}

function chooseArc(
  f: Field,
  word: PixelRect,
  em: number,
  ends: Endpoint[],
  bubbles: Bubble[],
) {
  const peers = reserved(f, word);
  const max = Math.min(
    220,
    Math.max(word.w, word.h) * 1.25,
    Math.max(21, em) * 8.5,
  );
  let best:
    | {
        arc: Arc;
        peers: PixelRect[];
        masks: InpaintingWindowMask[];
        wide: number;
      }
    | undefined;
  let masks: InpaintingWindowMask[] | undefined;
  for (const [i, p] of ends.entries())
    for (const q of ends.slice(i + 1)) {
      const arc = gap(p, q, max);
      if (!arc || arc.points.length <= (best?.arc.points.length ?? 0)) continue;
      const kind = cleared(f, arc, word, peers);
      if (!kind) continue;
      masks ??= bubbles
        .map((b) => nativeKoharuTextInstance(b, f.page, "bubble"))
        .filter((m) => !!m);
      const wide = verified(f, arc, kind, masks, em);
      if (wide !== undefined) best = { arc, peers, masks, wide };
    }
  return best;
}

// A long column can hide an entire side of a balloon. Only span blank
// paper inside that reading when the native mask, both external tangents
// and the surviving ink agree. Shorter repairs stay on edited pixels.
function verified(
  f: Field,
  arc: Arc,
  kind: string,
  masks: InpaintingWindowMask[],
  em: number,
) {
  const { p, q, points } = arc;
  if (
    kind === "clear" &&
    points.length <= Math.min(166, Math.max(21, em) * 4.6 + 1) &&
    boundary(arc, masks, 0)
  )
    return 0;
  if (kind !== "open" || !f.owner.outlinedReading || points.length < em * 4)
    return;
  if (
    Math.max(p.noise, q.noise) > 0.1 ||
    Math.min(p.width, q.width) < 0.85 * Math.max(p.width, q.width)
  )
    return;
  const pad = Math.min(32, Math.round(em * 1.25));
  if (!boundary(arc, masks, pad)) return;
  if (
    points.slice(1, -1).every((pt) => {
      const x = Math.round(pt.x),
        y = Math.round(pt.y);
      return (
        readWindowMaskPixel(f.owner, x, y) || f.changed[y * f.page.width + x]
      );
    })
  )
    return pad;
}

// A panel joint has three separate anchors. Require both gaps to run
// along the same detected balloon before the reading may be removed.
export function measuredPanelJoin(f: Field, links: Arc[]) {
  const word = f.readingBounds;
  if (!word || links.length !== 2) return;
  const peers = reserved(f, word);
  if (peers.some((rect) => rectsTouchOrOverlap(rect, word))) return;
  const verified = nearbyBalloons(f, word).some((b) => {
    const mask = nativeKoharuTextInstance(b, f.page, "bubble");
    return mask && links.every((arc) => boundary(arc, [mask], 0));
  });
  if (verified)
    return () => {
      for (const link of links) paint(f, link, peers, word);
    };
}
