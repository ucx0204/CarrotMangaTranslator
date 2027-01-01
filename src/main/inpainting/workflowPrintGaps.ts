import type { TranslationBlock } from "../../shared/textTypes";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { MeasuredPaperPatch } from "./inpaintingEngine";
import { trimWindowMask, unionWindowMasks } from "./koharuTypographyMask";
import { expandRect, mergeMaskIntoPage, pointInRect } from "./maskGeometry";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import { verifiedIdeogramPrint } from "./qwenAutomaticDialogue";
import type { FluxPlan } from "./qwenSelectedPlan";
import { maskComponents } from "./rasterMasks";
import { printedStop } from "./workflowPrintComponents";
import { nearbyPeer, type PrintField } from "./workflowPrintDetail";
import { solidWhite } from "./workflowPrintKeyline";

type Piece = ReturnType<typeof maskComponents>[number];
type Field = PrintField & { gray: Uint8Array };

type AsideField = Pick<PrintField, "em" | "word" | "bounds"> & {
  gray: Uint8Array;
  print: Uint8Array;
  peers: Uint8Array;
};

function coveredHead(f: AsideField, data: Uint8Array, head: Piece) {
  const { rect: r } = head;
  let hits = 0;
  for (let j = 0; j < head.data.length; j++) {
    if (!head.data[j]) continue;
    const i = (r.y + Math.floor(j / r.w)) * f.bounds.w + r.x + (j % r.w);
    if (!data[i] || f.peers[i]) return false;
    hits += f.print[i];
  }
  return hits * 2 >= head.area;
}

function isolatedDot(f: AsideField, data: Uint8Array, r: Piece["rect"]) {
  const { w, h } = f.bounds;
  const rim = expandRect(r, w, h, Math.max(3, Math.round(f.em / 5)));
  for (let y = rim.y; y < rim.y + rim.h; y++)
    for (let x = rim.x; x < rim.x + rim.w; x++) {
      const i = y * w + x;
      if (f.peers[i]) return false;
      const inside = pointInRect({ x, y }, r);
      if (inside ? data[i] : !data[i] && f.gray[i] < 235) return false;
    }
  return true;
}

// A small stop at the foot of a shared aside can fall entirely outside
// both masks. Require the registered, already erased head and clear white
// stock around one isolated dot. All coordinates here are crop-local.
export function completeAsideStop(
  f: AsideField,
  b: TranslationBlock,
  patch: MeasuredPaperPatch,
) {
  const stop = b.sourceText.normalize("NFKC").trim().at(-1);
  if ((stop !== "?" && stop !== "!") || !solidWhite(patch)) return false;
  const {
    word,
    em,
    bounds: { w, h },
    gray,
  } = f;
  const bottom = word.y + word.h;
  const parts = maskComponents(
    gray.map((v) => Number(v < 191)),
    w,
    h,
    3,
  ).filter(
    ({ rect: r }) =>
      r.y >= bottom - 2 * em &&
      r.y + r.h <= bottom &&
      r.x >= word.x &&
      r.x + r.w <= word.x + Math.min(word.w, 1.9 * em),
  );
  // Many distinct islands in the last two characters suggest a screen.
  if (parts.length > 32) return false;
  const dots = parts.filter((dot) =>
    parts.some(
      (head) =>
        printedStop(head, dot, em, bottom, stop === "?") &&
        coveredHead(f, patch.data, head),
    ),
  );
  if (dots.length !== 1 || !isolatedDot(f, patch.data, dots[0].rect))
    return false;
  const r = dots[0].rect;
  for (let y = r.y; y < r.y + r.h; y++)
    patch.data.fill(1, y * w + r.x, y * w + r.x + r.w);
  return true;
}

