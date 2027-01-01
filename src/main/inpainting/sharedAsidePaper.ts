import { isStandaloneEllipsis } from "./qwenBalloonEllipsis";
import type { MeasuredPaperPatch as Patch } from "./inpaintingEngine";
import { tryBalloonAside } from "../runtimeSupport/nativeSourcePaper";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  verifiedIdeogramPrint,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { registeredPrint } from "./crossingDialogueInk";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { maskComponents, visitMaskComponents } from "./rasterMasks";
import { completeAsideStop } from "./workflowPrintGaps";

type Field = {
  bounds: Rect;
  word: Rect;
  em: number;
  gray: Uint8Array;
  print: Uint8Array;
  owner: Uint8Array;
  peers: Uint8Array;
};
function supported(f: Field, r: Rect) {
  const { w, h } = f.bounds;
  if (
    !r.x ||
    !r.y ||
    r.x + r.w >= w ||
    r.y + r.h >= h ||
    Math.max(r.w, r.h) * 4 > 5 * f.em
  )
    return false;
  const b = expandRect(r, w, h, 3);
  let white = 0,
    total = 0;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const v = f.gray[y * w + x];
      if (v >= 191) {
        total++;
        white += Number(v >= 248);
      }
    }
  return total >= 16 && white * 3 >= total * 2 && total * 2 >= b.w * b.h;
}
function piece(f: Field, runs: readonly number[]) {
  const { w } = f.bounds;
  let hits = 0,
    inside = 0,
    black = 0,
    owned = 0,
    peer = false;
  for (let j = 0; j < runs.length; j += 2)
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      if (f.print[i]) hits++;
      if (f.owner[i]) owned++;
      if (f.peers[i]) peer = true;
      if (f.gray[i] < 90) black++;
      if (pointInRect({ x: i % w, y: Math.floor(i / w) }, f.word)) inside++;
    }
  return { hits, inside, black, owned, peer };
}
function belongs(s: ReturnType<typeof piece>, area: number) {
  return (
    area >= 3 &&
    !s.peer &&
    s.inside * 4 >= 3 * area &&
    s.black * 10 >= area &&
    s.hits * 6 >= area
  );
}
function fringe(f: Field, mask: Uint8Array, i: number) {
  const { w, h } = f.bounds,
    x = i % w,
    y = Math.floor(i / w);
  let ink = 5,
    art = 5;
  for (let v = Math.max(0, y - 2); v < Math.min(h, y + 3); v++)
    for (let u = Math.max(0, x - 2); u < Math.min(w, x + 3); u++) {
      const j = v * w + u;
      if (f.gray[j] >= 191) continue;
      const d = (v - y) ** 2 + (u - x) ** 2;
      if (mask[j]) ink = Math.min(ink, d);
      else art = Math.min(art, d);
    }
  return ink < art;
}
function recover(f: Field) {
  const { w, h } = f.bounds;
  const mask = new Uint8Array(w * h);
  const dark = f.gray.map((v) => Number(v < 191));
  let total = 0,
    matched = 0,
    ink = 0,
    owned = 0,
    strokes = 0,
    first = h,
    end = 0;
  visitMaskComponents(dark, w, h, 1, (runs, area, box) => {
    const s = piece(f, runs);
    if (!s.hits) return;
    total += s.hits;
    if (!belongs(s, area) || !supported(f, box)) return;
    matched += s.hits;
    ink += area;
    owned += s.owned;
    if (area >= 8 && Math.max(box.w, box.h) * 4 >= f.em) {
      strokes++;
      first = Math.min(first, box.y);
      end = Math.max(end, box.y + box.h);
    }
    for (let j = 0; j < runs.length; j += 2) mask.fill(1, runs[j], runs[j + 1]);
  });
  if (
    strokes < 3 ||
    end - first < 2 * f.em ||
    ink < 48 ||
    matched * 2 < ink ||
    matched * 6 < 5 * total ||
    owned < 6 ||
    ink - owned < 12
  )
    return;
  f.gray.forEach((g, i) => {
    if (g >= 191 && g < 255 && !f.peers[i] && fringe(f, mask, i)) mask[i] = 1;
  });
  return mask;
}

