import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { intersectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
  trimWindowMask,
  unionWindowMasks,
} from "./koharuTypographyMask";
import { neutralCrop } from "./neutralBitmap";
import type { FluxPlan } from "./qwenSelectedPlan";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { canMeasurePaper, type PaperSelection } from "./qwenAutomaticDialogue";
import type { MeasuredPaperPatch } from "./qwenPaperGradient";
import {
  protectUnselectedFluxPlan,
  sharedTypographyOwnership,
} from "./patternBlockEligibility";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import { visitMaskComponents } from "./rasterMasks";
import { completeOutlineColumn } from "./workflowPrintOutline";
import { measurePrintSurface } from "./workflowPrintSurface";
import {
  closedRails,
  rimInk,
  isPanelRule,
  type PrintField,
} from "./workflowPrintDetail";

type Word = TranslationBlock;

function originalShape(b: Word) {
  return (
    !b.generatedLettering &&
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.curveLayout
  );
}

function eligible(o: PaperSelection, b: Word) {
  return (
    o.measureIdeogramOutline &&
    o.conditionOnTypography &&
    !o.blockId &&
    o.workflowPrintBlockIds?.includes(b.id) &&
    canMeasurePaper(o, b) &&
    !o.sourceEraseConstraintsByBlock?.[b.id]?.outlinedReading &&
    originalShape(b)
  );
}

// Only use the text instance that agrees with the original area. A single
// prepass can return a second, tighter onomatopoeia mask for a handwritten word.
function detectedInk(o: PaperSelection, r: Rect, bounds: Rect) {
  const s = o.typographySegmentation;
  if (!s || s.imageWidth !== o.width || s.imageHeight !== o.height) return;
  const mark = new Uint8Array(bounds.w * bounds.h);
  for (const d of s.detections) {
    if (d.label !== "text" && d.label !== "onomatopoeia") continue;
    const [x, y, right, bottom] = d.box;
    const overlap =
      Math.max(0, Math.min(right, r.x + r.w) - Math.max(x, r.x)) *
      Math.max(0, Math.min(bottom, r.y + r.h) - Math.max(y, r.y));
    if (
      overlap < 0.24 * r.w * r.h ||
      overlap < 0.56 * (right - x) * (bottom - y) ||
      d.score < 0.2
    )
      continue;
    const mask = nativeKoharuTextInstance(d, o, d.label);
    if (mask) registerInk(mask, bounds, mark);
  }
  return mark.some(Boolean) ? mark : undefined;
}
function registerInk(m: InpaintingWindowMask, r: Rect, mark: Uint8Array) {
  for (let i = 0; i < mark.length; i++) {
    if (readWindowMaskPixel(m, r.x + (i % r.w), r.y + Math.floor(i / r.w)))
      mark[i] = 1;
  }
}

function printBounds(o: PaperSelection, b: Word, word: Rect) {
  const em = Math.max(
    10,
    Math.min(
      Math.round(b.sourceFontFacePx || Math.min(word.w, word.h)),
      Math.min(word.w, word.h) * 1.2,
    ),
  );
  const bounds = expandRect(
    word,
    o.width,
    o.height,
    Math.round(Math.min(96, em * 0.64 + 5)),
  );
  // A leading hollow glyph may sit above the detected balloon. The extra
  // strip is for measurement only, never a rectangular erasure.
  if (
    word.h > word.w &&
    em >= 14 &&
    em <= 64 &&
    b.bubbleLayout?.origin === "detected"
  ) {
    const top = Math.max(0, word.y - Math.ceil(em * 1.8));
    bounds.h += bounds.y - top;
    bounds.y = top;
  }
  return { bounds, em };
}

