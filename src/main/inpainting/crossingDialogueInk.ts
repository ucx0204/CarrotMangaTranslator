import { bboxOverlapRatio } from "../../shared/geometry";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
  trimWindowMask,
} from "./koharuTypographyMask";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { measureBalloonEdgeReading } from "./qwenBalloonEdgeReading";
import { maskComponents } from "./rasterMasks";

type Reading = Parameters<typeof measureBalloonEdgeReading>[0];
type Part = ReturnType<typeof maskComponents>[number];

function matchingPrint(s: KoharuTypographySegmentation, o: Reading) {
  const { page, word, peers } = o;
  if (s.imageWidth !== page.width || s.imageHeight !== page.height) return;
  const hits = s.detections.filter(({ label, score, box: [x, y, r, b] }) => {
    if ((label !== "text" && label !== "onomatopoeia") || score < 0.42)
      return false;
    const box = { x, y, w: r - x, h: b - y };
    const ratio = (box.w * box.h) / (word.w * word.h);
    return ratio > 0.33 && ratio < 1.5 && bboxOverlapRatio(box, word) > 0.87;
  });
  if (hits.length !== 1) return;
  const hit = hits[0];
  const print = nativeKoharuTextInstance(
    hit,
    page,
    hit.label === "onomatopoeia" ? hit.label : "text",
  );
  if (print && !peers.some((p) => bboxOverlapRatio(p, print.bounds) > 0.25))
    return print;
}

// Two selected readings can overlap by one column of rounding. Permit an
// actual stroke there only if both registered instances assign it unambiguously.
export function sharedPrintMargin(
  s: KoharuTypographySegmentation,
  o: Reading,
  shared: ReadonlyMap<Rect, Mask>,
) {
  if (!shared.size) return;
  const primary = matchingPrint(s, o);
  if (!primary) return;
  const marks = new Map<Rect, Mask>();
  for (const [word, owner] of shared) {
    const other = matchingPrint(s, { ...o, word, owner, peers: [o.word] });
    if (other) marks.set(word, other);
  }
  return (r: Rect, x: number, y: number) => {
    const peer = marks.get(r),
      region = shared.get(r);
    if (!peer || !region) return false;
    return (
      Math.min(x - r.x, y - r.y, r.x + r.w - 1 - x, r.y + r.h - 1 - y) < 2 &&
      !!readWindowMaskPixel(primary, x, y) &&
      !readWindowMaskPixel(peer, x, y) &&
      !readWindowMaskPixel(region, x, y)
    );
  };
}

function outsideOwner({ bounds, data }: Mask, owner: Mask) {
  const owned = projectWindowMask(owner, bounds);
  let selected = 0,
    missing = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    selected++;
    if (!owned[i]) missing++;
  }
  return selected >= 0.035 * data.length && missing >= 0.15 * selected;
}

function neutralInk({ bitmap, page }: Reading, r: Rect) {
  const ink = new Uint8Array(r.w * r.h);
  let bright = 0;
  for (let i = 0; i < ink.length; i++) {
    const j = 4 * ((r.y + Math.floor(i / r.w)) * page.width + r.x + (i % r.w));
    const g = bitmap[j + 1];
    if (
      bitmap[j + 3] !== 255 ||
      Math.max(Math.abs(g - bitmap[j]), Math.abs(g - bitmap[j + 2])) > 18
    )
      return;
    if (g >= 215) bright++;
    ink[i] = Number(g < 130);
  }
  if (bright > 0.44 * ink.length) return ink;
}

function copyPiece(p: Part, r: Rect, cover: Uint8Array, target: Uint8Array) {
  const { x, y, w, h } = p.rect;
  if (Math.min(x, y, r.w - x - w, r.h - y - h) < 1) return 0;
  const index = (i: number) => (y + Math.floor(i / w)) * r.w + x + (i % w);
  let agree = 0;
  for (let i = 0; i < p.data.length; i++)
    if (p.data[i]) agree += cover[index(i)];
  if (agree < p.area * 0.75) return 0;
  for (let i = 0; i < p.data.length; i++) if (p.data[i]) target[index(i)] = 1;
  return p.area;
}

