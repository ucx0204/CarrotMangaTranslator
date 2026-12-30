import { completeCrossingWhiteMargin } from "./crossingWhiteMargin";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import type { PatternMaskContext } from "./patternMaskContext";
import { protectNeighboringCaptions } from "./framedDialoguePaper";
import {
  measuredTitleGlow,
  protectFollowingColour,
} from "./ideogramColourStock";
import { completeSharedDialoguePrint } from "./sharedDialoguePrint";
import { completeRepeatedRow } from "./repeatedDialogueRow";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { maskComponents } from "./rasterMasks";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { isTerminalKanaHook } from "./qwenTerminalKana";
import { shapeAgreement } from "./qwenRepeatedGlyphs";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { trimWindowMask, unionWindowMasks } from "./koharuTypographyMask";
import type { FluxPlan } from "./qwenSelectedPlan";

type Plan = Pick<FluxPlan, "constraint" | "compositeMask" | "modelMask">;
type Part = ReturnType<typeof maskComponents>[number] & {
  detected: number;
  covered: number;
};

function independentDialoguePrint(
  o: PaperSelection,
  block: TranslationBlock,
  plan: FluxPlan,
) {
  return (
    o.measureIdeogramOutline &&
    !o.sourceEraseConstraintsByBlock?.[block.id] &&
    !block.bubbleLayout &&
    o.selectedDialogue?.has(block.id) &&
    plan.usesTypographySegmentation &&
    !plan.speechBubble
  );
}

function printField(o: PaperSelection, frame: Rect, plan: Plan, em: number) {
  const { w, h } = frame;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const p = 4 * ((frame.y + Math.floor(i / w)) * o.width + frame.x + (i % w));
    const c = o.bitmap[p];
    if (
      c !== o.bitmap[p + 1] ||
      c !== o.bitmap[p + 2] ||
      o.bitmap[p + 3] !== 255
    )
      return;
    gray[i] = c;
  }
  const mask = projectWindowMask(plan.modelMask, frame);
  const core = projectWindowMask(plan.compositeMask, frame);
  const parts: Part[] = [];
  for (const piece of maskComponents(
    gray.map((v) => Number(v < 143)),
    w,
    h,
    6,
  )) {
    const { rect: r, area } = piece;
    if (
      area < 0.012 * em * em ||
      area < 0.1 * r.w * r.h ||
      Math.max(r.w, r.h) > 1.2 * em
    )
      continue;
    if (Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) < 4) continue;
    let detected = 0,
      covered = 0,
      tone = 0;
    piece.data.forEach((on, i) => {
      if (!on) return;
      const k = (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
      detected += mask[k];
      covered += core[k];
      tone += gray[k];
    });
    if (tone < 60 * area) parts.push({ ...piece, detected, covered });
  }
  return { frame, gray, parts, em };
}
type Field = NonNullable<ReturnType<typeof printField>>;

function rounded(p: Part, radius: number) {
  return {
    bounds: p.rect,
    data: dilateBinaryMaskDisk(p.data, p.rect.w, p.rect.h, radius),
  };
}
function pairedCorner(a: Part, b: Part, em: number) {
  const r = a.rect,
    s = b.rect;
  if (
    b.detected < 0.55 * b.area ||
    s.y - r.y < 1.4 * em ||
    Math.abs(r.x - s.x) > 0.42 * em ||
    Math.abs(r.w - s.w) > 0.24 * em ||
    Math.abs(r.h - s.h) > 0.24 * em ||
    Math.min(a.area, b.area) < 0.62 * Math.max(a.area, b.area)
  )
    return false;
  // Hand-drawn Japanese corner brackets tilt and bend. Compare the two
  // silhouettes after a half turn, allowing small changes in pen weight.
  const radius = Math.max(1, Math.round(0.05 * em));
  const left = rounded(a, radius),
    right = rounded(b, radius);
  const rotated = shapeAgreement(left, {
    bounds: right.bounds,
    data: right.data.slice().reverse(),
  });
  return rotated > 0.6 && rotated > shapeAgreement(left, right) + 0.1;
}
function leadingQuote(f: Field, word: Rect) {
  const list = f.parts.filter((p) => {
    const r = p.rect;
    return (
      !p.detected &&
      p.area > 0.07 * f.em * f.em &&
      r.y < word.y + 0.2 * f.em &&
      r.y + r.h >= word.y - 0.32 * f.em &&
      Math.abs(r.x + r.w - word.x - word.w) < 0.65 * f.em &&
      f.parts.some((q) => pairedCorner(p, q, f.em))
    );
  });
  if (list.length === 1) return list[0];
}