function surface(
  o: PaperSelection,
  b: Word,
  word: Rect,
): PrintField | undefined {
  const { bounds, em } = printBounds(o, b, word);
  const { x, y, w, h } = bounds;
  if (w * h > 640000) return;
  const mark = detectedInk(o, word, bounds);
  if (!mark) return;
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  const shared =
    owner &&
    sharedTypographyOwnership(
      o,
      b,
      [...(o.sharedInpaintGroupIdsByBlock?.[b.id] ?? [])],
      owner,
    );
  const limit = shared ?? owner;
  const px = (i: number) => x + (i % w),
    py = (i: number) => y + Math.floor(i / w);
  const at = (i: number) => 4 * (py(i) * o.width + px(i));
  const inWord = (i: number) =>
    px(i) >= word.x &&
    px(i) < word.x + word.w &&
    py(i) >= word.y &&
    py(i) < word.y + word.h;
  const allowed = (i: number) =>
    !limit || Boolean(readWindowMaskPixel(limit, px(i), py(i)));
  const gray = neutralCrop(o, bounds);
  if (!gray && mark.some((_, i) => o.bitmap[at(i) + 3] !== 255)) return;
  return { o, word, em, bounds, mark, gray, at, inWord, allowed };
}

type Stock = NonNullable<ReturnType<typeof measurePrintSurface>>;
type Part = {
  area: number;
  box: Rect;
  inside: number;
  marked: number;
  owned: number;
  nearby: number;
};
function measurePiece(
  f: PrintField,
  box: Rect,
  area: number,
  runs: readonly number[],
  halo: Uint8Array,
) {
  const part = { area, box, inside: 0, marked: 0, owned: 0, nearby: 0 };
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      part.inside += Number(f.inWord(i));
      part.marked += f.mark[i];
      part.nearby += halo[i];
      part.owned += Number(f.allowed(i));
    }
  }
  return part;
}

function detached(f: PrintField, p: Part) {
  const { box: r } = p,
    { w, h } = f.bounds;
  return (
    r.x > 0 &&
    r.y > 0 &&
    r.x + r.w < w &&
    r.y + r.h < h &&
    (p.owned >= p.area * 0.88 ||
      (p.owned >= p.area * 0.8 &&
        p.marked > 0.9 * p.area &&
        p.inside === p.area))
  );
}

function supportedStroke(p: Part, em: number) {
  if (p.marked >= p.area * 0.45) return true;
  const span = Math.max(p.box.w, p.box.h);
  const dot = span <= em * 0.22 && p.area >= 0.64 * p.box.w * p.box.h;
  // A single dot or the start of a line between connected lobes may fall
  // just outside the segmented ink. Require support across the whole piece.
  return (
    p.inside === p.area &&
    p.owned === p.area &&
    p.nearby >= p.area * 0.8 &&
    p.marked > 0 &&
    (dot || (span >= em * 0.35 && p.marked >= p.area / 3))
  );
}

function belongs(f: PrintField, p: Part, stock: Stock) {
  if (!detached(f, p)) return false;
  const { box: r, area, marked, inside } = p;
  if (stock.colour) {
    // A change of ink colour can split the first character off a title.
    // Require a closed island in the same stock, never a neighbouring label.
    return inside >= 0.56 * area && r.h <= f.word.h + 4 && r.w <= f.word.w + 4;
  }
  return (
    supportedStroke(p, f.em) &&
    (inside >= area * 0.5 || marked >= area * 0.9) &&
    r.w <= f.em * 2 &&
    r.h <= f.em * (stock.rule ? 4 : 2.5)
  );
}
// A monochrome label can contain a gauge on the same line as the last
// word. Its long top and bottom rails and both ends must belong to the
// same component. A single dash or an open underline is still lettering.
function isFramedGauge(
  f: PrintField,
  box: Rect,
  runs: readonly number[],
  area: number,
) {
  const { w, h } = box;
  if (
    !f.gray ||
    w < Math.max(50, h * 4, f.word.w * 0.28) ||
    h < 8 ||
    area > w * h * 0.89 ||
    h > 0.45 * f.word.h
  )
    return false;
  return closedRails(f.bounds.w, box, runs);
}