export function detectedPieces(o: Reading, print: Mask, frame: Rect) {
  const { w, h } = frame;
  const ink = neutralInk(o, frame);
  if (!ink) return;
  const marks = projectWindowMask(print, frame);
  const cover = dilateBinaryMaskDisk(marks, w, h, 3);
  const parts = maskComponents(ink, w, h, 2);
  const face = new Uint8Array(w * h);
  let selected = 0,
    accepted = 0;
  for (const part of parts) {
    const size = copyPiece(part, frame, cover, face);
    if (size) accepted++;
    selected += size;
  }
  let dark = 0;
  for (let i = 0; i < ink.length; i++) {
    const x = frame.x + (i % w),
      y = frame.y + Math.floor(i / w);
    if (ink[i] && pointInRect({ x, y }, print.bounds)) dark++;
  }
  if (accepted < 3 || selected < Math.max(36, 0.62 * dark)) return;
  return keepPeerMargins(o, frame, face, selected);
}

function keepPeerMargins(
  o: Reading,
  frame: Rect,
  face: Uint8Array,
  selected: number,
) {
  const { w, h } = frame;
  const data = dilateBinaryMaskDisk(face, w, h, 4);
  const peers = o.peers.filter((p) => rectsTouchOrOverlap(p, frame));
  let clipped = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = frame.x + (i % w),
      y = frame.y + Math.floor(i / w);
    if (!peers.some((p) => pointInRect({ x, y }, p))) continue;
    if (face[i]) clipped++;
    data[i] = 0;
  }
  if (clipped <= 0.005 * selected) return { bounds: frame, data };
}

/** Some small handwritten asides sit on top of a caption or balloon edge.
 * A partition of the balloon alone can exclude the whole reading. Require
 * one matching native print and disconnected original strokes. Keep only
 * their outlines, never the rectangular OCR region or a neighbour's ink. */
export function measureCrossingDialogue(
  o: Reading,
  s: KoharuTypographySegmentation,
) {
  const { word, page } = o;
  if (
    Math.min(word.w, word.h) < 15 ||
    word.w * word.h > 85000 ||
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(o.reading)
  )
    return;
  const print = matchingPrint(s, o);
  if (!print || !outsideOwner(print, o.owner)) return;
  const frame = expandRect(print.bounds, page.width, page.height, 14);
  return detectedPieces(o, print, frame);
}

// A single OCR reading can include a large upright aside and a separate
// slanted line. The balloon mask may cut a glyph in half, even when the
// text detector has already registered both halves. Restrict recovery to
// isolated, dark, native print. Never expand to the rectangular OCR box.
export function registeredReading(o: Reading, s: KoharuTypographySegmentation) {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]{2}/u.test(o.reading))
    return registeredPrint(o, s);
}

export function registeredPrint(
  o: Reading,
  s: KoharuTypographySegmentation,
  purpose?: "shared-aside",
) {
  // A narrow aside has an independent paper and stroke check. Keep the
  // original thresholds for callers which rely on the detector alone.
  const aside = purpose === "shared-aside";
  const { word, page } = o;
  const area = word.w * word.h;
  if (
    area > 210000 ||
    Math.min(word.w, word.h) < 18 ||
    s.imageWidth !== page.width ||
    s.imageHeight !== page.height
  )
    return;
  const matches = s.detections.filter(({ label, box: [x, y, r, b] }) => {
    if (label !== "text") return false;
    const rect = { x, y, w: r - x, h: b - y };
    const ratio = (rect.w * rect.h) / area;
    return (
      ratio > 0.7 &&
      ratio < 1.38 &&
      bboxOverlapRatio(word, rect) > (aside ? 0.78 : 0.88)
    );
  });
  if (matches.length !== 1 || matches[0].score < (aside ? 0.28 : 0.34)) return;
  const print = nativeKoharuTextInstance(matches[0], page);
  if (!print) return;
  return { print, peers: reserveOtherReadings(o, s, matches[0]) };
}

function reserveOtherReadings(
  o: Reading,
  s: KoharuTypographySegmentation,
  selected: KoharuTypographySegmentation["detections"][number],
) {
  const peers = [...o.peers];
  for (const d of s.detections) {
    if (d === selected || (d.label !== "text" && d.label !== "onomatopoeia"))
      continue;
    const [x, y, r, b] = d.box;
    const box = { x, y, w: r - x, h: b - y };
    if (rectsTouchOrOverlap(o.word, box)) peers.push(box);
  }
  return peers;
}