// A detached stroke of the first syllable may lie in the gap between
// the opening bracket and the start of the recognised column.
function firstStroke(f: Field, quote: Part) {
  const q = quote.rect;
  return f.parts.find((p) => {
    const r = p.rect;
    return (
      p.area < 0.07 * f.em * f.em &&
      p.covered < p.area &&
      r.x >= q.x &&
      r.x + r.w <= q.x + q.w &&
      r.y >= q.y + q.h &&
      r.y + r.h < q.y + q.h + 0.43 * f.em &&
      f.parts.some(
        (a) =>
          a.detected > 0.4 * a.area &&
          a.area > 3 * p.area &&
          a.rect.y > r.y &&
          a.rect.y - r.y < 0.3 * f.em &&
          r.x <= a.rect.x + a.rect.w,
      )
    );
  });
}

function followsEnd(a: Part, b: Part, em: number) {
  if (
    a.detected < 0.33 * a.area ||
    a.covered !== a.area ||
    a.area < 1.5 * b.area
  )
    return false;
  const x = b.rect.x - a.rect.x - a.rect.w;
  const y = b.rect.y - a.rect.y - a.rect.h;
  return y >= -0.2 * em && y <= 0.48 * em && x >= -1.1 * em && x <= 0.48 * em;
}

function terminalHook(f: Field, word: Rect) {
  const { em } = f;
  const list = f.parts.filter((p) => {
    const r = p.rect;
    return (
      p.covered < p.area &&
      !p.detected &&
      Math.max(r.w, r.h) < 0.65 * em &&
      Math.abs(r.y + r.h - word.y - word.h) < 0.6 * em &&
      r.x >= word.x - 0.2 * em &&
      r.x + r.w <= word.x + word.w &&
      isTerminalKanaHook(p) &&
      f.parts.some((q) => followsEnd(q, p, em))
    );
  });
  if (list.length === 1) return list[0];
}

// A cut panel rule can run behind a final letter. Require strong, aligned
// dark runs on BOTH sides and an interruption through the selected stem.
function ruleEnd(f: Field, y: number, start: number, dir: number) {
  const w = f.frame.w,
    n = Math.ceil(0.65 * f.em);
  let length = 0;
  for (let d = 1; d < 2 * f.em; d++) {
    const x = start + d * dir;
    if (x < 0 || x >= w) break;
    length = f.gray[y * w + x] < 138 ? length + 1 : 0;
    if (length >= n) return x - (length - 1) * dir;
  }
}
function allowPanelRule(f: Field, tail: Part, data: Uint8Array) {
  const prev = f.parts.find((q) => followsEnd(q, tail, f.em));
  if (!prev) return;
  const w = f.frame.w,
    r = prev.rect,
    x = r.x + Math.floor(r.w / 2);
  const bottom = r.y + r.h;
  const rows = [];
  for (let y = bottom - Math.ceil(0.23 * f.em); y <= bottom + 2; y++) {
    const a = ruleEnd(f, y, x, -1),
      b = ruleEnd(f, y, x, 1);
    if (a != null && b != null && a < r.x && b >= r.x + r.w)
      rows.push({ a, b, y });
  }
  if (!rows.length || rows.length > 0.2 * f.em) return;
  for (const { a, b, y } of rows) data.fill(1, y * w + a, y * w + b + 1);
}
function overPaper(f: Field, p: Part) {
  const { w } = f.frame,
    r = p.rect;
  const radius = 3,
    edge = expandRect(r, w, f.frame.h, radius);
  const local = projectWindowMask({ bounds: r, data: p.data }, edge);
  const dilated = dilateBinaryMaskDisk(local, edge.w, edge.h, radius);
  let light = 0,
    n = 0;
  for (let i = 0; i < dilated.length; i++) {
    if (!dilated[i] || local[i]) continue;
    const j = (edge.y + Math.floor(i / edge.w)) * w + edge.x + (i % edge.w);
    light += f.gray[j];
    n++;
  }
  return light > n * 190;
}

function completeKnockout(f: Field, word: Rect, text: string) {
  const clipped = f.parts.filter(
    (p) =>
      p.detected >= p.area * 0.45 &&
      p.covered >= p.area * 0.68 &&
      p.covered < p.area &&
      p.area > 0.075 * f.em * f.em,
  );
  const quote = /[」』]/u.test(text) && leadingQuote(f, word);
  const hook = /っ[!！?？…。.]*$/u.test(text) && terminalHook(f, word);
  if (!quote && !hook) return;
  const { w, h } = f.frame;
  const data = new Uint8Array(w * h);
  for (const part of [
    ...clipped,
    quote,
    quote && firstStroke(f, quote),
    hook,
  ]) {
    if (!part || !overPaper(f, part)) continue;
    mergeMaskIntoPage(data, w, part.rect, part.data);
    if (part === hook) allowPanelRule(f, part, data);
  }
  if (data.includes(1))
    return trimWindowMask({
      bounds: f.frame,
      data: dilateBinaryMaskDisk(data, w, h, 2),
    });
}

