import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import {
  hasSoundContext,
  originalHorizontalSelection,
  type SoundGeometry,
  type SoundWindows,
} from "./ideogramSideCaption";
import {
  isIllustratedTitleGroup,
  isMeasuredSoundGroup,
} from "./qwenIllustratedPlate";
import type { ManualSoundEdit } from "./ideogramManualColumn";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { PixelRect as Rect } from "./maskGeometry";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { brushEvidence } from "./ideogramSoundTip";
import type { MangaPage } from "../../shared/libraryTypes";
type Evidence = NonNullable<ReturnType<typeof brushEvidence>>;

type Page = {
  box: Rect;
  source: Buffer;
  result: Buffer;
  width: number;
  height: number;
  mask: Uint8Array;
  automatic?: boolean;
};
type Part = ReturnType<Evidence["grid"]["components"]>[number];
type Field = {
  w: number;
  owner: Mask;
  ink: Uint8Array;
  tone: Uint8Array;
  pos: (i: number) => number;
  outside: (i: number) => boolean;
  image: Page;
};
function register(image: Page, owner: Mask, raw: Evidence) {
  const { source: s, result: r, width, box } = image,
    { x, y, w, h } = owner.bounds;
  const pos = (i: number) => (y + Math.floor(i / w)) * width + x + (i % w);
  const outside = (i: number) => {
    const u = x + (i % w),
      v = y + Math.floor(i / w);
    return u < box.x || v < box.y || u >= box.x + box.w || v >= box.y + box.h;
  };
  const read = raw.ink;
  const tone = new Uint8Array(w * h),
    ink = new Uint8Array(w * h);
  for (let i = 0; i < tone.length; i++) {
    const p = pos(i) * 4;
    if (
      s[p + 3] !== 255 ||
      r[p + 3] !== 255 ||
      s[p] !== s[p + 1] ||
      s[p] !== s[p + 2]
    )
      return;
    tone[i] = s[p];
    ink[i] = read(x + (i % w), y + Math.floor(i / w));
  }
  return { w, owner, ink, tone, pos, outside, image };
}

function lostPen(f: Field, i: number) {
  const { outside, image, pos, tone } = f;
  return (
    !outside(i) &&
    image.mask[pos(i)] &&
    image.result[4 * pos(i) + 1] - tone[i] > 80
  );
}
function exteriorPen(f: Field, i: number) {
  return !f.owner.data[i] && f.outside(i) && f.tone[i] < 130;
}
function measuredLoss(
  lost: number,
  exterior: number,
  foreign: number,
  automatic?: boolean,
) {
  // Only an automatic outline may have erased the pen beyond the box.
  // Require substantial ink on both sides and a majority loss inside it.
  if (automatic) return Math.min(lost, exterior) >= 64 && foreign <= 2 * lost;
  return lost >= 30 && exterior >= 30 && foreign <= 8 * lost;
}
function missingStroke(f: Field, part: Part, keep: Uint8Array) {
  const { w, ink, tone, owner } = f;
  const { rect: b, data } = part;
  const at = (j: number) => (Math.floor(j / b.w) + b.y) * w + b.x + (j % b.w);
  let lost = 0,
    exterior = 0,
    foreign = 0;
  for (let j = 0; j < data.length; j++) {
    if (!data[j]) continue;
    const i = at(j);
    if (ink[i]) return;
    if (exteriorPen(f, i)) exterior++;
    if (!owner.data[i] || tone[i] >= 108) continue;
    foreign++;
    if (lostPen(f, i)) lost++;
  }
  // The lost pen must belong to the same dark component entering from
  // unmasked artwork beyond the selection, with no detected source ink.
  if (!measuredLoss(lost, exterior, foreign, f.image.automatic)) return;
  for (let j = 0; j < data.length; j++) if (data[j]) keep[at(j)] = 1;
}

function restore(f: Field, evidence: Evidence) {
  const { ink, tone, w, owner, outside } = f;
  const { x, y } = owner.bounds;
  const { grid, selected } = evidence;
  const body = tone.map((v, i) => Number(v < 108 && ink[i]));
  if (
    body.some(
      (p, i) =>
        p && (outside(i) || !selected(x + (i % w), y + Math.floor(i / w))),
    )
  )
    return;
  if (grid.components(body, 120).length < 4) return;
  const gap = grid.distance(body),
    keep = new Uint8Array(tone.length);
  const lines = tone.map((v, i) => Number(v < 205 && gap[i] >= 3));
  for (const part of grid.components(lines, 125)) missingStroke(f, part, keep);
  if (!keep.some(Boolean)) return;
  restoreOriginal(f, grid.distance(keep), gap);
}
function restoreOriginal(f: Field, radius: Float32Array, gap: Float32Array) {
  const { ink, owner, outside, image, pos } = f;
  for (let i = 0; i < radius.length; i++) {
    if (
      radius[i] > 2.3 ||
      gap[i] < 2.6 ||
      ink[i] ||
      !owner.data[i] ||
      (!image.automatic && outside(i))
    )
      continue;
    const j = pos(i);
    if (!image.mask[j]) continue;
    image.source.copy(image.result, 4 * j, 4 * j, 4 * j + 4);
    image.mask[j] = 0;
  }
}

