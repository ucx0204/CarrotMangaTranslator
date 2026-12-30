import type { TranslationBlock } from "../../shared/textTypes";
import { rectsTouchOrOverlap, type PixelRect as Rect } from "./maskGeometry";
import type { measureBalloonEdgeReading } from "./qwenBalloonEdgeReading";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { FluxPlan } from "./qwenSelectedPlan";

// A padded OCR box can contain both rails of a rectangular caption. Confirm
// a continuous dark rule with a white gap on its inside, not a row of text.
function hasRail(
  o: PaperSelection,
  p: number,
  step: number,
  size: number,
  gap: number,
) {
  let dark = 0,
    light = 0;
  for (let i = 0; i < size; i++, p += step) {
    if (o.bitmap[4 * p + 1] < 145) dark++;
    if (o.bitmap[4 * (p + gap) + 1] >= 228) light++;
  }
  return dark >= 0.94 * size && light >= 0.9 * size;
}

function axis(o: PaperSelection, r: Rect, inner: Rect, upright: boolean) {
  const [a, span, left, extent, n] = upright
    ? [r.x, r.w, inner.x, inner.w, r.h]
    : [r.y, r.h, inner.y, inner.h, r.w];
  const right = left + extent;
  const low = left - a,
    high = a + span - right;
  if (Math.min(low, high) < 2 || low + high > 0.2 * span || n < 32) return;
  const origin = r.y * o.width + r.x;
  const along = upright ? o.width : 1,
    across = upright ? 1 : o.width;
  const marks = (start: number, dir: number, margin: number) => {
    for (let i = 1; i < margin; i++) {
      const p = origin + (start + dir * i) * across;
      if (hasRail(o, p, along, n, dir * across)) return true;
    }
    return false;
  };
  if (!marks(0, 1, low) || !marks(span - 1, -1, high)) return;
  return upright
    ? { ...r, x: left, w: inner.w }
    : { ...r, y: left, h: inner.h };
}

function containedLabel(
  o: Pick<PaperSelection, "width" | "height" | "typographySegmentation"> & {
    page: Reading["page"];
  },
  frame: Rect,
  owner: InpaintingWindowMask,
) {
  const s = o.typographySegmentation;
  if (!s || s.imageWidth !== o.width || s.imageHeight !== o.height) return;
  const labels = s.detections.filter(
    ({ box: [x, y, r, b], label }) =>
      (label === "text" || label === "onomatopoeia") &&
      x < frame.x + frame.w &&
      y < frame.y + frame.h &&
      r > frame.x &&
      b > frame.y,
  );
  if (labels.length !== 1 || labels[0].score < 0.75) return;
  const hit = nativeKoharuTextInstance(labels[0], o.page);
  if (!hit) return;
  const { bounds: t, data } = hit;
  if (t.w * t.h < 0.62 * frame.w * frame.h) return;
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    if (!readWindowMaskPixel(owner, t.x + (i % t.w), t.y + Math.floor(i / t.w)))
      return;
    count++;
  }
  return count > 0.04 * t.w * t.h;
}

/** Tighten the reading only for this last paper probe. The outer patch,
 * owner, peer exclusion and bold-ink rejection are still the normal ones. */
type Patch = InpaintingWindowMask & { pixels: Uint8Array };
export function probeCaptionRules(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  measured: Patch | undefined,
  probe: (inner: Rect) => Patch | undefined,
) {
  if (measured) return measured;
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!owner || owner.outlinedReading) return;
  if (owner.clippedReading) {
    const patch = probe(owner.clippedReading);
    if (patch && verifiedColumnPaper(o, owner.clippedReading, patch)) {
      patch.pixels.fill(255);
      return patch;
    }
    return;
  }
  if (!isolated(o, b)) return;
  const inner =
    axis(o, word, owner.bounds, true) ?? axis(o, word, owner.bounds, false);
  if (inner && containedLabel(o, word, owner)) return probe(inner);
}

export function verifiedColumnPaper(
  o: Pick<PaperSelection, "bitmap" | "width">,
  word: Rect,
  patch: Patch,
) {
  const { bounds: f, data, pixels } = patch;
  let white = 0,
    plain = 0,
    visible = 0;
  for (let y = word.y; y < word.y + word.h; y++) {
    for (let x = word.x; x < word.x + word.w; x++) {
      const i = (y - f.y) * f.w + x - f.x;
      const j = (y * o.width + x) * 4;
      if (o.bitmap[j] !== o.bitmap[j + 1] || o.bitmap[j] !== o.bitmap[j + 2])
        return false;
      if (data[i] && pixels[3 * i + 1] < 230) return false;
      if (data[i]) continue;
      visible++;
      white += Number(o.bitmap[j] >= 250);
      plain += Number(o.bitmap[j] === 255);
    }
  }
  return (
    visible >= 0.23 * word.w * word.h &&
    white >= 0.975 * visible &&
    plain >= 0.72 * visible
  );
}

type Reading = Parameters<typeof measureBalloonEdgeReading>[0];

// Measure the ORIGINAL disconnected stems crossing the OCR box. A frame
// line or a single punctuation mark cannot establish a missing text column.
function splitStem(o: Reading, x: number, em: number) {
  const { word: r, page, bitmap } = o;
  let dark = 0,
    groups = 0,
    last = -Infinity;
  for (let y = r.y; y < r.y + r.h; y++) {
    const p = 4 * (page.width * y + x) + 1;
    if (bitmap[p - 4] > 148 || bitmap[p] > 148 || bitmap[p + 4] > 148) continue;
    dark++;
    if (y - last >= 0.55 * em) {
      last = y;
      groups++;
    }
  }
  return dark >= 8 && dark < 0.44 * r.h && groups >= 3;
}

