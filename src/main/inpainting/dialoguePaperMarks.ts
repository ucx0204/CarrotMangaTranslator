import {
  tryRetainedMarks,
  tryMeasuredMarks,
  tryMarkPartition,
} from "../runtimeSupport/nativeContour";
import type { MangaPage } from "../../shared/libraryTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import {
  expandRect,
  mergeMaskIntoPage,
  unionRects,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect,
} from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";

type Input = {
  page: MangaPage;
  block: MangaPage["blocks"][number];
  segmentation: KoharuTypographySegmentation;
  owner: Mask;
  measured?: Mask;
  original: Buffer;
  result: Buffer;
  changed: Uint8Array;
  protectedMask?: Uint8Array;
  active: readonly string[];
  owners?: Readonly<Record<string, Mask>>;
  groups?: Readonly<Record<string, readonly string[]>>;
};
type Piece = ReturnType<ReturnType<typeof printMaskGrid>["components"]>[number];

function inWord([x, y, r, b]: readonly number[], word: PixelRect) {
  const w = Math.min(r, word.x + word.w) - Math.max(x, word.x);
  const h = Math.min(b, word.y + word.h) - Math.max(y, word.y);
  return w > 0 && h > 0 && w * h > 0.5 * (r - x) * (b - y);
}

function textPrint(o: Input, word: PixelRect, frame: PixelRect) {
  const labels = o.segmentation.detections.filter(
    (d) => d.label === "text" && d.score >= 0.55 && inWord(d.box, word),
  );
  if (labels.length !== 1) return;
  const [x, y, r, b] = labels[0].box;
  if ((r - x) * (b - y) > 3 * word.w * word.h) return;
  const raw = nativeKoharuTextInstance(labels[0], o.page);
  if (raw) return projectWindowMask(raw, frame);
}

function peerOwner(o: Input, peer: Input["block"]) {
  if (
    peer.textRole !== "ordinary" ||
    peer.bubbleLayout?.origin !== "detected" ||
    peer.imageGenerationBlocked ||
    !o.active.includes(peer.id)
  )
    return;
  const groups = o.groups?.[peer.id];
  if (!groups?.some((group) => o.groups?.[o.block.id]?.includes(group))) return;
  const owner = o.owners?.[peer.id];
  if (!owner?.outlinedReading) return owner;
}

// Overlapping OCR boxes at a balloon join do not imply overlapping ink.
// Consult the actual partition only for two selected, detected neighbours.
// All manual, unselected and sound regions keep their complete exclusion.
function reserved(o: Input, frame: PixelRect) {
  const peers: { box: PixelRect; owner?: Mask }[] = o.page.blocks
    .filter((b) => b !== o.block)
    .map((b) => ({ box: sourceBox(b, o.page), owner: peerOwner(o, b) }));
  for (const d of o.segmentation.detections) {
    if (d.label !== "onomatopoeia") continue;
    const [x, y, r, b] = d.box;
    peers.push({ box: { x, y, w: r - x, h: b - y } });
  }
  return peers.filter(({ box }) => rectsTouchOrOverlap(frame, box));
}

// Chroma ringing can tint the edges of otherwise black print on scanned
// white paper. Estimate its range from the ink that was actually removed.
function chromaLimit(histogram: Uint32Array, count: number) {
  let tail = histogram[13];
  if (tail > count * 0.03) return 4;
  for (let i = 12; i > 4; i--) {
    tail += histogram[i];
    if (tail >= Math.max(6, count * 0.04)) return i;
  }
  return 4;
}
function printed(o: Input, frame: PixelRect) {
  const owned = projectWindowMask(o.owner, frame);
  const native = tryMeasuredMarks(o, frame, owned);
  if (native !== undefined) return native ?? undefined;
  return measureMarks(o, frame, owned);
}
function measureMarks(o: Input, frame: PixelRect, owned: Uint8Array) {
  const { page, original, result, protectedMask } = o;
  const { w, h } = frame;
  const chroma = new Uint32Array(14);
  const ink = new Uint8Array(w * h),
    erased = new Uint8Array(w * h);
  let cleared = 0,
    retained = 0;
  for (let i = 0; i < ink.length; i++) {
    const x = frame.x + (i % w),
      y = frame.y + Math.floor(i / w),
      index = y * page.width + x;
    const j = index * 4;
    ink[i] = Number(original[j + 1] < 202);
    if (!owned[i] || protectedMask?.[index] || !ink[i]) continue;
    if (result[j + 1] < 175) retained++;
    if (original[j + 1] < 155 && result[j + 1] > 225 && o.changed[index]) {
      erased[i] = 1;
      const a = original[j],
        b = original[j + 1],
        c = original[j + 2];
      chroma[Math.min(13, Math.max(a, b, c) - Math.min(a, b, c))]++;
      cleared++;
    }
  }
  if (cleared >= 32 && retained >= 3)
    return {
      ink,
      erased,
      cleared,
      owned,
      spread: chromaLimit(chroma, cleared),
    };
}

