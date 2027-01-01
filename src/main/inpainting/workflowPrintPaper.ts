import { columnKind } from "./denseColumnPaper";
import { selectInk, finishBrushFlecks } from "./workflowPrintComponents";
import type { TranslationBlock } from "../../shared/textTypes";
import type {
  InpaintingWindowMask,
  MeasuredPaperPatch,
} from "./inpaintingEngine";
import {
  tryCoveredInk,
  tryPrintNotes,
  tryPrintShade,
  tryLoosePrint,
  tryWorkflowPrint,
  tryWorkflowRim,
} from "../runtimeSupport/nativeWorkflowPrint";
import {
  intersectWindowMask,
  projectWindowMask,
} from "./bubbleLayoutConstraintMask";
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
import {
  automaticIdeogramDialogue,
  canMeasurePaper,
  type PaperSelection,
} from "./qwenAutomaticDialogue";

import {
  protectUnselectedFluxPlan,
  sharedTypographyOwnership,
} from "./patternBlockEligibility";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import { visitMaskComponents } from "./rasterMasks";
import { completeOutlineColumn } from "./workflowPrintOutline";
import { completePaperGaps, completePrintGaps } from "./workflowPrintGaps";
import { hasWidePrintKeyline, hasPrintHalo } from "./workflowPrintKeyline";
import { measurePrintSurface } from "./workflowPrintSurface";
import {
  isFramedGauge,
  nearbyPeer,
  isolatedPrintColumn,
  restoreLitPaper,
  rimInk,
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
export function detectedInk(
  o: Pick<PaperSelection, "width" | "height" | "typographySegmentation">,
  r: Rect,
  bounds: Rect,
) {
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
    if (mask) projectWindowMask(mask, bounds, mark);
  }
  return mark.includes(1) ? mark : undefined;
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

function surface(o: PaperSelection, b: Word, word: Rect) {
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

  return { o, word, em, bounds, mark, gray, limit, at, inWord, allowed };
}

type Stock = NonNullable<ReturnType<typeof measurePrintSurface>>;
function registeredPatch(
  f: PrintField,
  b: Word,
  stock: Stock,
  ink: Uint8Array,
): MeasuredPaperPatch | undefined {
  const { w, h } = f.bounds;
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
  if (patch)
    return approvedPatch(f, b, ink, patch, !stock.colour && !stock.padding);
}

function approvedPatch(
  f: PrintField,
  b: Word,
  ink: Uint8Array,
  patch: MeasuredPaperPatch,
  outline: boolean,
) {
  const { o } = f;
  if (outline) {
    if (patch.pixels.length === 3 && patch.pixels[0] === 255 && firstPass(o, b))
      finishBrushFlecks(f, ink, patch.data, reachesPageEdge(f, b), b);
    completeOutlineColumn(f, b, ink, patch, f.gray);
  }
  if (firstPass(o, b)) completePrintedNotes(f, b, patch);
  completePaperGaps(f, b, patch);
  if (nearbyPeer(f, b.id, ink)) return;
  const plan = {
    modelMask: patch,
    compositeMask: patch,
    constraint: patch,
    featherPx: 0,
  };
  protectUnselectedFluxPlan(plan, o, o.bitmap);
  const approved = plan.compositeMask.data;
  const covered =
    tryCoveredInk(f.bounds.w, ink, approved) ??
    !ink.some((v, i) => !!v && !approved[i]);
  if (!covered) return;
  return { ...patch, data: approved };
}

function detectedBalloon(o: PaperSelection, b: Word) {
  return (
    b.bubbleLayout?.origin === "detected" &&
    !!o.sourceEraseConstraintsByBlock?.[b.id]
  );
}

function originalBalloon(o: PaperSelection, b: Word) {
  return (
    detectedBalloon(o, b) &&
    !o.page.inpaintMaskPath &&
    !o.page.maskProvenance &&
    !o.page.erasedWorkflowRegions
  );
}

// Constrain supplemental ink like the original paper fill. Preserve the
// detector's ink plane for validation and exclude every unselected neighbour.
function completePrintedNotes(
  f: PrintField,
  b: Word,
  patch: MeasuredPaperPatch,
) {
  const { o } = f;
  if (patch.repeat || patch.protectedAccents || !originalBalloon(o, b)) return;
  const text = b.sourceText.normalize("NFKC").trim();
  if (!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return;
  const extra = tryPrintNotes(
    f,
    patch,
    b.sourceDirection === "vertical" && /\p{Script=Han}/u.test(text),
    !!o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
      /[\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(text),
  );
  if (!extra) return;
  for (const i of extra) {
    patch.data[i] = 1;
    if (patch.pixels.length > 3) patch.pixels.fill(255, 3 * i, 3 * i + 3);
  }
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

function firstPass(o: PaperSelection, b: Word) {
  if (!o.workflowDialogueRunId || o.page.inpaintedImagePath) return false;
  return !!automaticIdeogramDialogue(o, b);
}

function reachesPageEdge(f: PrintField, b: Word) {
  const {
    word: { x, y, w, h },
    o,
  } = f;
  return (
    !!f.gray &&
    detectedBalloon(o, b) &&
    (x === 0 || y === 0 || x + w === o.width || y + h === o.height) &&
    firstPass(o, b)
  );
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
  const refine = !previous || mayRefinePaper(o, b, word);
  const shade =
    (!previous || (!previous.repeat && previous.pixels.length > 3)) &&
    firstPass(o, b);
  if (!refine && !shade) return;
  const f = surface(o, b, word);
  if (!f) return;
  const patch = restoreRegisteredPrint(f, b, previous, refine, shade);
  if (!previous && hasPrintHalo(f, b, patch)) {
    o.printedOnArt?.add(b.id);
    return;
  }
  return patch;
}

function restoreRegisteredPrint(
  f: PrintField,
  b: Word,
  previous: MeasuredPaperPatch | undefined,
  refine: boolean,
  shade: boolean,
) {
  const reading = shade && tryPrintShade(f);
  if (reading) return approvedPatch(f, b, reading.ink, reading.patch, false);
  const existing = refine ? measuredPrint(f, b, previous) : undefined;
  if (previous || !shade) return existing;
  // A white keyline needs the model. Never retry it as loose paper.
  if (existing)
    return hasWidePrintKeyline(f, b, existing) ? undefined : existing;
  const text = b.sourceText.normalize("NFKC").trim();
  const loose = tryLoosePrint(
    f,
    columnKind(text) === "ellipsis" ? 1 : /[!?]$/u.test(text) ? 2 : 0,
    b.sourceDirection === "vertical" && isolatedPrintColumn(f, b.id),
  );
  if (loose) return approvedPatch(f, b, loose.ink, loose.patch, false);
}

function measuredPrint(f: PrintField, b: Word, previous?: MeasuredPaperPatch) {
  if (previous && f.gray) return reserveGauge(f, previous);
  const cropped = !previous && reachesPageEdge(f, b);
  const native = tryWorkflowPrint(f, !!previous, cropped);
  if (native === undefined) return portablePrint(f, b, !!previous, cropped);
  if (!native) return;
  const { ink, data, pixels, outline } = native;
  const patch = pixels
    ? { bounds: f.bounds, data, pixels }
    : restoreLitPaper(f, ink, data);
  if (patch) return approvedPatch(f, b, ink, patch, outline);
}

function portablePrint(
  f: PrintField,
  b: Word,
  previous: boolean,
  cropped: boolean,
) {
  if (!f.gray && f.mark.some((_, i) => f.o.bitmap[f.at(i) + 3] !== 255)) return;
  const stock = measurePrintSurface(f);
  if (!stock || (previous && !stock.colour)) return;
  const ink = stock.registered ?? selectInk(f, stock, cropped);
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
  const native = tryWorkflowRim(f, core, peers);
  const strokes =
    native === undefined
      ? rimInk(
          f,
          (x, y) => peers.some((r) => pointInRect({ x, y }, r)),
          (x, y) => Boolean(readWindowMaskPixel(core, x, y)),
        )
      : native;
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
    !plan.usesTypographySegmentation ||
    r.h < 1.25 * r.w ||
    !eligible(o, b) ||
    (plan.speechBubble && !detectedBalloon(o, b))
  )
    return;
  const f = surface(o, b, r);
  if (!f) return;
  const strokes = plan.speechBubble && clippedStrokes(f, b, plan.compositeMask);
  if (!strokes) return completePrintGaps(f, b, plan);
  plan.compositeMask = strokes.composite;
  plan.constraint = plan.constraint
    ? unionWindowMasks(plan.constraint, strokes.edge)
    : plan.compositeMask;
  // Retain the clipped ink without asking for a white balloon over a drawing.
  if (!o.printedOnArt?.has(b.id))
    plan.modelMask = { ...plan.modelMask, ideogramPrint: "balloon" };
}
