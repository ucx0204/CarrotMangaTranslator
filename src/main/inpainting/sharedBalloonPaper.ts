import type { TranslationBlock } from "../../shared/textTypes";
import { bboxOverlapRatio } from "../../shared/geometry";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import {
  automaticDialogueSelection,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { contourArc, contourEnds, type Endpoint } from "./dialogueContourTrace";
import {
  measureCrossingDialogue,
  registeredReading,
  sharedPrintMargin,
} from "./crossingDialogueInk";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import { distanceToMask } from "./pageMaskComposite";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { paperColor } from "./flatDialoguePaper";

type Input = PaperSelection & { hasProtectedMask?: boolean };
type Arc = NonNullable<ReturnType<typeof contourArc>>;

function originalPage(page: Input["page"]) {
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !page.erasedWorkflowRegions
  );
}

function fresh(o: Input) {
  const { page } = o;
  return (
    !!o.workflowDialogueRunId &&
    o.mode === "flux-region" &&
    !o.blockId &&
    !o.hasProtectedMask &&
    !o.excludedBlockIds?.length &&
    o.blockIds?.length === page.blocks.length &&
    originalPage(page) &&
    automaticDialogueSelection(page, o)
  );
}

function selected(o: Input, id: string) {
  return (
    o.bubbleLayoutConstraintBlockIds?.includes(id) && o.blockIds?.includes(id)
  );
}

function automatic(o: Input, b: TranslationBlock) {
  return (
    b.textRole === "ordinary" &&
    b.bubbleLayout?.origin === "detected" &&
    !!b.translatedText.trim() &&
    !b.inpaintExcluded &&
    !b.imageGenerationBlocked &&
    !b.rotationDeg &&
    !b.curveLayout &&
    !b.generatedLettering &&
    selected(o, b.id)
  );
}

function overlapsEffect(o: Input, word: Rect) {
  const review = o.page.soundEffectReview;
  return (
    review?.regions.some((r) =>
      rectsTouchOrOverlap(bboxToPixelRect(r.bbox, o.page), word),
    ) ||
    review?.manualRegions?.length ||
    review?.resolvedRegions?.length ||
    review?.regionOverrides?.length
  );
}

function neighbours(
  o: Input,
  block: TranslationBlock,
  word: Rect,
  groups: readonly string[],
) {
  const peers: Rect[] = [];
  const shared = new Map<Rect, Mask>();
  for (const b of o.page.blocks) {
    if (b.id === block.id) continue;
    const rect = sourceBox(b, o.page);
    peers.push(rect);
    if (!rectsTouchOrOverlap(rect, word)) continue;
    const owner = o.sourceEraseConstraintsByBlock?.[b.id];
    const ids = o.sharedInpaintGroupIdsByBlock?.[b.id];
    if (!owner || !automatic(o, b) || !ids?.some((id) => groups.includes(id)))
      return;
    shared.set(rect, owner);
  }
  if (shared.size) return { peers, shared };
}

function evidence(
  o: Input,
  b: TranslationBlock,
  word: Rect,
  owner: Mask,
  peers: Rect[],
  shared: Map<Rect, Mask>,
) {
  const s = o.typographySegmentation;
  if (!s || overlapsEffect(o, word)) return;
  const input = {
    page: o.page,
    word,
    reading: b.sourceText,
    owner,
    bitmap: o.bitmap,
    peers,
  };
  const reading = registeredReading(input, s);
  if (!reading) return;
  const mark = owner.outlinedReading ?? measureCrossingDialogue(input, s);
  if (!mark || mark.data.length > 90000) return;
  const margin = sharedPrintMargin(s, input, shared);
  if (!margin) return;
  // The detector reports the selected neighbour a second time, with
  // fractional bounds. Its actual pixels are tested by sharedPrintMargin.
  const extra = reading.peers
    .slice(peers.length)
    .filter(
      (box) =>
        ![...shared.keys()].some(
          (p) =>
            bboxOverlapRatio(box, p) > 0.95 &&
            Math.min(p.w * p.h, box.w * box.h) >
              0.85 * Math.max(p.w * p.h, box.w * box.h),
        ),
    );
  return { o, word, owner, mark, print: reading.print, peers, margin, extra };
}
type Proof = NonNullable<ReturnType<typeof evidence>>;

