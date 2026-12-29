import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { TitleInput } from "./ideogramReviewedTitle";
import { mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { shapeAgreement } from "./qwenRepeatedGlyphs";
import {
  selectedInkPlan,
  type FluxPlan,
  type FluxPlanOptions,
} from "./qwenSelectedPlan";
import { maskComponents } from "./rasterMasks";

type Piece = {
  bounds: PixelRect;
  data: Uint8Array;
  area: number;
  detected: number;
  shape?: Float32Array;
};

function components(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  selected: Uint8Array,
) {
  const { w, h } = bounds;
  const pigment = new Uint8Array(w * h);
  for (let i = 0; i < pigment.length; i++) {
    const p =
      4 * ((bounds.y + Math.floor(i / w)) * stride + bounds.x + (i % w));
    if (
      bitmap[p + 3] !== 255 ||
      bitmap[p] !== bitmap[p + 1] ||
      bitmap[p] !== bitmap[p + 2]
    )
      return;
    if (bitmap[p] < 168) pigment[i] = 1;
  }
  const parts: Piece[] = [];
  for (const { rect, data, area } of maskComponents(pigment, w, h, 5)) {
    if (area < 0.18 * rect.w * rect.h) continue;
    let detected = 0;
    for (let i = 0; i < data.length; i++)
      if (data[i])
        detected +=
          selected[
            (rect.y + Math.floor(i / rect.w)) * w + rect.x + (i % rect.w)
          ];
    parts.push({ bounds: rect, data, area, detected });
  }
  return parts;
}

function relative(a: PixelRect, p: PixelRect) {
  return {
    x: (p.x + 0.5 * p.w - a.x) / a.w,
    y: (p.y + 0.5 * p.h - a.y) / a.h,
    w: p.w / a.w,
    h: p.h / a.h,
  };
}

// Some marks are detached from the base character. Accept a satellite only
// when the detected example and a second print have the same relative
// position and dimensions. Never treat arbitrary nearby specks as accents.
function satellites(anchor: Piece, family: Piece[], pieces: Piece[]) {
  const marks = pieces.filter(
    (p) =>
      !family.includes(p) &&
      p.area < 0.4 * anchor.area &&
      p.area >= 0.035 * anchor.area &&
      Math.min(p.bounds.w, p.bounds.h) >= 4,
  );
  const references = marks
    .filter((p) => p.detected >= 0.55 * p.area)
    .map((p) => relative(anchor.bounds, p.bounds));
  const accepted = new Set<Piece>();
  for (const r of references) {
    const matching = family.flatMap((base) =>
      marks.filter((part) => {
        const p = relative(base.bounds, part.bounds);
        return (
          Math.abs(p.x - r.x) < 0.22 &&
          Math.abs(p.y - r.y) < 0.18 &&
          Math.abs(p.w - r.w) < 0.13 &&
          Math.abs(p.h - r.h) < 0.17
        );
      }),
    );
    if (matching.length > 1) for (const p of matching) accepted.add(p);
  }
  return accepted;
}

function repeatingFamily(pieces: Piece[], count: number, size: number) {
  const bases = pieces.filter(
    ({ area, bounds: r }) =>
      area >= 0.006 * size &&
      Math.min(r.w, r.h) >= 12 &&
      area <= 0.8 * r.w * r.h &&
      Math.max(r.w, r.h) < 4 * Math.min(r.w, r.h),
  );
  if (bases.length > 32) return;
  for (const anchor of bases) {
    if (anchor.detected < 0.55 * anchor.area) continue;
    const family = bases.filter(
      (p) =>
        p.area > 0.2 * anchor.area &&
        p.area < 5 * anchor.area &&
        shapeAgreement(anchor, p) > 0.56,
    );
    if (
      family.length !== count ||
      family.every((p) => p.detected > 0.2 * p.area)
    )
      continue;
    return [...family, ...satellites(anchor, family, pieces)];
  }
}

// A dry brush can end in several disconnected dashes. Include only small
// fragments aligned directly over an accepted stroke, never a free rectangle.
function brushTips(parts: Piece[], mask: Uint8Array, stride: number) {
  const tips = parts.filter(
    ({ bounds: r, area }) => r.w < 19 && r.h <= 10 && area >= 0.45 * r.w * r.h,
  );
  for (let pass = 0; pass < 3; pass++)
    for (const { bounds: r, data } of tips) {
      if (supportedTip(r, mask, stride))
        mergeMaskIntoPage(mask, stride, r, data);
    }
}

function supportedTip(
  { x, y, w, h }: PixelRect,
  mask: Uint8Array,
  stride: number,
) {
  let supported = 0;
  for (let i = 0; i < w; i++) {
    for (let d = 0; d < 7; d++) {
      if (!mask[(y + h + d) * stride + x + i]) continue;
      supported++;
      break;
    }
  }
  return supported >= 0.65 * w;
}

/** Segmentation can return only the largest of several repeated letters.
 * Require matching visual examples for the entire approved reading before
 * widening the model's reference. The hard edit stays inside the frame. */
function repeatedReading(value: string) {
  const reading = value.normalize("NFKC").trim();
  const letters = Array.from(reading.replace(/[\s\p{P}]/gu, ""));
  if (
    letters.length >= 3 &&
    letters.length <= 12 &&
    new Set(letters).size === 1
  )
    return { reading, count: letters.length };
}
function recover(o: FluxPlanOptions, bounds: PixelRect, plan: FluxPlan) {
  if (
    plan.speechBubble ||
    !plan.usesTypographySegmentation ||
    o.block.textRole !== "sound" ||
    !o.bitmap ||
    o.fallbackConstraint ||
    o.block.bubbleLayout ||
    bounds.w * bounds.h > 450_000
  )
    return;
  const repeated = repeatedReading(o.block.sourceText);
  if (!repeated) return;
  const mask = projectWindowMask(plan.modelMask, bounds);
  const parts = components(o.bitmap, o.width, bounds, mask);
  if (!parts) return;
  const { w, h } = bounds;
  const strokes = repeatingFamily(parts, repeated.count, w * h);
  if (!strokes) return;
  for (const p of strokes) mergeMaskIntoPage(mask, w, p.bounds, p.data);
  brushTips(parts, mask, w);
  const core = dilateBinaryMaskDisk(mask, w, h, 2);
  return selectedInkPlan(
    {
      bounds,
      data: core,
      soundReading: repeated.reading,
      measuredSoundOutline: true,
    },
    { bounds, data: dilateBinaryMaskDisk(core, w, h, 3) },
  );
}

export function completeRepeatedSound(
  o: FluxPlanOptions & { displayBounds?: PixelRect },
  plan: FluxPlan,
  review?: TitleInput,
) {
  if (
    !o.displayBounds ||
    !review ||
    !(review.blockId === o.block.id || review.blockIds?.includes(o.block.id))
  )
    return plan;
  return recover(o, o.displayBounds, plan) ?? plan;
}