function selectInk(f: PrintField, stock: Stock) {
  const { w, h } = f.bounds,
    ink = new Uint8Array(f.mark.length);
  const halo = grow(
    f.mark,
    w,
    h,
    Math.min(9, Math.round((stock.colour ? 0.23 : 0.16) * f.em)),
  );
  let seen = 0,
    matched = 0,
    strokes = 0;
  visitMaskComponents(
    stock.foreground,
    w,
    h,
    stock.colour ? 1 : 2,
    (runs, area, box) => {
      if (isFramedGauge(f, box, runs, area)) return;
      const part = measurePiece(f, box, area, runs, halo);
      if (!stock.colour && isPanelRule(f, box, runs, area)) return;
      // A long rule, eye or balloon edge can overlap a few detector pixels.
      // Count the full evidence of a clipped punctuation mark, but don't let
      // incidental contact with an unselected line force it into the edit.
      if (stock.colour || part.marked >= area * 0.25) seen += part.marked;
      if (!belongs(f, part, stock)) return;
      // Tiny islands can be furigana or part of a screen outside a bevel.
      if (stock.colour && !part.nearby && area < f.em * f.em * 0.06) return;
      matched += part.marked;
      if (part.marked >= 3) strokes++;
      for (let i = 0; i < runs.length; i += 2)
        ink.fill(1, runs[i], runs[i + 1]);
    },
  );
  if (
    matched < Math.max(24, (stock.colour ? 0.99 : 0.92) * seen) ||
    (!stock.colour && strokes < 3)
  )
    return;
  return ink;
}

function nearbyPeer(f: PrintField, b: Word, ink: Uint8Array) {
  const { o, bounds } = f;
  for (const peer of o.page.blocks) {
    if (peer.id === b.id) continue;
    const r = bboxToPixelRect(peer.bbox, o.page);
    if (!rectsTouchOrOverlap(bounds, r)) continue;
    const right = Math.min(r.x + r.w, bounds.x + bounds.w),
      bottom = Math.min(r.y + r.h, bounds.y + bounds.h);
    for (let y = Math.max(bounds.y, r.y); y < bottom; y++) {
      const start = (y - bounds.y) * bounds.w - bounds.x;
      const left = start + Math.max(bounds.x, r.x);
      const slice = ink.subarray(left, start + right);
      if (slice.some((v, i) => !!v && !f.mark[left + i] && !f.inWord(left + i)))
        return true;
    }
  }
  return false;
}

function registeredPatch(
  f: PrintField,
  b: Word,
  stock: Stock,
  ink: Uint8Array,
): MeasuredPaperPatch | undefined {
  const { bounds, o } = f,
    { w, h } = bounds;
  const padding = stock.colour
    ? Math.max(7, Math.min(10, Math.round(f.em * 0.22)))
    : Math.max(6, Math.min(10, Math.round(f.em * 0.16)));
  const data = grow(ink, w, h, stock.padding ?? padding);
  const other = grow(
    stock.foreground.map((v, i) => Number(!!v && !ink[i])),
    w,
    h,
    1,
  );
  let patch = stock.paint(ink, data, other);
  if (!patch && !stock.colour && !stock.padding && padding > 6)
    patch = stock.paint(ink, grow(ink, w, h, 5), other);
  if (!patch) return;
  if (!stock.colour && !stock.padding) completeOutlineColumn(f, b, ink, patch);
  if (nearbyPeer(f, b, ink)) return;
  const plan = {
    modelMask: patch,
    compositeMask: patch,
    constraint: patch,
    featherPx: 0,
  };
  protectUnselectedFluxPlan(plan, o, o.bitmap);
  const approved = plan.compositeMask.data;
  if (ink.some((v, i) => !!v && !approved[i])) return;
  return { ...patch, data: approved };
}