function describe(f: Field, p: Piece, coverage: Uint8Array) {
  const { rect: r, area, data } = p;
  const {
    bounds: { w, h },
    em,
  } = f;
  if (
    Math.max(r.w, r.h) > em * 1.35 ||
    area < 0.08 * r.w * r.h ||
    Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) < 1
  )
    return;
  let inside = 0,
    registered = 0,
    dark = 0,
    covered = 0,
    clipped = 0;
  for (let j = 0; j < data.length; j++) {
    if (!data[j]) continue;
    const i = (r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w);
    inside += Number(f.inWord(i));
    dark += Number(f.gray[i] < 125);
    registered += f.mark[i];
    covered += coverage[i];
    clipped += Number(!f.allowed(i));
  }
  if (inside < 0.35 * area || dark < 0.1 * area) return;
  return {
    ...p,
    x: r.x + r.w / 2,
    y: r.y + r.h / 2,
    registered,
    covered,
    clipped,
    inside,
  };
}
type Stroke = NonNullable<ReturnType<typeof describe>>;

// The original OCR box may straddle the contour, leaving only part of a
// line inside the balloon. A sequence of disconnected, registered strokes
// must extend well beyond the clipped side before accepting weaker radicals.
function crossing(f: Field, strokes: Stroke[]) {
  const known = strokes.filter((s) => s.registered >= 0.55 * s.area);
  const missing = known.filter(
    (s) => s.covered < s.area * 0.5 && s.clipped > s.area * 0.5,
  );
  if (known.length < 4 || missing.length < 3) return;
  const heights = missing.map((s) => s.y);
  if (Math.max(...heights) - Math.min(...heights) < 1.4 * f.em) return;
  return strokes.filter(
    (s) =>
      s.registered &&
      known.some(
        (k) =>
          Math.abs(s.y - k.y) <= 0.75 * f.em &&
          Math.abs(s.x - k.x) <= 0.85 * f.em,
      ),
  );
}

// A second, shorter column sometimes has just one recognised character.
// Recover only a pair along that same baseline, with a matching line pitch.
function aligned(a: Stroke, b: Stroke, em: number) {
  const dy = b.y - a.y;
  return dy > 0.55 * em && dy < 1.35 * em && Math.abs(b.x - a.x) < 0.5 * em;
}

function shortColumn(f: Field, strokes: Stroke[]) {
  const { em, word } = f;
  if (
    word.w < 1.6 * em ||
    strokes.filter((s) => s.registered > s.area / 2).length < 3
  )
    return;
  const letters = strokes.filter(
    (s) =>
      s.rect.w > 0.35 * em && s.rect.h > 0.4 * em && s.area > 0.08 * em * em,
  );
  const missed = letters.filter(
    (s) => !s.registered && s.covered < s.area * 0.4,
  );
  const anchors = letters.filter(
    (s) => s.covered >= s.area * 0.9 && s.registered,
  );
  for (const a of missed) {
    for (const b of missed) {
      if (!aligned(a, b, em)) continue;
      if (anchors.some((k) => aligned(k, a, em) || aligned(b, k, em)))
        return [a, b];
    }
  }
}

function printStrokes(f: Field, coverage: Uint8Array, minimum: number) {
  const { w, h } = f.bounds;
  const pieces = maskComponents(
    f.gray.map((v) => Number(v < 180)),
    w,
    h,
    minimum,
  );
  if (pieces.length > 256) return;
  const strokes: Stroke[] = [];
  for (const piece of pieces) {
    const s = describe(f, piece, coverage);
    if (s) strokes.push(s);
  }
  return strokes;
}

function missingInk(f: Field, plan: FluxPlan) {
  const { w, h } = f.bounds;
  const coverage = projectWindowMask(plan.compositeMask, f.bounds);
  const strokes = printStrokes(f, coverage, 5);
  if (!strokes) return;
  const line = plan.speechBubble
    ? crossing(f, strokes)
    : shortColumn(f, strokes);
  if (!line?.length) return;
  const ink = new Uint8Array(w * h);
  for (const s of line) mergeMaskIntoPage(ink, w, s.rect, s.data);
  return ink;
}