function verticalAside(b: TranslationBlock) {
  return (
    b.textRole === "ordinary" &&
    b.sourceDirection === "vertical" &&
    b.bubbleLayout?.origin === "detected" &&
    /[\p{L}\p{N}]{2}/u.test(b.sourceText)
  );
}
function registeredAside(o: PaperSelection, b: TranslationBlock) {
  return (
    o.workflowPrintBlockIds?.includes(b.id) &&
    o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    verifiedIdeogramPrint(o, b) &&
    verticalAside(b)
  );
}
function fresh(o: PaperSelection, b: TranslationBlock) {
  return !!o.workflowDialogueRunId && registeredAside(o, b);
}
function plausibleColumn(word: Rect, em: number) {
  return (
    Number.isSafeInteger(em) &&
    em >= 9 &&
    em <= 56 &&
    word.h >= 3 * em &&
    word.h <= 14 * em &&
    word.w <= 4 * em
  );
}
function nearbyInk(bounds: Rect, peers: Rect[]) {
  const data = new Uint8Array(bounds.w * bounds.h);
  for (const r of peers) {
    const left = Math.max(0, Math.ceil(r.x) - bounds.x),
      right = Math.min(bounds.w, Math.ceil(r.x + r.w) - bounds.x);
    if (right <= left) continue;
    const bottom = Math.min(bounds.h, Math.ceil(r.y + r.h) - bounds.y);
    for (let y = Math.max(0, Math.ceil(r.y) - bounds.y); y < bottom; y++) {
      const row = y * bounds.w;
      data.fill(1, row + left, row + right);
    }
  }
  return data;
}
function measured(o: PaperSelection, b: TranslationBlock, word: Rect) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    s = o.typographySegmentation;
  if (!owner || owner.outlinedReading || !s) return;
  const em = Math.round(b.sourceFontFacePx ?? 0);
  if (!plausibleColumn(word, em)) return;
  const peers = o.page.blocks
    .filter((q) => q.id !== b.id)
    .map((q) => bboxToPixelRect(q.bbox, o.page));
  const input = {
    owner,
    word,
    peers,
    reading: b.sourceText,
    bitmap: o.bitmap,
    page: o.page,
  };
  const hit = registeredPrint(input, s, "shared-aside");
  if (!hit) return;
  const bounds = expandRect(word, o.width, o.height, 8);
  if (bounds.w * bounds.h > 120000) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const blocked = nearbyInk(bounds, hit.peers);
  return {
    bounds,
    gray,
    em,
    word: { ...word, x: word.x - bounds.x, y: word.y - bounds.y },
    print: projectWindowMask(hit.print, bounds),
    owner: projectWindowMask(owner, bounds),
    peers: blocked,
  };
}

// Ordinary shared dialogue may have an aside across the balloon rim.
// Reconcile a distinct text instance on white stock with the OCR geometry.
// Manual areas and neighbouring ink are never part of this operation.
export function sharedAsidePaper(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
) {
  if (!registeredAside(o, b)) return;
  const f = measured(o, b, word);
  if (!f) return;
  const native = tryBalloonAside(f);
  const data = native === undefined ? recover(f) : native?.data;
  if (
    !data ||
    (o.workflowDialogueRunId && !translatedQwenPage(o, bboxToPixelRect))
  )
    return;
  const patch = {
    bounds: f.bounds,
    data,
    pixels: native?.pixels ?? Uint8Array.of(255, 255, 255),
  };
  // Only a confirmed missed stop justifies switching a rebuild to paper.
  if (completeAsideStop(f, b, patch) || o.workflowDialogueRunId) return patch;
}