function exclusions(o: Input, peers: ReturnType<typeof reserved>) {
  const { page, protectedMask } = o;
  const keep = o.measured?.protectedAccents;
  return (x: number, y: number) =>
    protectedMask?.[y * page.width + x] ||
    (keep && readWindowMaskPixel(keep, x, y)) ||
    peers.some(
      ({ box, owner }) =>
        pointInRect({ x, y }, box) &&
        (!owner || readWindowMaskPixel(owner, x, y) > 0),
    );
}

function field(o: Input, word: PixelRect, frame: PixelRect, em: number) {
  const measured = printed(o, frame);
  if (!measured) return;
  const { ink, erased, cleared, owned } = measured;
  const { w, h } = frame;
  const grid = printMaskGrid(w, h),
    peers = reserved(o, frame);
  const blocked = exclusions(o, peers);
  const pieces = grid
    .components(ink, 3)
    .filter((p) => intactStroke(o, frame, p, em));
  if (!pieces.length) return;
  const print = textPrint(o, word, frame);
  if (!print) return;
  return {
    o,
    word,
    frame,
    owned,
    ink,
    print,
    blocked,
    peers,
    spread: measured.spread,
    cleared,
    pieces,
    reach: grid.distance(erased),
    distance: grid.distance(print),
  };
}
type Field = NonNullable<ReturnType<typeof field>>;

function pixels(f: Field, p: Piece) {
  const { frame } = f,
    r = p.rect;
  let hits = 0,
    near = Infinity,
    erased = Infinity;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const cx = r.x + (i % r.w),
      cy = r.y + Math.floor(i / r.w);
    const x = frame.x + cx,
      y = frame.y + cy,
      j = cy * frame.w + cx;
    if (!f.owned[j] || f.blocked(x, y)) return;
    hits += f.print[j];
    near = Math.min(near, f.distance[j]);
    erased = Math.min(erased, f.reach[j]);
  }
  return { near, erased, support: hits / p.area };
}

// Test connectivity on the original, so a panel edge cut by the model
// cannot look like a small detached glyph in the output.
function intactStroke(o: Input, b: PixelRect, p: Piece, em: number) {
  const r = p.rect;
  if (!r.x || !r.y || r.x + r.w >= b.w || r.y + r.h >= b.h) return false;
  if (Math.max(r.w, r.h) > 1.15 * em || p.area > 0.65 * em * em) return false;
  let left = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const x = b.x + r.x + (i % r.w),
      y = b.y + r.y + Math.floor(i / r.w);
    if (o.result[(y * o.page.width + x) * 4 + 1] < 175 && ++left >= 3)
      return true;
  }
  return false;
}

// A genuine point or short stroke can be absent from the detector. For
// such marks require both the detector and another erased stroke nearby.
function candidate(f: Field, p: Piece, em: number) {
  const signal = pixels(f, p);
  if (!signal) return false;
  const r = p.rect,
    b = f.frame,
    { page } = f.o;
  const center = { x: b.x + r.x + r.w / 2, y: b.y + r.y + r.h / 2 };
  const inside = (pad: number) =>
    pointInRect(center, expandRect(f.word, page.width, page.height, pad));
  if (signal.support >= 0.3)
    return signal.erased <= 1.2 * em && inside(Math.ceil(0.4 * em));
  // A question mark's bottom dot may straddle the half-open source box.
  const margin = p.area < 0.12 * em * em ? 2 : 0;
  return (
    inside(margin) &&
    signal.near <= 0.4 * em &&
    signal.erased <= 0.4 * em &&
    p.area <= 0.22 * em * em
  );
}

