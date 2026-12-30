import { overhangingDialoguePaper } from "./overhangingDialoguePaper";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  crossedDivider,
  crossedInk,
  type CrossingField as Field,
  type CrossingEdge as Edge,
} from "./crossedBalloonInk";
import { decoratedBalloonPaper } from "./decoratedBalloonPaper";
import {
  contourArc,
  contourEnds,
  type Endpoint,
  type ContourField as Edit,
} from "./dialogueContourTrace";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  rectsTouchOrOverlap,
  pointInRect,
  bboxToPixelRect,
  type PixelRect,
} from "./maskGeometry";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { median } from "./qwenSoundRim";
import { sharedBalloonPaper } from "./sharedBalloonPaper";

type Arc = NonNullable<ReturnType<typeof contourArc>>;

function locate(o: PaperSelection, word: PixelRect) {
  const detections = o.typographySegmentation?.detections.filter(
    ({ label, score, box: [x, y, right, bottom] }) =>
      label === "bubble" &&
      score >= 0.75 &&
      rectsTouchOrOverlap(word, { x, y, w: right - x, h: bottom - y }),
  );
  if (detections?.length === 1)
    return nativeKoharuTextInstance(detections[0], o.page, "bubble");
}
function straightTip(f: Field, a: Endpoint) {
  return (
    a.length >= 11 &&
    a.shade < 88 &&
    a.width >= 1.2 &&
    a.width <= 5 &&
    Math.abs(f.vertical ? a.dy : a.dx) > 0.62
  );
}
// A fading printed endpoint may be displaced by a pixel. Align the
// tangent with the last solid rows so the restored line has no step.
function alongTip(f: Field, u: number, center: number) {
  const { o, vertical } = f;
  let mass = 0,
    moment = 0;
  for (let v = Math.round(center) - 3; v <= Math.round(center) + 3; v++) {
    const x = vertical ? v : u,
      y = vertical ? u : v;
    if (!inside(o, x, y)) return;
    const w = Math.max(0, 215 - o.bitmap[4 * (y * o.width + x) + 1]);
    mass += w;
    moment += w * (v - center);
  }
  if (mass >= 180) return moment / mass;
}
function inside(o: PaperSelection, x: number, y: number) {
  return x >= 0 && y >= 0 && x < o.width && y < o.height;
}
function align(f: Field, p: Endpoint) {
  const { vertical } = f,
    from = vertical ? p.y : p.x,
    at = vertical ? p.x : p.y;
  const run = vertical ? p.dy : p.dx,
    slope = (vertical ? p.dx : p.dy) / run;
  const offsets = [];
  for (let i = 2; i <= 5; i++) {
    const u = from - i * Math.sign(run);
    const center = at + (u - from) * slope;
    const offset = alongTip(f, u, center);
    if (offset !== undefined) offsets.push(offset);
  }
  if (offsets.length < 3) return p;
  const d = median(offsets);
  if (Math.abs(d) > 1.25 || offsets.some((v) => Math.abs(v - d) > 0.7))
    return p;
  return vertical ? { ...p, x: p.x + d } : { ...p, y: p.y + d };
}

function pairedArc(f: Field, a: Endpoint, b: Endpoint) {
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  const size = f.vertical ? f.word.h : f.word.w;
  if (
    dist < 0.45 * size ||
    dist > 1.15 * size ||
    Math.abs(a.width - b.width) > 0.28 * Math.max(a.width, b.width)
  )
    return;
  const forward = f.vertical ? a.y < b.y : a.x < b.x;
  return forward ? contourArc(a, b, dist) : contourArc(b, a, dist);
}

