import { reviewScore } from "./ideogramBrushReview";
import { sameSoundFrame } from "../ideogramReviewedSound";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type {
  ComicPageDetection,
  KoharuTypographySegmentation,
} from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  trimWindowMask,
  unionWindowMasks,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { PixelRect as Rect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";

type Input = {
  page: MangaPage;
  blockId?: string;
  blockIds?: readonly string[];
  excludedBlockIds?: readonly string[];
  bubbleLayoutConstraintBlockIds?: readonly string[];
  sharedInpaintGroupIdsByBlock?: Readonly<Record<string, readonly string[]>>;
  sourceEraseConstraintsByBlock?: Readonly<Record<string, Mask>>;
  typographySegmentation?: KoharuTypographySegmentation;
};

function originalBlock(input: Input, b: Block, ideogram = false) {
  return (
    !b.bubbleLayout &&
    (!b.renderBbox || ideogram) &&
    !b.inpaintExcluded &&
    !b.generatedLettering &&
    b.bboxSpace === "normalized_1000" &&
    freeStanding(input, b)
  );
}
function unchanged(page: MangaPage, selected: Block, word: Block) {
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    selected.textRole === "sound" &&
    word.textRole === "ordinary" &&
    word.sourceText.trim() &&
    word.workflowOrigin?.geometryKey === workflowRegionKey(page, word) &&
    !word.workflowOrigin.recognitionBboxes?.length &&
    !word.workflowOrigin.recognitionSegments?.length
  );
}
function overlaps({ box: [x, y, r, e] }: ComicPageDetection, b: Rect) {
  return x < b.x + b.w && y < b.y + b.h && r > b.x && e > b.y;
}
// The workflow stores detector confidence to six decimal places. Check it
// against the fresh instance in addition to the unchanged stored geometry.
function matches(d: ComicPageDetection, v: number, b: Rect) {
  const [x, y, r, e] = d.box;
  return (
    v >= 0.5 &&
    Math.abs(d.score - v) <= 0.000001 &&
    Math.abs(x - b.x) + Math.abs(r - b.x - b.w) < 0.32 * b.w &&
    Math.abs(y - b.y) + Math.abs(e - b.y - b.h) < 0.32 * b.h
  );
}
function freeStanding(o: Input, b: Block) {
  return !(
    o.bubbleLayoutConstraintBlockIds?.includes(b.id) ||
    o.sourceEraseConstraintsByBlock?.[b.id] ||
    o.sharedInpaintGroupIdsByBlock?.[b.id]?.length ||
    o.typographySegmentation?.contextualText?.has(b.id)
  );
}
export function matchesSingleSelection(o: Input, b: Block, ideogram = false) {
  if (o.blockIds && (o.blockIds.length !== 1 || o.blockIds[0] !== b.id))
    return false;
  if (o.blockId && o.blockId !== b.id) return false;
  return (
    !!(o.blockId || o.blockIds) &&
    !!b.sourceText.trim() &&
    originalBlock(o, b, ideogram) &&
    !o.excludedBlockIds?.length
  );
}
export function soundTipInstances(
  o: Input,
  segmentation: KoharuTypographySegmentation,
  selected: Block,
  source: Rect,
  word: Block,
  peer: Rect,
) {
  if (!originalBlock(o, word) || !unchanged(o.page, selected, word)) return;
  const { page } = o;

  const score = reviewScore(page, selected);
  if (!score) return;
  const marks = segmentation.detections.filter(
    (d) => d.label !== "panel" && (overlaps(d, source) || overlaps(d, peer)),
  );
  if (marks.length !== 2) return;
  const s = marks.find((d) => d.label === "onomatopoeia");
  const t = marks.find((d) => d.label === "text");
  if (
    !s ||
    !t ||
    !matches(s, score, source) ||
    !matches(t, word.confidence, peer)
  )
    return;
  const sound = nativeKoharuTextInstance(s, page, "onomatopoeia");
  const text = nativeKoharuTextInstance(t, page);
  if (sound && text?.data.some(Boolean)) return { sound, text };
}

function enteredStroke(face: Mask, crossing: Uint8Array) {
  const { w, h } = face.bounds,
    grid = printMaskGrid(w, h);
  const tips = face.data.map((v, i) => v && crossing[i]);
  const segments = grid.components(tips, 1);
  if (segments.length !== 1 || segments[0].area < 8) return;
  const stroke = grid
    .components(face.data, 8)
    .filter(({ rect: r, data }) =>
      data.some(
        (v, i) => v && tips[(r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w)],
      ),
    );
  if (stroke.length === 1 && stroke[0].area >= 4 * segments[0].area)
    return tips;
}