function reading(b: TranslationBlock) {
  const em = b.sourceFontFacePx ?? 0,
    text = b.sourceText.trim();
  if (
    !b.workflowOrigin ||
    b.sourceDirection !== "vertical" ||
    em < 14 ||
    em > 82 ||
    text.length < 4 ||
    !/[」』っ]/u.test(text)
  )
    return;
  return { em, text };
}
function candidate(o: PaperSelection, b: TranslationBlock) {
  const input = reading(b);
  if (!input || o.blockId || o.excludedBlockIds?.length) return;
  const { em, text } = input;
  const box = bboxToPixelRect(b.bbox, o.page);
  if (box.h < 2.5 * em || box.w * box.h > 360000) return;
  const frame = expandRect(box, o.width, o.height, Math.ceil(1.1 * em));
  if (
    o.page.blocks.some(
      (peer) =>
        peer.id !== b.id &&
        rectsTouchOrOverlap(frame, bboxToPixelRect(peer.bbox, o.page)),
    )
  )
    return;
  return { em, text, frame, box };
}

function markMargin(o: PaperSelection, b: TranslationBlock, plan: Plan) {
  const selected = candidate(o, b);
  if (!selected) return;
  const { em, text, frame, box } = selected;
  const f = printField(o, frame, plan, em);
  if (!f) return;
  const word = { ...box, x: box.x - frame.x, y: box.y - frame.y };
  const mark = completeKnockout(f, word, text);
  if (!mark) return;
  // Retain the same visible white keyline in a new workflow and when
  // reopening the same dialogue with a wider stored typography margin.
  const outline = {
    bounds: frame,
    data: dilateBinaryMaskDisk(
      projectWindowMask(plan.modelMask, frame),
      frame.w,
      frame.h,
      Math.min(16, Math.round(em * 0.42)),
    ),
  };
  if (!outline.data.includes(1)) return;
  plan.compositeMask = {
    ...plan.compositeMask,
    ...unionWindowMasks(
      unionWindowMasks(plan.compositeMask, trimWindowMask(outline)),
      mark,
    ),
  };
  if (plan.constraint)
    plan.constraint = {
      ...plan.constraint,
      ...unionWindowMasks(plan.constraint, mark),
    };
}

// Grouped or reidentified prints own their own composition. Only an intact
// one-to-one source mask can qualify for these independent dialogue rules.
export class DialoguePrintMargins {
  private readonly independent = new Map<
    InpaintingWindowMask,
    TranslationBlock
  >();
  readonly selected?: ReadonlySet<string>;
  constructor(eligible: readonly TranslationBlock[], typography?: boolean) {
    if (typography)
      this.selected = new Set(
        eligible
          .filter((b) => b.textRole !== "sound" && b.sourceText.trim())
          .map((b) => b.id),
      );
  }
  remember(o: PaperSelection, b: TranslationBlock, plan: FluxPlan) {
    if (independentDialoguePrint(o, b, plan))
      this.independent.set(plan.modelMask, b);
  }
  apply(o: PaperSelection, context: PatternMaskContext) {
    completeSharedDialoguePrint(o, context);
    completeCrossingWhiteMargin(o, context);
    const { independent } = this;
    if (!independent.size) return;
    for (const [i, modelMask] of context.inpaintWindowMasks.entries()) {
      const b = independent.get(modelMask);
      if (!b) continue;
      const plan = {
        modelMask,
        compositeMask: context.inpaintCompositeMasks[i],
        constraint: context.inpaintWindowConstraints[i],
      };
      markMargin(o, b, plan);
      completeRepeatedRow(o, b, plan);
      const stock = measuredTitleGlow(o, b, modelMask);
      if (stock) {
        plan.compositeMask = stock;
        plan.constraint = stock;
        context.inpaintCompositeFeatherPx[i] = 0;
      }
      protectFollowingColour(o, b, plan);
      protectNeighboringCaptions(o, plan);
      context.inpaintCompositeMasks[i] = plan.compositeMask;
      context.inpaintWindowConstraints[i] = plan.constraint;
    }
  }
}