// Reconsider only the antialiased last column of a selected glyph. Both
// native prints and both partitions must agree that the other side is empty.
function jointTip(f: Proof, x: number, y: number, gray: number) {
  if (gray < 90 || !read(f.owner, x, y)) return false;
  const peer = f.peers.filter((r) => pointInRect({ x, y }, r));
  if (peer.length !== 1 || !f.margin(peer[0], x, y)) return false;
  return [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ].some(([dx, dy]) => {
    const i = x + dx + (y + dy) * f.o.width;
    return read(f.mark, x + dx, y + dy) && f.o.bitmap[4 * i + 1] < 130;
  });
}

function permitted(
  f: Proof,
  x: number,
  y: number,
  gray: number,
  owned: boolean,
) {
  if (
    !pointInRect({ x, y }, f.word) ||
    f.extra.some((r) => pointInRect({ x, y }, r))
  )
    return false;
  if (!owned) return gray < 228 && jointTip(f, x, y, gray);
  return !f.peers.some((r) => pointInRect({ x, y }, r));
}

function validPaper(
  missed: number,
  ink: number,
  letter: number,
  white: number,
  ring: number,
) {
  return (
    !missed &&
    ink >= 92 &&
    letter >= 0.72 * ink &&
    white >= Math.max(64, 0.9 * ring)
  );
}

function measurePaper(f: Proof) {
  const { mark, print, o } = f,
    r = mark.bounds;
  const data = new Uint8Array(mark.data.length);
  const near = distanceToMask(mark.data, r.w, r.h);
  const registered = distanceToMask(projectWindowMask(print, r), r.w, r.h);
  let ring = 0,
    white = 0,
    ink = 0,
    letter = 0,
    missed = 0;
  for (let i = 0; i < data.length; i++) {
    if (near[i] > 3) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    const gray = o.bitmap[4 * (x + y * o.width) + 1];
    const selected = !!mark.data[i];
    if (!permitted(f, x, y, gray, selected)) {
      if (selected && gray < 175) missed++;
      if (!selected && pointInRect({ x, y }, f.word)) {
        ring++;
        white += Number(gray >= 236);
      }
      continue;
    }
    data[i] = 1;
    if (gray < 145) {
      if (registered[i] > 4) return;
      ink++;
      letter += read(print, x, y);
    }
  }
  if (validPaper(missed, ink, letter, white, ring)) return { data, near };
}

function candidate(p: Endpoint, vertical: boolean, mark: Mask) {
  return (
    p.length >= 9 &&
    p.shade < 56 &&
    p.width >= 1.2 &&
    p.width <= 3.2 &&
    p.noise < 0.15 &&
    Math.abs(vertical ? p.dy : p.dx) > 0.36 &&
    !read(mark, Math.round(p.x), Math.round(p.y))
  );
}

function coversPrint(f: Proof, arc: Arc, near: Float32Array) {
  let crossed = 0,
    ink = 0;
  const r = f.mark.bounds;
  for (const p of arc.points) {
    const x = Math.round(p.x),
      y = Math.round(p.y);
    if (!pointInRect({ x, y }, r) || near[(y - r.y) * r.w + x - r.x] > 3)
      return false;
    if (f.peers.some((b) => pointInRect({ x, y }, b))) return false;
    crossed += read(f.mark, x, y);
    ink += read(f.print, x, y);
  }
  return crossed >= 0.58 * arc.points.length && ink >= 0.12 * arc.points.length;
}

function banks(arc: Arc, balloon: Mask, d: number) {
  let support = 0;
  for (const { x, y } of arc.points) {
    const inside = (k: number) =>
      read(balloon, Math.round(x - arc.dy * k), Math.round(y + arc.dx * k));
    support += inside(d) - inside(-d);
  }
  return Math.abs(support) >= 0.83 * arc.points.length;
}

function verifiedArc(
  f: Proof,
  p: Endpoint,
  q: Endpoint,
  balloon: Mask,
  near: Float32Array,
  em: number,
) {
  const w = f.word,
    vertical = w.h > w.w;
  const a = vertical ? p.y : p.x,
    b = vertical ? q.y : q.x,
    d = Math.hypot(q.x - p.x, q.y - p.y);
  if (
    b - a < 0.36 * Math.max(w.w, w.h) ||
    d > 6 * em ||
    d < 2 * em ||
    Math.min(p.width, q.width) < 0.8 * Math.max(p.width, q.width)
  )
    return;
  const arc = contourArc(p, q, d);
  if (
    arc &&
    coversPrint(f, arc, near) &&
    banks(arc, balloon, Math.min(34, 1.25 * em))
  )
    return arc;
}