// Only the connected end of the same keylined stroke and its immediate
// antialiasing can belong to the edit. Do not reveal the rest of the core.
export function measuredTip(
  face: Mask,
  selected: Uint8Array,
  instance: Uint8Array,
  peer: Uint8Array,
) {
  const { w, h } = face.bounds,
    grid = printMaskGrid(w, h);
  const crossing = selected.map((v, i) => Number(v && instance[i] && peer[i]));
  const parts = grid.components(crossing, 1);
  if (parts.length !== 1) return;
  const tips = enteredStroke(face, crossing);
  if (!tips) return;
  const distance = grid.distance(tips);
  if (crossing.some((v, i) => v && distance[i] > 7)) return;
  const edge = grid.distance(crossing);
  return Uint8Array.from(edge, (d, i) => Number(peer[i] && d <= 1));
}

// A standalone sound selection can precede review. Never infer selection
// from a whole page of ordinary workflow blocks or an edited review.
function brushScore(
  o: Input,
  b: Block,
  d: ComicPageDetection,
  ideogram: boolean,
) {
  if (o.page.soundEffectReview)
    return matchesSingleSelection(o, b, ideogram)
      ? reviewScore(o.page, b, ideogram)
      : undefined;
  if (
    o.page.blocks.length !== 1 ||
    b.workflowOrigin ||
    b.generatedLettering ||
    o.excludedBlockIds?.length ||
    b.bboxSpace !== "normalized_1000" ||
    !freeStanding(o, b)
  )
    return;
  if (b.renderBbox && !sameSoundFrame(b.bbox, b.renderBbox)) return;
  return d.score;
}

export function singleSoundDetection(s: KoharuTypographySegmentation, r: Rect) {
  const marks = s.detections.filter(
    (d) => (d.label === "text" || d.label === "onomatopoeia") && overlaps(d, r),
  );
  if (marks.length === 1 && marks[0].label === "onomatopoeia") return marks[0];
}
export function selectedBrushInstance(
  o: Input,
  b: Block,
  r: Rect,
  engine?: "ideogram",
) {
  const { page, typographySegmentation: s } = o;
  if (
    !s ||
    b.inpaintExcluded ||
    page.inpaintedImagePath ||
    page.inpaintMaskPath ||
    page.maskProvenance
  )
    return;
  if (
    !/^[\p{Script=Katakana}\p{Script=Hiragana}ー]{1,7}$/u.test(
      b.sourceText.normalize("NFKC").trim(),
    )
  )
    return;
  const d = singleSoundDetection(s, r);
  if (!d) return;
  const score = brushScore(o, b, d, engine === "ideogram");
  if (score && score <= 1 && matches(d, score, r))
    return nativeKoharuTextInstance(d, page, "onomatopoeia");
}

export function touchesBalloon(s: Input["typographySegmentation"], r: Rect) {
  const b = { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 };
  return s?.detections.some((d) => d.label === "bubble" && overlaps(d, b));
}
export function captionParts(
  mask: Uint8Array,
  w: number,
  h: number,
  minimum = Math.max(8, Math.floor(h / 16)),
) {
  return printMaskGrid(w, h).components(mask, minimum);
}
type BrushPart = ReturnType<typeof captionParts>[number];
type BrushImage = {
  sourceRect: Rect;
  segmentation?: KoharuTypographySegmentation;
  block: Block;
  bitmap: Buffer;
  width: number;
};

function splitEnds(p: BrushPart, model: Mask) {
  const { rect: r, data } = p;
  const overlap = data.map(
    (v, i) =>
      v &&
      readWindowMaskPixel(model, r.x + (i % r.w), r.y + Math.floor(i / r.w)),
  );
  const tips = printMaskGrid(r.w, r.h).components(overlap, 1);
  if (
    tips.length !== 2 ||
    tips[1].area < 4 ||
    tips[0].area + tips[1].area > 0.4 * p.area
  )
    return false;
  const [a, b] = tips.map((t) => t.rect);
  return (
    (a.x - b.x) * (a.y - b.y) > 0 &&
    Math.abs(a.x - b.x) >= 0.45 * r.w &&
    Math.abs(a.y - b.y) >= 0.4 * r.h
  );
}

function onWhite(image: BrushImage, p: BrushPart) {
  const { rect: r, data } = p,
    w = r.w + 10,
    h = r.h + 10;
  const mask = new Uint8Array(w * h);
  data.forEach(
    (v, i) => (mask[(Math.floor(i / r.w) + 5) * w + 5 + (i % r.w)] = v),
  );
  const distance = printMaskGrid(w, h).distance(mask);
  let ink = 0,
    white = 0,
    ring = 0;
  for (let i = 0; i < distance.length; i++) {
    const d = distance[i];
    if (d > 4) continue;
    const x = r.x - 5 + (i % w),
      y = r.y - 5 + Math.floor(i / w);
    const k = 4 * (y * image.width + x);
    if (image.bitmap[k + 3] !== 255) return;
    const a = image.bitmap[k],
      b = image.bitmap[k + 1],
      c = image.bitmap[k + 2];
    if (d === 0 && Math.max(a, b, c) < 72) ink++;
    if (d >= 2) {
      ring++;
      if (Math.min(a, b, c) > 225) white++;
    }
  }
  if (ink < 0.7 * p.area || white < 0.95 * ring) return;
  return {
    bounds: { x: r.x - 5, y: r.y - 5, w, h },
    data: Uint8Array.from(distance, (d) => Number(d <= 1.5)),
  };
}