// Transparent balloons can show several parallel hair strands between
// letters. A single detached diagonal can still be an unregistered kana.
function penSlant(f: Field, { data, rect: r, area }: Piece, em: number) {
  const span = Math.max(r.w, r.h);
  if (Math.min(r.w, r.h) < 3 || area > 1.8 * span) return;
  if (span < Math.max(7, 0.25 * em)) return;
  const dx = data.indexOf(1) - (data.lastIndexOf(1) % r.w);
  if (Math.abs(dx) < 0.6 * r.w) return;
  const { o, frame } = f;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    const j = (frame.y + y) * o.page.width + frame.x + x;
    if (f.print[y * frame.w + x] || o.original[4 * j + 1] < 112) return;
  }
  return dx / Math.hypot(dx, r.h - 1);
}

function patch(f: Field, p: Piece) {
  const { frame, o } = f;
  const bounds = { ...p.rect, x: p.rect.x + frame.x, y: p.rect.y + frame.y };
  const box = expandRect(bounds, o.page.width, o.page.height, 2);
  if (
    box.x < frame.x ||
    box.y < frame.y ||
    box.x + box.w > frame.x + frame.w ||
    box.y + box.h > frame.y + frame.h
  )
    return;
  const data = new Uint8Array(box.w * box.h);
  const seed = new Uint8Array(data.length);
  mergeMaskIntoPage(
    seed,
    box.w,
    { ...bounds, x: bounds.x - box.x, y: bounds.y - box.y },
    p.data,
  );
  const distance = printMaskGrid(box.w, box.h).distance(seed);
  for (let i = 0; i < data.length; i++) {
    const x = box.x + (i % box.w),
      y = box.y + Math.floor(i / box.w);
    const j = (y - frame.y) * frame.w + x - frame.x;
    if (distance[i] > 2 || !f.owned[j] || f.blocked(x, y)) continue;
    if (seed[i] || !f.ink[j]) data[i] = 1;
  }
  return { bounds: box, data, spread: f.spread };
}

// Only a small island of source ink in the overlap of two erased readings
// can borrow the neighbouring partition. It must be enclosed on both sides
// by real ink removals, never by a detection or a filled rectangle alone.
function jointIsland(f: Field, peer: PixelRect, em: number) {
  const a = f.word,
    x = Math.max(a.x, peer.x),
    y = Math.max(a.y, peer.y);
  const w = Math.min(a.x + a.w, peer.x + peer.w) - x,
    h = Math.min(a.y + a.h, peer.y + peer.h) - y;
  const span = Math.min(w, h);
  if (span < 0.4 * em || span > 1.95 * em) return;
  const pieces = f.pieces.filter(({ rect: r }) =>
    pointInRect(
      { x: f.frame.x + r.x + r.w / 2, y: f.frame.y + r.y + r.h / 2 },
      { x, y, w, h },
    ),
  );
  if (!pieces.length || pieces.length > 12) return;
  const rect = pieces.map((p) => p.rect).reduce(unionRects);
  const area = pieces.reduce((n, p) => n + p.area, 0);
  if (
    Math.max(rect.w, rect.h) > 1.28 * em ||
    Math.min(rect.w, rect.h) < 0.27 * em ||
    area < 0.08 * em * em ||
    area > 0.62 * em * em
  )
    return;
  const data = new Uint8Array(rect.w * rect.h);
  for (const p of pieces)
    mergeMaskIntoPage(
      data,
      rect.w,
      { ...p.rect, x: p.rect.x - rect.x, y: p.rect.y - rect.y },
      p.data,
    );
  return { rect, data, area };
}
function erasedNeighbours(f: Field, part: Piece, peer: Mask, em: number) {
  const { page, changed, original, result, owner } = f.o;
  const patch = {
    ...part.rect,
    x: f.frame.x + part.rect.x,
    y: f.frame.y + part.rect.y,
  };
  const box = expandRect(patch, page.width, page.height, Math.ceil(0.74 * em));
  const proof = tryMarkPartition(f.o, peer, patch, part.data, box);
  if (proof)
    return (
      proof.retained > 0.7 * part.area &&
      proof.neighbours >= Math.max(8, em * em * 0.033)
    );
  if (!splitInk(f, part, peer)) return false;
  let own = 0,
    adjacent = 0;
  for (let i = 0; i < box.w * box.h; i++) {
    const x = box.x + (i % box.w),
      y = box.y + Math.floor(i / box.w),
      k = y * page.width + x;
    if (!changed[k] || original[k * 4 + 1] >= 144 || result[k * 4 + 1] <= 225)
      continue;
    const from = readWindowMaskPixel(owner, x, y),
      to = readWindowMaskPixel(peer, x, y);
    if (from && !to) own++;
    if (to && !from) adjacent++;
  }
  return Math.min(own, adjacent) >= Math.max(8, em * em * 0.033);
}