// The printed letters can cover the entire border. Sample both banks of
// the proposed curve in the source and require a consistent detected side,
// white inside, and a second largely uniform tone outside.
function bank(f: Field, arc: Arc, offset: number) {
  const { o, vertical } = f,
    samples: number[] = [];
  let interior = 0;
  for (const p of arc.points) {
    const x = Math.round(p.x) + (vertical ? offset : 0),
      y = Math.round(p.y) + (vertical ? 0 : offset);
    if (!inside(o, x, y)) return;
    interior += Number(!!readWindowMaskPixel(f.balloon, x, y));
    const i = (y * o.width + x) * 4;
    samples.push(o.bitmap[i + 1]);
  }
  const value = median(samples);
  const n = samples.length;
  if (
    value < 189 ||
    samples.filter((c) => Math.abs(c - value) <= 6).length < 0.78 * n
  )
    return;
  if (interior < 0.18 * n) return { inside: false, value };
  if (interior > 0.82 * n && value >= 248) return { inside: true, value };
}
// Both scan axes may stop on the same pen, a few pixels apart.
function endOfStroke(p: Endpoint, _: number, ends: Endpoint[]) {
  return !ends.some((q) => {
    const x = q.x - p.x,
      y = q.y - p.y;
    const ahead = x * p.dx + y * p.dy;
    return (
      ahead > 0 &&
      ahead < q.length &&
      Math.abs(x * p.dy - y * p.dx) < 1.5 &&
      p.dx * q.dx + p.dy * q.dy > 0.985
    );
  });
}
function findEdge(f: Field, tips: Endpoint[]) {
  const ends = tips
    .filter((p) => straightTip(f, p))
    .filter(endOfStroke)
    .map((p) => align(f, p));
  if (ends.length < 2 || ends.length > 8) return;
  const offset = Math.round(0.9 * f.em);
  let best;
  for (const [i, a] of ends.entries())
    for (const b of ends.slice(i + 1)) {
      const arc = pairedArc(f, a, b);
      if (!arc) continue;
      const low = bank(f, arc, -offset),
        high = bank(f, arc, offset);
      if (!low || !high || low.inside === high.inside) continue;
      if (best) return;
      best = { arc, low: low.value, high: high.value };
    }
  return best;
}

function profile(f: Field, arc: Arc) {
  const start = f.vertical ? f.word.y : f.word.x,
    n = f.vertical ? f.word.h : f.word.w;
  const points = arc.points.map((p) => ({
    along: f.vertical ? p.y : p.x,
    at: f.vertical ? p.x : p.y,
    width: p.width,
  }));
  const p = points[0],
    q = points[points.length - 1];
  const slope = (a: Endpoint) => (f.vertical ? a.dx / a.dy : a.dy / a.dx);
  let j = 1;
  return Array.from({ length: n }, (_, i) => {
    const u = start + i;
    if (u <= p.along)
      return {
        at: p.at + (u - p.along) * slope(arc.p),
        radius:
          p.along - u <= 1 ? 0.5 * p.width * Math.hypot(1, slope(arc.p)) : 0,
      };
    if (u >= q.along)
      return {
        at: q.at + (u - q.along) * slope(arc.q),
        radius:
          u - q.along <= 1 ? 0.5 * q.width * Math.hypot(1, slope(arc.q)) : 0,
      };
    while (j + 1 < points.length && points[j].along < u) j++;
    const a = points[j - 1],
      b = points[j],
      du = b.along - a.along;
    if (du <= 0.2) return;
    const t = (u - a.along) / du;
    return {
      at: a.at + t * (b.at - a.at),
      radius:
        0.5 *
        (a.width + t * (b.width - a.width)) *
        Math.hypot(1, (b.at - a.at) / du),
    };
  });
}