// The detector sometimes catches only one of two small parallel marks.
// Require the other half to be registered and already on the same stock.
function pairedMark(s: Stroke, k: Stroke, em: number, stops: boolean) {
  const dx = Math.abs(k.x - s.x),
    dy = Math.abs(k.y - s.y);
  if (s.registered >= 0.25 * s.area) return dx < 0.65 * em && dy < 0.85 * em;
  if (stops && Math.max(s.rect.w, s.rect.h, k.rect.w, k.rect.h) <= 0.2 * em)
    return dy <= 1 && dx < 0.55 * em;
  return (
    s.rect.w > s.rect.h &&
    k.rect.w > k.rect.h &&
    dx < 0.2 * em &&
    dy < 0.5 * em &&
    Math.abs(s.rect.w - k.rect.w) <= 2
  );
}

function detachedMarks(f: Field, data: Uint8Array, stops: boolean) {
  const {
    gray,
    em,
    bounds: { w, h },
  } = f;
  if (!gray.some((v, i) => v < 150 && !data[i] && f.inWord(i))) return;
  const parts = printStrokes(f, data, 3);
  if (!parts) return;
  const known = parts.filter(
    (s) => s.covered === s.area && s.registered >= s.area * 0.5,
  );
  if (known.length < 3) return;
  const extra = parts.filter(
    (s) =>
      s.inside === s.area &&
      s.covered < s.area * 0.2 &&
      Math.max(s.rect.w, s.rect.h) <= em * 0.55 &&
      s.area < 0.1 * em * em &&
      known.some((k) => pairedMark(s, k, em, stops)),
  );
  if (!extra.length || extra.length > 4) return;
  const ink = new Uint8Array(w * h);
  for (const s of extra) mergeMaskIntoPage(ink, w, s.rect, s.data);
  const edge = grow(ink, w, h, 2);
  if (edge.some((v, i) => v && !ink[i] && !data[i] && gray[i] < 150)) return;
  return edge;
}

export function completePaperGaps(
  f: PrintField,
  b: TranslationBlock,
  patch: MeasuredPaperPatch,
) {
  const { o, gray } = f;
  if (
    !gray ||
    f.em > 26 ||
    o.sourceEraseConstraintsByBlock?.[b.id] ||
    b.sourceDirection !== "vertical" ||
    !verifiedIdeogramPrint(o, b) ||
    !solidWhite(patch)
  )
    return;
  const edge = detachedMarks(
    { ...f, gray },
    patch.data,
    /[!?]{2}$/u.test(b.sourceText.normalize("NFKC").trim()),
  );
  if (!edge || nearbyPeer(f, b.id, edge)) return;
  for (let i = 0; i < edge.length; i++) if (edge[i]) patch.data[i] = 1;
}

function originalColumn(f: PrintField, b: TranslationBlock, plan: FluxPlan) {
  return (
    f.em >= 14 &&
    f.em <= 56 &&
    b.sourceDirection === "vertical" &&
    b.bboxSpace === "normalized_1000" &&
    /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(b.sourceText) &&
    !plan.isolatedTitleStock &&
    !plan.soundReading &&
    !plan.modelMask.ideogramPrint &&
    verifiedIdeogramPrint(f.o, b)
  );
}

export function completePrintGaps(
  f: PrintField,
  b: TranslationBlock,
  plan: FluxPlan,
) {
  const { gray, em, bounds } = f;
  if (!gray || !originalColumn(f, b, plan)) return;
  const ink = missingInk({ ...f, gray }, plan);
  if (!ink) return;
  const expand = (radius: number) => grow(ink, bounds.w, bounds.h, radius);
  // A crossing needs room to reconnect the line hidden under the keyline.
  const data = expand(plan.speechBubble ? Math.min(10, Math.round(em / 3)) : 3);
  if (nearbyPeer(f, b.id, data)) return;
  const extra = trimWindowMask({ bounds, data });
  const core = trimWindowMask({ bounds, data: expand(1) });
  plan.modelMask = {
    ...plan.modelMask,
    ...unionWindowMasks(plan.modelMask, core),
  };
  plan.compositeMask = {
    ...plan.compositeMask,
    ...unionWindowMasks(plan.compositeMask, extra),
  };
  if (plan.constraint)
    plan.constraint = {
      ...plan.constraint,
      ...unionWindowMasks(plan.constraint, extra),
    };
}