function columnScale(r: Rect, em: number) {
  return em >= 9 && em <= 75 && r.h >= 3 * em && r.w >= 1.35 * em;
}

export function clippedDialogueColumn(
  o: Reading,
  b: TranslationBlock,
  s?: KoharuTypographySegmentation,
) {
  const { word: r, page } = o;
  const em = b.sourceFontFacePx ?? 0;
  if (!s || b.inpaintExcluded || !columnScale(r, em)) return;
  if (
    !containedLabel(
      {
        page,
        width: page.width,
        height: page.height,
        typographySegmentation: s,
      },
      r,
      o.owner,
    )
  )
    return;
  const margin = Math.round(0.8 * em);
  if (r.x < margin + 2 || r.x + r.w + margin >= page.width - 2) return;
  const left = splitStem(o, r.x, em),
    right = splitStem(o, r.x + r.w - 1, em);
  if (left === right) return;
  const reading = { ...r, x: left ? r.x - margin : r.x, w: r.w + margin };
  if (!o.peers.some((p) => rectsTouchOrOverlap(reading, p))) return reading;
}

function isolated(o: PaperSelection, b: TranslationBlock) {
  return (
    b.bubbleLayout?.origin === "detected" &&
    !b.inpaintExcluded &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length
  );
}

// A neighbouring dialogue can have a soft compositing margin wider than
// the space between columns. A caption owner describes its inside only.
// Locate the outermost continuous rule, including a possible second rail.
function captionSide(
  o: PaperSelection,
  r: Rect,
  vertical: boolean,
  sign: -1 | 1,
) {
  const [start, size, limit, base, n, step, across] = vertical
    ? [r.x, r.w, o.width, (r.y + 3) * o.width, r.h - 6, o.width, 1]
    : [r.y, r.h, o.height, r.x + 3, r.w - 6, 1, o.width];
  const edge = sign < 0 ? start : start + size - 1;
  const reach = Math.min(15, Math.ceil(0.08 * size));
  let inner = false;
  let outer: number | undefined;
  for (let i = -4; i <= reach; i++) {
    const line = edge + sign * i;
    if (line < 1 || line >= limit - 1) continue;
    if (!hasRail(o, base + line * across, step, n, -3 * sign * across))
      continue;
    if (i <= 4) inner = true;
    outer = line + sign;
  }
  return inner ? outer : undefined;
}

function outsideFrame(mask: InpaintingWindowMask, r: Rect) {
  const { bounds: f } = mask;
  const x0 = Math.max(0, r.x - f.x),
    x1 = Math.min(f.w, r.x + r.w - f.x);
  if (x1 <= x0 || !rectsTouchOrOverlap(f, r)) return mask;
  const data = new Uint8Array(mask.data);
  for (let y = Math.max(0, r.y - f.y); y < Math.min(f.h, r.y + r.h - f.y); y++)
    data.fill(0, y * f.w + x0, y * f.w + x1);
  return { ...mask, data };
}

function captionFrame(o: PaperSelection, frame: Rect) {
  if (Math.min(frame.w, frame.h) < 64) return;
  const x = captionSide(o, frame, true, -1),
    y = captionSide(o, frame, false, -1),
    right = captionSide(o, frame, true, 1),
    bottom = captionSide(o, frame, false, 1);
  if (x == null || y == null || right == null || bottom == null) return;
  return { x, y, right, bottom };
}

// Padded text in a narrow caption may reach the black rules. An inner
// sample is safe only for a single native instance inside a closed frame.
// All four edges and one JPEG cell's width next to them stay untouched.
export function captionInterior(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  owner: InpaintingWindowMask,
) {
  if (!o.measureIdeogramOutline || !isolated(o, b) || owner.clippedReading)
    return;
  const r = owner.bounds;
  const x = Math.max(word.x, r.x + 8),
    y = Math.max(word.y, r.y + 8);
  const w = Math.min(word.x + word.w, r.x + r.w - 8) - x,
    h = Math.min(word.y + word.h, r.y + r.h - 8) - y;
  if (Math.min(w, h) < 96 || w * h < 32768) return;
  if (captionFrame(o, r) && containedLabel(o, word, owner))
    return { x, y, w, h };
}

function neighboringCaption(o: PaperSelection, frame: Rect, model: Rect) {
  const edges = captionFrame(o, frame);
  if (!edges) return;
  const { x, y, right, bottom } = edges;
  const r = { x, y, w: right - x + 1, h: bottom - y + 1 };
  // A caption crossing the selected source needs its own reading. Never
  // subtract an identified character to preserve a speculative rectangle.
  if (
    model.x > right ||
    model.y > bottom ||
    model.x + model.w <= x ||
    model.y + model.h <= y
  )
    return r;
}

export function protectNeighboringCaptions(
  o: PaperSelection,
  plan: Pick<FluxPlan, "modelMask" | "compositeMask" | "constraint">,
) {
  if (!plan.constraint || !o.sourceEraseConstraintsByBlock) return;
  for (const b of o.page.blocks) {
    const owner = o.sourceEraseConstraintsByBlock[b.id];
    if (
      !owner ||
      b.bubbleLayout?.origin !== "detected" ||
      !rectsTouchOrOverlap(plan.constraint.bounds, owner.bounds)
    )
      continue;
    const r = neighboringCaption(o, owner.bounds, plan.modelMask.bounds);
    if (!r) continue;
    const same: boolean = plan.constraint === plan.compositeMask;
    plan.compositeMask = outsideFrame(plan.compositeMask, r);
    plan.constraint = same
      ? plan.compositeMask
      : outsideFrame(plan.constraint, r);
  }
}