function opaqueGray(data: Buffer, p: number) {
  return (
    data[p] === data[p + 1] &&
    data[p + 2] === data[p + 1] &&
    data[p + 3] === 255
  );
}
function patch(f: Field, edge: Edge, owned: Uint8Array) {
  const { word: r, o, vertical } = f;
  const pixels = new Uint8Array(3 * owned.length),
    data = new Uint8Array(owned);
  const sides = profile(f, edge.arc);
  const ink = Math.round((edge.arc.p.shade + edge.arc.q.shade) / 2);
  let letters = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = i % r.w,
      y = Math.floor(i / r.w),
      source = ((r.y + y) * o.width + r.x + x) * 4;
    if (!opaqueGray(o.bitmap, source)) return;
    const line = sides[vertical ? y : x];
    if (!line) return;
    const d = (vertical ? r.x + x : r.y + y) - line.at;
    const value = crossedInk(edge, i, r.x + x, d, line.radius, ink);
    if (value === undefined) {
      data[i] = 0;
      continue;
    }
    letters += Number(o.bitmap[source + 1] < 125 && value > 180);
    pixels.fill(value, 3 * i, 3 * i + 3);
  }
  if (letters > 0.032 * data.length) return { bounds: r, pixels, data };
}

function crossing(o: PaperSelection, b: TranslationBlock, word: PixelRect) {
  return (
    o.measureIdeogramOutline &&
    b.textRole === "ordinary" &&
    b.bubbleLayout?.origin === "detected" &&
    o.selectedDialogue?.has(b.id) &&
    Math.min(word.w, word.h) >= 14 &&
    word.w * word.h <= 38000 &&
    !o.page.blocks.some(
      (peer) =>
        peer.id !== b.id &&
        rectsTouchOrOverlap(word, bboxToPixelRect(peer.bbox, o.page)),
    )
  );
}

export function crossedBalloonPaper(
  o: PaperSelection,
  b: TranslationBlock,
  owner?: Mask,
) {
  const printed = decoratedBalloonPaper(o, b);
  if (printed) return printed;
  const joint = sharedBalloonPaper(o, b);
  const matched = joint && patch(joint.field, joint.edge, joint.data);
  if (matched) return { ...matched, sharedContour: true };
  if (!owner) return overhangingDialoguePaper(o, b);
  const word = owner.bounds,
    em = b.sourceFontFacePx ?? 0;
  if (!crossing(o, b, word) || em < 12 || em > 54) return;
  const balloon = locate(o, word);
  if (!balloon) return;
  const f = { o, word, em, balloon, vertical: word.h > word.w };
  const tips = contourEnds(o.bitmap, o, word, em);
  const edge = crossedDivider(f, b, tips, bank) ?? findEdge(f, tips);
  if (edge) return patch(f, edge, owner.data);
}

function interrupted(edit: Edit, mark: Mask, arc: Arc) {
  let covered = 0,
    changed = 0,
    dark = 0,
    ink = 0;
  const n = arc.points.length;
  for (const p of arc.points) {
    const x = Math.round(p.x),
      y = Math.round(p.y);
    const i = y * edit.page.width + x;
    if (edit.protectedMask?.[i]) return false;
    covered += Number(!!readWindowMaskPixel(mark, x, y) && !!edit.changed[i]);
    const a = edit.original[4 * i + 1],
      b = edit.result[4 * i + 1];
    changed += Number(Math.abs(a - b) > 5);
    dark += Number(b < 115);
    ink += Number(a < 175);
  }
  return (
    covered > 0.91 * n &&
    changed > 0.32 * n &&
    dark < 0.23 * n &&
    ink > 0.27 * n
  );
}

function interiorSide(f: Field, arc: Arc, sign: number) {
  const offset = Math.round(0.92 * f.em) * sign;
  const paper = bank(f, arc, offset);
  if (!paper?.inside) return;
  let occupied = 0;
  for (const p of arc.points) {
    const x = Math.round(p.x) - (f.vertical ? offset : 0);
    const y = Math.round(p.y) - (f.vertical ? 0 : offset);
    occupied += Number(!!readWindowMaskPixel(f.balloon, x, y));
  }
  if (occupied < 0.13 * arc.points.length)
    return { sign, tone: paper.value, arc };
}
type Interior = NonNullable<ReturnType<typeof interiorSide>>;