function splitInk(f: Field, p: Piece, peer: Mask) {
  let active = 0,
    own = 0,
    adjacent = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const x = f.frame.x + p.rect.x + (i % p.rect.w),
      y = f.frame.y + p.rect.y + Math.floor(i / p.rect.w);
    if (f.o.result[(y * f.o.page.width + x) * 4 + 1] < 175) active++;
    if (readWindowMaskPixel(f.o.owner, x, y)) own++;
    else if (readWindowMaskPixel(peer, x, y)) adjacent++;
  }
  return active > 0.7 * p.area && own >= 3 && adjacent >= 3;
}
function joinedPatch(f: Field, em: number) {
  for (const peer of f.peers) {
    if (!peer.owner) continue;
    const part = jointIsland(f, peer.box, em);
    if (!part || !erasedNeighbours(f, part, peer.owner, em)) continue;
    const owned = projectWindowMask(peer.owner, f.frame);
    for (let i = 0; i < owned.length; i++) owned[i] |= f.owned[i];
    const both = {
      ...f,
      owned,
      blocked: exclusions(
        f.o,
        f.peers.filter((p) => p !== peer),
      ),
    };
    const signal = pixels(both, part);
    if (signal && signal.near <= 0.55 * em && signal.erased <= 0.65 * em)
      return patch(both, part);
  }
}

function retainedInk(o: Input, word: PixelRect) {
  let left = 0;
  const b = expandRect(word, o.page.width, o.page.height, 3);
  const native = tryRetainedMarks(o, b);
  if (native !== undefined) return native;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const i = (y * o.page.width + x) * 4 + 1;
      if (o.result[i] < 175 && o.original[i] < 202 && ++left >= 3) return true;
    }
  return false;
}

export function findDialogueMarks(o: Input) {
  const word = sourceBox(o.block, o.page);
  const em = Math.min(60, o.block.sourceFontFacePx ?? 0);
  if (em < 10 || word.w * word.h > 180_000 || !retainedInk(o, word)) return [];
  const pad = Math.ceil(0.6 * em);
  const frame = expandRect(word, o.page.width, o.page.height, pad);
  const f = field(o, word, frame, em);
  if (!f) return [];
  const join = joinedPatch(f, em);
  const marks = f.pieces.filter((p) => candidate(f, p, em));
  const delta = marks.reduce((n, p) => n + p.area, 0);
  if (marks.length > 18 || delta > 0.32 * f.cleared) return [];
  const slants = marks.length > 1 ? marks.map((p) => penSlant(f, p, em)) : [];
  const lettering = marks.filter((_, i) => {
    const a = slants[i];
    return !a || !slants.some((b, j) => b && j !== i && Math.abs(a - b) < 0.2);
  });
  const patches = lettering.map((p) => patch(f, p)).filter((p) => !!p);
  if (join) patches.push(join);
  return patches;
}