// A short slanted tap can lie between two measured strokes. Require both
// ends of this same native component, its dark centre and clean white keyline.
export function detectedBrushTap(
  image: BrushImage,
  plan: { modelMask: Mask },
  native: Mask,
  reviewed = false,
) {
  const { sourceRect: b } = image;
  const strokes = tapStrokes(image, plan.modelMask, native, reviewed);
  if (!strokes) return;
  const n = native.bounds;
  const found = [];
  for (const p of strokes) {
    const r = { ...p.rect, x: p.rect.x + n.x, y: p.rect.y + n.y };
    if (!tapBounds(r, p.area, b) || p.area > 0.7 * r.w * r.h) continue;
    const mark = { ...p, rect: r };
    if (
      !splitEnds(mark, plan.modelMask) ||
      touchesBalloon(image.segmentation, r)
    )
      continue;
    const added = onWhite(image, mark);
    if (added) found.push(added);
  }
  if (found.length === 1) return found[0];
}
function tapBounds(r: Rect, area: number, b: Rect) {
  return (
    area <= 320 &&
    r.w >= 12 &&
    r.h >= 8 &&
    r.h <= r.w &&
    r.w <= 2 * r.h &&
    r.w <= 36 &&
    r.x >= b.x + 5 &&
    r.y >= b.y + 0.55 * b.h &&
    r.x + r.w <= b.x + b.w - 5 &&
    r.y + r.h <= b.y + b.h - 5
  );
}

function coveredBrush(strokes: BrushPart[], n: Rect, model: Mask) {
  const large = strokes.filter((s) => s.area > 320);
  return (
    large.length >= 5 &&
    large.every(({ rect: r, data }) =>
      data.every(
        (v, i) =>
          !v ||
          readWindowMaskPixel(
            model,
            n.x + r.x + (i % r.w),
            n.y + r.y + Math.floor(i / r.w),
          ),
      ),
    )
  );
}

function tapStrokes(
  image: BrushImage,
  model: Mask,
  native: Mask,
  reviewed: boolean,
) {
  const b = image.sourceRect;
  if (b.h < 1.23 * b.w) return;
  const reading = image.block.sourceText.normalize("NFKC").trim();
  const marked = /^[\p{Script=Katakana}ー]{1,4}ッ$/u.test(reading);
  if (!marked && !(reviewed && /^[\p{Script=Katakana}ー]{2,4}$/u.test(reading)))
    return;
  const n = native.bounds;
  const strokes = printMaskGrid(n.w, n.h).components(native.data, 72);
  if (strokes.filter((p) => p.area > 320).length < 3) return;
  // Recognition may omit the final small kana. Accept a verified detector
  // only when every major stroke remains covered by this same selection.
  if (!marked && !coveredBrush(strokes, n, model)) return;
  return strokes;
}

// Keep the reader bound to its own window. The detector, core and
// composite can have different offsets on the same native page.
export function nativeInkSampler(mask: Mask) {
  return (x: number, y: number) => readWindowMaskPixel(mask, x, y);
}

export function titleInstance(
  mark: ComicPageDetection,
  page: MangaPage,
  frame: Rect,
) {
  const data = nativeKoharuTextInstance(mark, page, "text");
  if (!data) return;
  return {
    read: nativeInkSampler(data),
    grid: printMaskGrid(frame.w, frame.h),
    count: data.data.reduce((n, v) => n + v, 0),
  };
}

// Sample the detector, model and compositor on the same native page grid.
// The missing components locate a small search area, never an erase mask.
export function brushEvidence(
  d: ComicPageDetection,
  page: MangaPage,
  model: Mask,
  owner: Mask,
) {
  const ink = nativeKoharuTextInstance(d, page, "onomatopoeia");
  if (!ink) return;
  const { bounds: b } = ink;
  const covered = nativeInkSampler(owner);
  const missing = ink.data.map((v, i) =>
    Number(v && !covered(b.x + (i % b.w), b.y + Math.floor(i / b.w))),
  );
  return {
    bounds: b,
    missing,
    grid: printMaskGrid(owner.bounds.w, owner.bounds.h),
    ink: nativeInkSampler(ink),
    selected: nativeInkSampler(model),
    covered,
  };
}

// Only a verified extension can enlarge a hard brush boundary. The model
// continues to use its original stencil and the same window.
export function extendBrushOwnership(
  plan: { compositeMask: Mask; constraint: Mask | null },
  mark: Mask,
  allowed: (area: Mask) => boolean,
) {
  const tight = trimWindowMask(mark);
  if (!allowed(tight)) return;
  const owner = unionWindowMasks(plan.compositeMask, tight);
  plan.compositeMask = owner;
  plan.constraint = owner;
}