function splitPrint(o: Reading, print: Mask) {
  const { page, word, bitmap, owner } = o;
  const bounds = expandRect(word, page.width, page.height, 9);
  const owned = projectWindowMask(owner, bounds),
    marks = projectWindowMask(print, bounds);
  let registered = 0,
    missing = 0;
  for (let i = 0; i < marks.length; i++) {
    if (!marks[i]) continue;
    registered++;
    if (!owned[i]) missing++;
  }
  if (
    registered < 80 ||
    missing < Math.max(18, 0.025 * registered) ||
    missing > 0.46 * registered
  )
    return;
  const gray = new Uint8Array(marks.length);
  for (let i = 0; i < gray.length; i++) {
    const j =
      4 *
      ((bounds.y + Math.floor(i / bounds.w)) * page.width +
        bounds.x +
        (i % bounds.w));
    const level = bitmap[j + 1];
    if (
      bitmap[j + 3] !== 255 ||
      Math.max(Math.abs(bitmap[j] - level), Math.abs(bitmap[j + 2] - level)) >
        12
    )
      return;
    gray[i] = level;
  }
  return { bounds, owned, marks, gray };
}
type Split = NonNullable<ReturnType<typeof splitPrint>>;

export function compactGlyph(p: Part, bounds: Rect, word: Rect, peers: Rect[]) {
  const { w, h } = p.rect;
  const x = p.rect.x + bounds.x,
    y = p.rect.y + bounds.y;
  if (
    Math.min(w, h) < 5 ||
    Math.max(w, h) > 105 ||
    Math.max(w, h) > 4 * Math.min(w, h) ||
    p.area < 0.1 * w * h ||
    p.area > 0.76 * w * h ||
    x < word.x ||
    y < word.y ||
    x + w > word.x + word.w ||
    y + h > word.y + word.h
  )
    return;
  if (
    peers.some((other) =>
      rectsTouchOrOverlap({ x: x - 3, y: y - 3, w: w + 6, h: h + 6 }, other),
    )
  )
    return;
  return true;
}
function splitGlyph(f: Split, p: Part, word: Rect, peers: Rect[]) {
  if (!compactGlyph(p, f.bounds, word, peers)) return;
  const { bounds, owned, marks, gray } = f;
  const { w } = p.rect;
  const indices = [];
  let claimed = 0,
    covered = 0,
    dark = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const j = (p.rect.y + Math.floor(i / w)) * bounds.w + p.rect.x + (i % w);
    claimed += owned[j];
    covered += marks[j];
    if (gray[j] < 60) dark++;
    indices.push(j);
  }
  if (
    claimed > 0.91 * p.area ||
    covered < 0.87 * p.area ||
    dark < 0.33 * p.area
  )
    return;
  return {
    rect: p.rect,
    indices,
    split: claimed >= Math.max(4, 0.055 * p.area),
  };
}

export function sameColumn(a: Rect, b: Rect) {
  const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const gap = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
  return (
    overlap >= 0.28 * Math.min(a.w, b.w) &&
    gap >= -0.4 * Math.min(a.h, b.h) &&
    gap <= 0.45 * Math.max(a.h, b.h)
  );
}

export function splitDialogueFringe(
  o: Reading,
  s: KoharuTypographySegmentation,
) {
  const reading = registeredReading(o, s);
  if (!reading) return;
  const f = splitPrint(o, reading.print);
  if (!f) return;
  const { gray, bounds } = f;
  const ink = gray.map((v) => Number(v < 145));
  const pieces = maskComponents(ink, bounds.w, bounds.h, 24)
    .map((p) => splitGlyph(f, p, o.word, reading.peers))
    .filter((p) => !!p);
  if (!pieces.length || pieces.length > 10) return;
  const anchors = pieces.filter((p) => p.split);
  if (!anchors.length) return;
  const selected = new Uint8Array(ink.length);
  for (const p of pieces) {
    if (!p.split && !anchors.some((q) => sameColumn(p.rect, q.rect))) continue;
    for (const i of p.indices) selected[i] = 1;
  }
  return haloMask(selected, ink, bounds);
}

function haloMask(selected: Uint8Array, ink: Uint8Array, bounds: Rect) {
  const data = dilateBinaryMaskDisk(selected, bounds.w, bounds.h, 3);
  for (let i = 0; i < data.length; i++)
    if (data[i] && ink[i] && !selected[i]) data[i] = 0;
  return trimWindowMask({ bounds, data });
}