export function protectCrossingPen(
  image: Page,
  model: Mask,
  owner: Mask,
  mark: ComicPageDetection,
  page: MangaPage,
) {
  const { box: b } = image;
  if (
    mark.label !== "onomatopoeia" ||
    !(mark.score >= 0.6) ||
    owner.data.length > 180000 ||
    Math.min(b.w, b.h) < 72
  )
    return;
  const raw = brushEvidence(mark, page, model, owner);
  if (!raw || raw.missing.some(Boolean)) return;
  const field = register(image, owner, raw);
  if (field) restore(field, raw);
}

type Block = MangaPage["blocks"][number];
function detectorReview(r: NonNullable<MangaPage["soundEffectReview"]>) {
  return (
    r.contractVersion === 3 &&
    r.producer === "hayai-regions-v1" &&
    !r.dismissedRegionIds?.length &&
    !r.manualRegions.length
  );
}
function approvedInk(p: MangaPage, b: Block, owner: Mask, g: SoundGeometry) {
  const r = p.soundEffectReview;
  if (!r || !detectorReview(r)) return;
  const [link, dup] = r.resolvedRegions.filter((v) => v.blockId === b.id);
  if (!link || dup) return;
  const [region, repeated] = r.regions.filter((v) => v.id === link.regionId);
  if (
    !region ||
    repeated ||
    region.sourceDetectionIds?.length !== 1 ||
    !sameSoundFrame(region.bbox, b.bbox)
  )
    return;
  return clearBrush(p, b, owner, g, region, r)
    ? region.detectorConfidence
    : undefined;
}
function clearBrush(
  p: MangaPage,
  b: Block,
  owner: Mask,
  g: SoundGeometry,
  region: SoundEffectReviewRegion,
  r: NonNullable<MangaPage["soundEffectReview"]>,
) {
  const clear = (other: { bbox: Rect }) =>
    !g.rectsTouchOrOverlap(owner.bounds, g.bboxToPixelRect(other.bbox, p));
  const detector = region.sourceDetectionIds?.[0];
  if (!detector) return false;
  return !(
    r.resolvedRegions.some(
      (v) => v.regionId === region.id && v.blockId !== b.id,
    ) ||
    r.regionOverrides.some((v) => v.regionId === region.id || !clear(v)) ||
    r.regions.some(
      (v) =>
        v !== region && (!clear(v) || v.sourceDetectionIds?.includes(detector)),
    ) ||
    p.blocks.some((v) => v !== b && !clear(v))
  );
}
function freshBrush(b: Block, c: SoundWindows) {
  return (
    b.textRole === "sound" &&
    !b.workflowOrigin &&
    !!b.sourceText.trim() &&
    c.validationBlockIds[0] === b.id &&
    isIllustratedTitleGroup(c.inpaintWindowGroupIds[0]) === "brush" &&
    isMeasuredSoundGroup(c.inpaintWindowGroupIds[0]) &&
    !c.inpaintSpeechBubbleWindows[0] &&
    !c.coverChecks
  );
}

function automaticOwner(c: SoundWindows) {
  const [owner, extra] = c.inpaintCompositeMasks;
  if (
    !owner ||
    extra ||
    c.inpaintWindowConstraints[0] !== owner ||
    c.inpaintCompositeFeatherPx[0] !== 0 ||
    c.validationWindowMasks[0] !== owner ||
    c.validationBlockIds.length !== 1
  )
    return;
  return owner;
}
// Automatic brushes own their measured margin. A different sound elsewhere
// in the review may have been edited without altering this detector binding.
export function protectReviewedPen(
  edit: ManualSoundEdit,
  result: Buffer,
  c: SoundWindows,
  geometry: SoundGeometry,
) {
  const { page, working, options } = edit;
  const seg = options.typographySegmentation;
  const owner = automaticOwner(c);
  if (!seg || !owner || hasSoundContext(options)) return;
  const b = page.blocks.find((v) => v.id === options.blockId);
  if (!b || !freshBrush(b, c) || !originalHorizontalSelection(page, b, options))
    return;
  const score = approvedInk(page, b, owner, geometry);
  if (!score) return;
  const box = geometry.bboxToPixelRect(b.bbox, page, "center");
  const [mark, peer] = seg.detections.filter(
    ({ label, box: [x, y, r, b] }) =>
      label !== "panel" &&
      geometry.rectsTouchOrOverlap(owner.bounds, { x, y, w: r - x, h: b - y }),
  );
  if (!mark || peer || Math.abs(mark.score - score) > 0.000001) return;
  protectCrossingPen(
    {
      ...working,
      box,
      result,
      source: working.bitmap,
      mask: c.pageMask,
      automatic: true,
    },
    c.inpaintWindowMasks[0],
    owner,
    mark,
    page,
  );
}