function uniqueArc(f: Proof, near: Float32Array, balloon: Mask, em: number) {
  const { o, word, mark } = f;
  const tips = contourEnds(o.bitmap, o.page, word, em).filter((p) =>
    candidate(p, word.h > word.w, mark),
  );
  if (tips.length < 2 || tips.length > 14) return;
  let best;
  for (const p of tips)
    for (const q of tips) {
      const arc = verifiedArc(f, p, q, balloon, near, em);
      if (!arc) continue;
      if (best) return;
      best = arc;
    }
  return best;
}

export function freshAutomaticReading(
  o: Input,
  b: TranslationBlock,
  word: Rect,
) {
  return fresh(o) && automatic(o, b) && !overlapsEffect(o, word);
}

export function freshBalloon(o: Input, b: TranslationBlock, word: Rect) {
  if (freshAutomaticReading(o, b, word)) return verifiedBalloon(o, word);
}

function verifiedBalloon(o: Input, word: Rect) {
  const hits = o.typographySegmentation?.detections.filter(
    ({ label, score, box: [x, y, r, b] }) =>
      label === "bubble" &&
      score >= 0.58 &&
      (r - x) * (b - y) < 550000 &&
      bboxOverlapRatio(word, { x, y, w: r - x, h: b - y }) > 0.75,
  );
  if (hits?.length === 1)
    return nativeKoharuTextInstance(hits[0], o.page, "bubble");
}

// A short white knockout may separate two adjacent pieces of the same
// stroke. Only bridge white pixels next to registered ink, inside this
// original reading. Never widen a crossing onto neighbouring art.
function extendLine(f: Proof, arc: Arc, near: Float32Array, data: Uint8Array) {
  const { o, word, mark } = f,
    r = mark.bounds;
  for (const p of arc.points) {
    const cx = Math.round(p.x),
      cy = Math.round(p.y);
    for (let j = 0; j < 25; j++) {
      const x = cx + (j % 5) - 2,
        y = cy + Math.floor(j / 5) - 2;
      if (!pointInRect({ x, y }, word) || !pointInRect({ x, y }, r)) continue;
      const i = (y - r.y) * r.w + x - r.x;
      if (data[i] || near[i] > 3 || Math.hypot(p.x - x, p.y - y) > 1.8)
        continue;
      const gray = o.bitmap[4 * (y * o.width + x) + 1];
      if (gray >= 225 && permitted(f, x, y, gray, true)) data[i] = 1;
    }
  }
}

function measureJoin(f: Proof, em: number) {
  const { o, word, mark } = f;
  const color = paperColor({
    original: o.bitmap,
    stride: o.width,
    bounds: word,
    word,
    maxChroma: 0,
  });
  if (!color?.every((g) => g === 255)) return;
  const paper = measurePaper(f);
  if (!paper) return;
  const balloon = verifiedBalloon(o, word);
  if (!balloon) return;
  const arc = uniqueArc(f, paper.near, balloon, em);
  if (!arc) return;
  extendLine(f, arc, paper.near, paper.data);
  return {
    field: { o, word: mark.bounds, vertical: word.h > word.w, balloon, em },
    edge: { arc, low: color[0], high: color[0] },
    data: paper.data,
  };
}

function alongReading(word: Rect, em?: number): em is number {
  return (
    !!em &&
    em >= 12 &&
    em <= 48 &&
    Math.max(word.w, word.h) >= 1.3 * Math.min(word.w, word.h)
  );
}

/** A new ordinary translation can place the end of one reading across
 * a neighbouring balloon. Draw a measured white-paper patch only for a
 * unique pen arc with pixel support throughout the interruption. */
export function sharedBalloonPaper(o: Input, b: TranslationBlock) {
  const groups = o.sharedInpaintGroupIdsByBlock?.[b.id];
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!groups?.length || !owner || !fresh(o) || !automatic(o, b)) return;
  const em = b.sourceFontFacePx;
  const word = sourceBox(b, o.page);
  if (!alongReading(word, em)) return;
  const pair = neighbours(o, b, word, groups);
  if (!pair) return;
  const proof = evidence(o, b, word, owner, pair.peers, pair.shared);
  if (proof) return measureJoin(proof, em);
}