// A previous, verified paper patch already knows the small lettering.
// Keep that exact coverage while reserving the frame and its interior.
function reserveGauge(f: PrintField, previous: MeasuredPaperPatch) {
  if (!f.gray || f.word.w < 1.6 * f.word.h) return;
  const { bounds: b } = previous;
  const dark = f.gray.map((v) => Number(v < 150));
  let data: Uint8Array | undefined;
  visitMaskComponents(dark, f.bounds.w, f.bounds.h, 2, (runs, area, box) => {
    if (!isFramedGauge(f, box, runs, area)) return;
    const x = box.x + f.bounds.x - b.x,
      y = box.y + f.bounds.y - b.y;
    if (x < 1 || y < 1 || x + box.w >= b.w || y + box.h >= b.h) return;
    data ??= previous.data.slice();
    for (let i = y - 1; i <= y + box.h; i++)
      data.fill(0, i * b.w + x - 1, i * b.w + x + box.w + 1);
  });
  if (data?.some(Boolean)) return { ...previous, data };
}

function mayRefinePaper(o: PaperSelection, b: Word, word: Rect) {
  return word.w >= 1.6 * word.h || !o.sourceEraseConstraintsByBlock?.[b.id];
}

/** A dialogue may touch a hairline, status bar or another balloon. Erase
 * confirmed components on a measured background, leaving the artwork intact. */
export function measureWorkflowPrint(
  o: PaperSelection,
  b: Word,
  word: Rect,
  previous?: MeasuredPaperPatch,
) {
  if (!eligible(o, b)) return;
  if (previous && !mayRefinePaper(o, b, word)) return;
  const f = surface(o, b, word);
  if (!f) return;
  if (previous && f.gray) return reserveGauge(f, previous);
  const stock = measurePrintSurface(f);
  if (!stock || (previous && !stock.colour)) return;
  const ink = stock.registered ?? selectInk(f, stock);
  if (ink) return registeredPatch(f, b, stock, ink);
}

function clippedStrokes(f: PrintField, b: Word, core: InpaintingWindowMask) {
  const { bounds, o } = f;
  const peers = o.page.blocks
    .filter((p) => p.id !== b.id)
    .map((p) =>
      expandRect(bboxToPixelRect(p.bbox, o.page), o.width, o.height, 1),
    )
    .filter((r) => rectsTouchOrOverlap(r, bounds));
  const strokes = rimInk(
    f,
    (x, y) => peers.some((r) => pointInRect({ x, y }, r)),
    (x, y) => Boolean(readWindowMaskPixel(core, x, y)),
  );
  if (!strokes) return;
  const edge = trimWindowMask({ bounds, data: strokes.data });
  const merged = unionWindowMasks(core, edge);
  const composite = strokes.limit
    ? intersectWindowMask(merged, { bounds, data: strokes.limit })
    : merged;
  return { edge, composite };
}

// Lettering printed across a balloon rim can be split by the layout mask,
// even when both text detectors see it. Extend only along observed strokes
// before the normal peer protection pass. Never add the whole OCR rectangle.
export function completeWorkflowRim(
  o: PaperSelection,
  b: Word,
  r: Rect,
  plan: FluxPlan,
) {
  if (
    !plan.speechBubble ||
    !plan.usesTypographySegmentation ||
    r.h < 1.25 * r.w ||
    b.bubbleLayout?.origin !== "detected" ||
    !eligible(o, b) ||
    !o.sourceEraseConstraintsByBlock?.[b.id]
  )
    return;
  const f = surface(o, b, r);
  const strokes = f && clippedStrokes(f, b, plan.compositeMask);
  if (!strokes) return;
  plan.compositeMask = strokes.composite;
  plan.constraint = plan.constraint
    ? unionWindowMasks(plan.constraint, strokes.edge)
    : plan.compositeMask;
  plan.modelMask = { ...plan.modelMask, ideogramPrint: "balloon" };
}