function whiteMeasured(p?: Patch) {
  return p &&
    !p.protectedAccents &&
    p.pixels.length === 3 &&
    p.pixels.every((v) => v === 255)
    ? p
    : undefined;
}
function companion(o: PaperSelection, b: TranslationBlock, word: Rect) {
  const groups = o.sharedInpaintGroupIdsByBlock;
  const others = o.page.blocks.filter(
    (p) =>
      p !== b && rectsTouchOrOverlap(word, bboxToPixelRect(p.bbox, o.page)),
  );
  if (others.length !== 1) return;
  const peer = others[0];
  if (
    fresh(o, peer) &&
    groups?.[b.id]?.some((key) => groups[peer.id]?.includes(key))
  )
    return peer;
}
function trailingDots(o: PaperSelection, word: Rect) {
  const { w, h } = word;
  if (w < 18 || h < 2 * w || w * h > 45000) return;
  const gray = neutralCrop(o, word);
  if (!gray) return;
  const parts = maskComponents(
    gray.map((v) => Number(v < 191)),
    w,
    h,
    3,
  )
    .filter(
      ({ rect: r }) =>
        r.y >= 0.68 * h &&
        Math.abs(r.x + r.w / 2 - w / 2) < 0.28 * w &&
        Math.max(r.w, r.h) <= 8,
    )
    .sort((a, b) => a.rect.y - b.rect.y);
  if (parts.length !== 3 || !isStandaloneEllipsis(parts)) return;
  const [a, , c] = parts;
  const pitch = (c.rect.y - a.rect.y) / 2;
  if (h - c.rect.y - c.rect.h > pitch || pitch > 0.5 * w) return;
  return { gray, dots: parts.map((p) => p.rect) };
}
function sharedDots(
  o: PaperSelection,
  b: TranslationBlock,
  peer: TranslationBlock,
  word: Rect,
  patch: Patch,
  second: Patch,
) {
  const a = o.sourceEraseConstraintsByBlock?.[b.id],
    other = o.sourceEraseConstraintsByBlock?.[peer.id],
    s = o.typographySegmentation;
  if (!s || !a || !other || a.outlinedReading || other.outlinedReading) return;
  const stops = trailingDots(o, word);
  if (!stops) return;
  const hit = registeredPrint(
    {
      word: bboxToPixelRect(peer.bbox, o.page),
      owner: other,
      peers: [word],
      reading: peer.sourceText,
      bitmap: o.bitmap,
      page: o.page,
    },
    s,
    "shared-aside",
  );
  if (!hit) return;
  const right = projectWindowMask(other, word),
    left = projectWindowMask(a, word),
    current = projectWindowMask(patch, word);
  const blocked = projectWindowMask(
    second,
    word,
    projectWindowMask(hit.print, word),
  );
  return { word, current, right, left, blocked, ...stops };
}
type Stops = NonNullable<ReturnType<typeof sharedDots>>;
function allowedDot(f: Stops, i: number, distance: number, first: boolean) {
  if (f.blocked[i]) return false;
  if (distance > 0) return f.gray[i] >= (distance === 1 ? 191 : 222);
  return (
    f.gray[i] >= 191 ||
    (first ? !!f.current[i] && !!(f.left[i] || f.right[i]) : !!f.right[i])
  );
}
function collectDot(f: Stops, d: Rect, first: boolean, positions: number[]) {
  const { w, h } = f.word;
  if (Math.min(d.x, d.y, w - d.x - d.w, h - d.y - d.h) < 2) return false;
  for (let y = -2; y < d.h + 2; y++)
    for (let x = -2; x < d.w + 2; x++) {
      const i = (d.y + y) * w + d.x + x;
      if (!allowedDot(f, i, Math.max(-x, -y, x - d.w + 1, y - d.h + 1), first))
        return false;
      if (!first && f.gray[i] < 255 && (f.left[i] || f.right[i]))
        positions.push(i);
    }
  return true;
}
function visibleDots(f: Stops) {
  const a = f.dots[0];
  if (
    !f.left[(a.y + Math.floor(a.h / 2)) * f.word.w + a.x + Math.floor(a.w / 2)]
  )
    return;
  const positions: number[] = [];
  if (f.dots.every((d, n) => collectDot(f, d, n === 0, positions)))
    return positions;
}
// The partition can run through one typeset pause. Require white stock
// under *both* automatic readings and the first dot already covered.
// The recovered dots must be on the neighbour's paper but outside its ink.
export function completeSharedPauses(
  o: PaperSelection,
  context: { measuredPaper?: readonly { blockId: string; patch: Patch }[] },
) {
  const items = context.measuredPaper;
  if (
    !items ||
    items.length < 2 ||
    !o.measureIdeogramOutline ||
    !o.sharedInpaintGroupIdsByBlock
  )
    return;
  const find = (id: string) =>
    whiteMeasured(items.find((it) => it.blockId === id)?.patch);
  for (const b of o.page.blocks) {
    if (!/(?:\.\.\.|・・・|⋯|…)$/u.test(b.sourceText.trim()) || !fresh(o, b))
      continue;
    const patch = find(b.id);
    if (patch) finishSharedPause(o, b, patch, find);
  }
}
function finishSharedPause(
  o: PaperSelection,
  b: TranslationBlock,
  patch: Patch,
  find: (id: string) => Patch | undefined,
) {
  const word = bboxToPixelRect(b.bbox, o.page),
    peer = companion(o, b, word),
    second = peer && find(peer.id);
  if (!peer || !second) return;
  const f = sharedDots(o, b, peer, word, patch, second);
  const dots = f && visibleDots(f);
  if (!dots?.length || !translatedQwenPage(o, bboxToPixelRect)) return;
  const recovered = new Uint8Array(word.w * word.h);
  for (const i of dots) recovered[i] = 1;
  projectWindowMask(
    { bounds: word, data: recovered },
    patch.bounds,
    patch.data,
  );
}
