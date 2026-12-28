import { associateComicDetections } from "../bubbleLayout/association";
import type {
  ComicPageDetection,
  KoharuTypographySegmentation,
} from "../bubbleLayout/contracts";
import type { MangaPage } from "../../shared/libraryTypes";
import type { resolveFluxBubbleConstraint } from "./patternBlockEligibility";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { dominantSound } from "./ideogramBrushEdges";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { PixelRect } from "./maskGeometry";
import type { PatternMaskContext } from "./patternMaskContext";

type Request = Pick<
  Parameters<typeof resolveFluxBubbleConstraint>[0],
  | "bubbleLayoutConstraintBlockIds"
  | "sourceEraseConstraintsByBlock"
  | "sharedInpaintGroupIdsByBlock"
  | "typographySegmentation"
> & {
  signal?: AbortSignal;
  page: MangaPage;
  bitmap: Buffer;
  width: number;
  conditionOnTypography?: boolean;
};

function singleReading(
  seg: KoharuTypographySegmentation,
  paper: Mask,
  source: PixelRect,
) {
  const { bubbles, freeText } = associateComicDetections(seg.detections, {
    minTextContainment: 1,
  });
  const sounds = freeText.filter((d) => dominantSound(source, d));
  if (sounds.length !== 1 || sounds[0].score < 0.6) return;
  const matches = bubbles.filter(({ bubble }) =>
    matchesPaper(bubble, paper.bounds),
  );
  if (matches.length !== 1 || matches[0].textDetections.length !== 1) return;
  const text = matches[0].textDetections[0];
  if (text.score < 0.6) return;
  const size = { width: seg.imageWidth, height: seg.imageHeight };
  const word = nativeKoharuTextInstance(text, size);
  if (!word || !entireReading(word, paper)) return;
  const sound = nativeKoharuTextInstance(sounds[0], size, "onomatopoeia");
  if (
    sound &&
    sound.data.reduce((n, on) => n + on, 0) >= 0.01 * source.w * source.h
  )
    return { word, sound };
}

function entireReading({ bounds: b, data }: Mask, paper: Mask) {
  return data.every(
    (on, i) =>
      !on ||
      readWindowMaskPixel(paper, b.x + (i % b.w), b.y + Math.floor(i / b.w)),
  );
}

function matchesPaper(d: ComicPageDetection, p: PixelRect) {
  const [l, t, r, b] = d.box;
  return (
    !!d.mask &&
    d.score >= 0.6 &&
    Math.max(Math.abs(p.x - l), Math.abs(p.x + p.w - r)) < 0.1 * p.w &&
    Math.max(Math.abs(p.y - t), Math.abs(p.y + p.h - b)) < 0.1 * p.h
  );
}

// A few isolated predictions on blank paper can lie between the letters.
// Do not reserve the balloon if even one selected stroke crosses the text.
function independentInk(o: Request, paper: Mask, word: Mask, sound: Mask) {
  const { bounds: b, data } = paper;
  let glyph = 0,
    black = 0,
    white = 0,
    blank = 0,
    overlap = 0;
  for (let i = 0; i < data.length; i++) {
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w);
    const letter = readWindowMaskPixel(word, x, y);
    if (!data[i]) continue;
    const k = 4 * (y * o.width + x);
    if (o.bitmap[k + 3] !== 255) return false;
    const a = o.bitmap[k],
      g = o.bitmap[k + 1],
      r = o.bitmap[k + 2];
    const light = Math.min(a, g, r) >= 225;
    if (readWindowMaskPixel(sound, x, y)) {
      if (letter || !light) return false;
      overlap++;
    }
    if (letter) {
      glyph++;
      black += Number(Math.max(a, g, r) < 96);
    } else {
      blank++;
      white += Number(light);
    }
  }
  return separatedPrint(glyph, black, white, blank, overlap);
}

function separatedPrint(
  glyph: number,
  black: number,
  white: number,
  blank: number,
  overlap: number,
) {
  return (
    glyph >= 32 &&
    glyph < blank &&
    black >= 0.5 * glyph &&
    white >= 0.94 * blank &&
    overlap <= 0.003 * blank
  );
}

function automaticPaper(o: Request, id: string) {
  const paper = o.sourceEraseConstraintsByBlock?.[id];
  if (
    !paper ||
    paper.outlinedReading ||
    !o.bubbleLayoutConstraintBlockIds?.includes(id) ||
    o.sharedInpaintGroupIdsByBlock?.[id]?.length ||
    o.typographySegmentation?.contextualText?.has(id)
  )
    return;
  return paper;
}

function reserve(paper: Mask, window: Mask) {
  const { bounds: b, data } = paper,
    r = window.bounds;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = b.x + (i % b.w) - r.x,
      y = b.y + Math.floor(i / b.w) - r.y;
    if (x >= 0 && y >= 0 && x < r.w && y < r.h) window.data[y * r.w + x] = 0;
  }
}

// Composite and validation masks may share storage. Keep those bindings intact
// while leaving detector output, user masks and other windows untouched.
function reserveWindow(
  context: PatternMaskContext,
  i: number,
  constraint: Mask,
  paper: Mask,
  o: Request,
) {
  const copies = new Map<Mask, Mask>();
  function protectedMask(original: Mask) {
    const known = copies.get(original);
    if (known) return known;
    const mask = { ...original, data: original.data.slice() };
    reserve(paper, mask);
    copies.set(original, mask);
    return mask;
  }
  context.inpaintWindowConstraints[i] = protectedMask(constraint);
  context.inpaintCompositeMasks[i] = protectedMask(
    context.inpaintCompositeMasks[i],
  );
  const core = protectedMask(context.validationWindowMasks[i]);
  context.validationWindowMasks[i] = core;
  const binding = context.validationBindingsByBlockId.get(
    context.validationBlockIds[i],
  );
  if (binding) binding.firstPassCore = core;
  // FLUX keeps its broad conditioning region. The persisted page mask must
  // exclude the unedited balloon even when conditioning spans it.
  if (o.conditionOnTypography)
    context.inpaintWindowMasks[i] = protectedMask(
      context.inpaintWindowMasks[i],
    );
  reserve(paper, {
    bounds: { x: 0, y: 0, w: o.width, h: o.page.height },
    data: context.pageMask,
  });
}

// Grouping illustrated edits can expand the composite again. Reserve the
// unselected paper only after the model and final write masks are both known.
export function protectNestedDialogue(
  context: PatternMaskContext,
  o: Request,
  i: number,
  block: MangaPage["blocks"][number],
  source: PixelRect,
) {
  const s = o.typographySegmentation;
  const constraint = context.inpaintWindowConstraints[i];
  if (
    !s ||
    !constraint ||
    block.bubbleLayout?.origin !== "detected" ||
    !block.sourceText.trim()
  )
    return;
  const paper = automaticPaper(o, block.id);
  if (
    !paper ||
    source.w * source.h > 1_300_000 ||
    paper.data.length > Math.min(150000, 0.25 * source.w * source.h)
  )
    return;
  o.signal?.throwIfAborted();
  const reading = singleReading(s, paper, source);
  if (reading && independentInk(o, paper, reading.word, reading.sound))
    reserveWindow(context, i, constraint, paper, o);
}
