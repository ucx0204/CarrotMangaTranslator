import type { TranslationBlock } from "../../shared/textTypes";
import { clippedPrintOutlines } from "../bubbleLayout/clippedPrintOutlines";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { registeredPrint } from "./crossingDialogueInk";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap as touches,
  resolveBlockSourceBboxInPixels,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { restoreOutlinedTexture } from "./outlinedDialogueTexture";
import {
  automaticIdeogramDialogue,
  automaticQwenDialogue,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import type { FluxPlan } from "./qwenSelectedPlan";
import { maskComponents } from "./rasterMasks";

type Input = PaperSelection & { hasProtectedMask?: boolean };

function original(o: Input) {
  const { page } = o;
  return (
    !!o.workflowDialogueRunId &&
    !o.hasProtectedMask &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance
  );
}
function untouched(o: Input, b: TranslationBlock) {
  return (
    original(o) &&
    !o.sourceEraseConstraintsByBlock?.[b.id] &&
    !o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    (automaticIdeogramDialogue(o, b) || automaticQwenDialogue(o, b))
  );
}
function reading(b: TranslationBlock, plan: FluxPlan) {
  return (
    b.textRole === "ordinary" &&
    b.bboxSpace === "normalized_1000" &&
    !b.bubbleLayout &&
    !b.imageGenerationBlocked &&
    !b.inpaintExcluded &&
    !plan.speechBubble &&
    plan.usesTypographySegmentation &&
    !plan.sharedDialogueIds?.length &&
    /\p{Letter}.*\p{Letter}/su.test(b.sourceText)
  );
}
function face(b: TranslationBlock) {
  const em = b.sourceFontFacePx;
  if (em && em >= 15 && em <= 72 && (b.sourceFontSizeConfidence ?? 0) >= 0.65)
    return em;
}
function candidate(o: Input, b: TranslationBlock, plan: FluxPlan) {
  const em = face(b),
    seg = o.typographySegmentation;
  const context = seg?.contextualText?.get(b.id);
  if (!seg || !context || !em || !reading(b, plan) || !untouched(o, b)) return;
  const word = bboxToPixelRect(b.bbox, o.page);
  const { w, h } = word;
  if (Math.max(w, h) < 2 * em || Math.min(w, h) > 1.9 * em) return;
  const bounds = expandRect(word, o.width, o.height, Math.round(1.45 * em));
  if (bounds.w * bounds.h > 220000) return;
  return { bounds, em, word, seg, context };
}

function samples(o: Input, b: TranslationBlock, plan: FluxPlan) {
  if (o.width !== o.page.width || o.height !== o.page.height) return;
  const input = candidate(o, b, plan);
  if (!input || input.context.label === "onomatopoeia") return;
  const { bounds, word, em, seg, context } = input;
  const { page, bitmap } = o;
  const registered = registeredPrint(
    {
      page,
      word,
      owner: plan.compositeMask,
      peers: [],
      reading: b.sourceText,
      bitmap,
    },
    seg,
  );
  if (!registered || registered.peers.length) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  return {
    bounds,
    em,
    word,
    gray,
    model: projectWindowMask(plan.modelMask, bounds),
    print: projectWindowMask(registered.print, bounds),
    context: projectWindowMask(context, bounds),
  };
}
type Sample = NonNullable<ReturnType<typeof samples>>;

// A low score on the leading glyph is expected when its top falls outside
// the detector. The surviving portion must still join the same white outline
// as two independently registered characters. No unclaimed mark is absorbed.
function registeredMarks(s: Sample, inside: Uint8Array) {
  const {
    bounds: { w, h },
    gray,
    model,
    context,
    em,
  } = s;
  const ink = inside.map((v, i) => Number(v && gray[i] < 136));
  let anchors = 0,
    cut = 0;
  for (const part of maskComponents(ink, w, h, Math.max(8, 0.01 * em * em))) {
    const { rect: r, area, data } = part;
    if (Math.max(r.w, r.h) > 1.5 * em) return false;
    let match = 0;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const j = (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
      if (model[j] && context[j]) match++;
    }
    if (match < 0.12 * area) return false;
    if (match < 0.65 * area) cut++;
    else if (area >= 0.05 * em * em) anchors++;
  }
  return anchors >= 2 && cut === 1;
}

function inkSupport(s: Sample, inside: Uint8Array) {
  const { gray, model, print, context } = s;
  let ink = 0,
    white = 0,
    owned = 0,
    missed = 0,
    other = 0;
  for (let i = 0; i < gray.length; i++) {
    if (inside[i] && gray[i] >= 238) white++;
    if (gray[i] >= 136) continue;
    if (!inside[i]) {
      other += Number(!!(print[i] | context[i] | model[i]));
      continue;
    }
    ink++;
    owned += Number(!!(print[i] && context[i] && model[i]));
    if (!model[i]) missed++;
  }
  return { ink, white, other, owned, missed };
}

function agrees(s: Sample, inside: Uint8Array) {
  const { em } = s;
  const { ink, white, other, owned, missed } = inkSupport(s, inside);
  return (
    ink >= 0.28 * em * em &&
    white >= 0.7 * ink &&
    white <= 5 * ink &&
    other < 0.02 * ink &&
    owned >= 0.54 * ink &&
    missed > 0.05 * ink &&
    missed < 0.36 * ink
  );
}

function isolated(o: Input, b: TranslationBlock, s: Sample, r: Rect) {
  const { page } = o;
  const area = {
    x: s.bounds.x + r.x - 2,
    y: s.bounds.y + r.y - 2,
    w: r.w + 4,
    h: r.h + 4,
  };
  if (
    page.blocks.some(
      (p) =>
        p.id !== b.id && touches(area, resolveBlockSourceBboxInPixels(p, page)),
    )
  )
    return false;
  if (
    Object.values(o.sourceEraseConstraintsByBlock ?? {}).some((p) =>
      touches(p.bounds, area),
    )
  )
    return false;
  if (
    page.soundEffectReview?.regions.some((p) =>
      touches(area, bboxToPixelRect(p.bbox, page)),
    )
  )
    return false;
  return !o.typographySegmentation?.detections.some(
    ({ label, box: [x, y, right, bottom] }) => {
      const box = { x, y, w: right - x, h: bottom - y };
      if (label === "panel" || !touches(box, area)) return false;
      return label !== "text" || !touches(box, s.word);
    },
  );
}

// Without a balloon the planner's feather is a soft OCR margin, not a
// user-selected boundary. Extend it only for a complete closed keyline on
// unchanged automatic input. The planner binds the exact new mask as usual.
export function measureOutlinedDialogue(
  o: Input,
  b: TranslationBlock,
  plan: FluxPlan,
) {
  const s = samples(o, b, plan);
  if (!s) return;
  for (const { rect, outline } of clippedPrintOutlines(s)) {
    if (!isolated(o, b, s, rect)) continue;
    if (!agrees(s, outline) || !registeredMarks(s, outline)) continue;
    if (translatedQwenPage(o, bboxToPixelRect))
      return restoreOutlinedTexture({ ...s, outline, rect });
  }
}