function missingArc(edit: Edit, mark: Mask, f: Field) {
  const major = (p: Endpoint) => Math.abs(f.vertical ? p.dy : p.dx);
  const em = Math.min(32, f.em);
  const ends = contourEnds(edit.original, edit.page, f.word, em)
    .filter(
      (p) =>
        p.length >= 13 &&
        p.shade <= 55 &&
        p.width >= 1.3 &&
        p.width < 4 &&
        major(p) > 0.42,
    )
    .filter(endOfStroke);
  if (ends.length > 16) return;
  let found;
  for (const [i, a] of ends.entries())
    for (const b of ends.slice(i + 1)) {
      const arc = pairedArc(f, align(f, a), align(f, b));
      if (!arc || !interrupted(edit, mark, arc)) continue;
      const side = interiorSide(f, arc, 1) ?? interiorSide(f, arc, -1);
      if (!side) continue;
      if (found) return;
      found = side;
    }
  return found;
}

function interiorTone(
  side: Interior,
  line: { at: number; radius: number },
  across: number,
  current: number,
  original: number,
) {
  const d = side.sign * (across - line.at);
  if (!line.radius && Math.abs(d) < 4) return original;
  if (!line.radius) return d >= 3 ? side.tone : undefined;
  if (d < -line.radius - 0.95) return;
  const tone = d > 0 ? side.tone : current;
  const alpha = Math.max(
    0,
    Math.min(1, (line.radius + 0.95 - Math.abs(d)) / 1.9),
  );
  const ink = (side.arc.p.shade + side.arc.q.shade) / 2;
  return Math.round(tone + (ink - tone) * alpha);
}
function repaint(edit: Edit, mark: Mask, f: Field, side: Interior) {
  const r = f.word,
    lines = profile(f, side.arc);
  const peers = edit.page.blocks
    .filter((b) => b.id !== edit.block.id)
    .map((b) => bboxToPixelRect(b.bbox, edit.page))
    .filter((peer) => rectsTouchOrOverlap(peer, r));
  const allowed = (k: number) => edit.changed[k] && !edit.protectedMask?.[k];
  const changes = [];
  for (let i = 0; i < mark.data.length; i++) {
    if (!mark.data[i]) continue;
    const x = i % r.w,
      y = Math.floor(i / r.w);
    const p = { x: x + r.x, y: y + r.y },
      k = p.y * edit.page.width + p.x;
    if (!allowed(k) || peers.some((b) => pointInRect(p, b))) continue;
    const line = lines[f.vertical ? y : x];
    if (!line || !opaqueGray(edit.original, k * 4)) return;
    const tone = interiorTone(
      side,
      line,
      f.vertical ? p.x : p.y,
      edit.result[k * 4 + 1],
      edit.original[k * 4 + 1],
    );
    if (tone !== undefined) changes.push({ p: 4 * k, tone });
  }
  for (const { p, tone } of changes) edit.result.fill(tone, p, p + 3);
}

// A model may reconstruct a sleeve behind the balloon as well as the
// lettering. Keep its exterior drawing. The original endpoints and native
// balloon ownership must both confirm the interrupted inside edge.
export function finishCrossedBalloon(edit: Edit, mark: Mask) {
  const word = mark.bounds;
  if (Math.min(word.w, word.h) < 52 || word.w * word.h > 55000) return;
  const { page, original: bitmap, segmentation: typographySegmentation } = edit;
  const o = {
    page,
    bitmap,
    width: page.width,
    height: page.height,
    typographySegmentation,
  };
  const balloon = locate(o, word);
  if (!balloon) return;
  const em = Math.min(42, Math.max(20, 0.28 * Math.min(word.w, word.h)));
  const f = { o, word, em, balloon, vertical: word.h > word.w };
  const side = missingArc(edit, mark, f);
  if (side) repaint(edit, mark, f, side);
}
