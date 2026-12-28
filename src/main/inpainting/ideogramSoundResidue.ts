import type { ManualSoundEdit } from "./ideogramManualColumn";
import type { SoundGeometry, SoundWindows } from "./ideogramSideCaption";
import type {
  InpaintingWindowMask as Mask,
  InpaintRunOptions,
} from "./inpaintingEngine";
import type { PixelRect as Rect } from "./maskGeometry";
import { sameSoundFrame } from "../ideogramReviewedSound";
import { brushEvidence, nativeInkSampler } from "./ideogramSoundTip";
import {
  restorePredictableQwenBackground,
  unsupportedQwenPrediction,
} from "./qwenSourceContinuation";

type Size = { width: number; height: number };
export type RetrySoundEdit = ManualSoundEdit & {
  options: Pick<InpaintRunOptions, "signal" | "decodeFallback"> & {
    protectedMask?: Uint8Array;
    preserveExistingInpainting?: boolean;
    workflowDialogueRunId?: string;
    sourceEvidenceMode?: "disabled" | "required";
  };
  loadPageImage?: (
    path: string,
    fallback?: InpaintRunOptions["decodeFallback"],
  ) => Promise<{
    getSize(): Size;
    crop(r: Size & { x: number; y: number }): { toBitmap(): Buffer };
  }>;
};
type Page = RetrySoundEdit["page"];
type Block = Page["blocks"][number];
type Review = NonNullable<Page["soundEffectReview"]>;
type Ink = NonNullable<ReturnType<typeof brushEvidence>>;

// Smaller manual selections retain their full protection. Penalize a
// background-only change only when that protection covered the letters.
export function unclaimed(ink: Mask, permitted: Mask) {
  const owns = nativeInkSampler(permitted),
    { bounds: r, data } = ink;
  let total = 0,
    active = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      total++;
      active += owns(r.x + (i % r.w), r.y + Math.floor(i / r.w));
    }
  return active < 0.01 * total;
}

function retry({ page, options: o, working }: RetrySoundEdit) {
  return (
    o.preserveExistingInpainting === true &&
    !!page.inpaintedImagePath &&
    page.inpaintedImagePath !== page.imagePath &&
    working.assetPath === page.inpaintedImagePath &&
    page.maskProvenance === "actual-mask" &&
    !o.workflowDialogueRunId &&
    o.sourceEvidenceMode !== "required" &&
    !o.blockId &&
    o.blockIds?.length === 1 &&
    !o.excludedBlockIds?.length
  );
}
function single(c: SoundWindows) {
  return (
    c.validationBlockIds.length === 1 &&
    c.inpaintCompositeMasks.length === 1 &&
    c.inpaintWindowMasks.length === 1 &&
    c.validationWindowMasks[0] === c.inpaintCompositeMasks[0] &&
    !c.inpaintWindowGroupIds[0].length &&
    !c.inpaintSpeechBubbleWindows[0] &&
    !c.coverChecks
  );
}
function originalScan({ options: o, page }: RetrySoundEdit) {
  const seg = o.typographySegmentation;
  if (
    !seg ||
    seg.imageWidth !== page.width ||
    seg.imageHeight !== page.height ||
    seg.contextualText?.size ||
    o.bubbleLayoutConstraintBlockIds?.length ||
    Object.keys(o.sourceEraseConstraintsByBlock ?? {}).length ||
    Object.keys(o.sharedInpaintGroupIdsByBlock ?? {}).length
  )
    return;
  return seg;
}
function originalSound(b: Block) {
  return (
    b.textRole === "sound" &&
    !b.workflowOrigin &&
    !b.bubbleLayout &&
    !b.inpaintExcluded &&
    !b.generatedLettering &&
    !b.rotationDeg &&
    b.sourceDirection === "horizontal" &&
    b.bboxSpace === "normalized_1000" &&
    !!b.renderBbox &&
    sameSoundFrame(b.bbox, b.renderBbox) &&
    /^([ぁ-ゖァ-ヺ]{2})\1$/u.test(b.sourceText.normalize("NFKC").trim())
  );
}

// An unrelated review may have been edited. The selected sound must still
// have its unique, active Hayai detector binding and no touching neighbour.
function linkedRegion(r: Review, b: Block) {
  if (r.contractVersion !== 3 || r.producer !== "hayai-regions-v1") return;
  const [link, dup] = r.resolvedRegions.filter((v) => v.blockId === b.id);
  if (!link || dup || r.dismissedRegionIds?.includes(link.regionId)) return;
  const region = r.regions.find((v) => v.id === link.regionId);
  if (
    !region ||
    region.sourceDetectionIds?.length !== 1 ||
    !sameSoundFrame(region.bbox, b.bbox)
  )
    return;
  return { region, id: region.sourceDetectionIds[0] };
}
function approved(page: Page, b: Block, owner: Rect, g: SoundGeometry) {
  const r = page.soundEffectReview;
  if (!r) return;
  const link = linkedRegion(r, b);
  if (!link) return;
  const { region, id } = link;
  const near = ({ bbox }: { bbox: Rect }) =>
    g.rectsTouchOrOverlap(owner, g.bboxToPixelRect(bbox, page));
  if (
    page.blocks.some((t) => t !== b && (t.id === b.id || near(t))) ||
    r.regions.some(
      (t) =>
        t !== region &&
        (t.id === region.id || t.sourceDetectionIds?.includes(id) || near(t)),
    ) ||
    r.resolvedRegions.some(
      (t) => t.blockId !== b.id && t.regionId === region.id,
    ) ||
    r.regionOverrides.some((t) => t.regionId === region.id || near(t)) ||
    r.manualRegions.some((t) => t.id === region.id || near(t))
  )
    return;
  return { id, score: region.detectorConfidence };
}

function detection(
  edit: RetrySoundEdit,
  b: Block,
  c: SoundWindows,
  g: SoundGeometry,
) {
  const seg = originalScan(edit);
  const owner = c.inpaintCompositeMasks[0],
    r = owner.bounds;
  if (!seg || r.w * r.h > 100000) return;
  const ref = approved(edit.page, b, r, g);
  if (!ref) return;
  const [mark, peer] = seg.detections.filter(
    ({ label, box: [x, y, right, bottom] }) =>
      label !== "panel" &&
      g.rectsTouchOrOverlap(r, { x, y, w: right - x, h: bottom - y }),
  );
  if (
    !mark ||
    peer ||
    Math.abs(mark.score - ref.score) > 0.000001 ||
    ref.id !== "F" + String(seg.detections.indexOf(mark) + 1).padStart(3, "0")
  )
    return;
  const ink = brushEvidence(mark, edit.page, c.inpaintWindowMasks[0], owner);
  if (ink && !ink.missing.some(Boolean)) return ink;
}

function neutral(bytes: Buffer, i: number, tolerance = 12) {
  const k = 4 * i,
    a = bytes[k],
    b = bytes[k + 1],
    c = bytes[k + 2];
  return (
    bytes[k + 3] === 255 && Math.max(a, b, c) - Math.min(a, b, c) <= tolerance
  );
}
type Field = {
  ink: Ink;
  frame: Rect;
  owner: Mask;
  pixel: (i: number) => number;
  model: Uint8Array;
  dark: Uint8Array;
};
function residual(f: Field, base: Buffer, result: Buffer) {
  const { ink, pixel, model, dark } = f;
  const { bounds: r, data } = f.owner;
  let total = 0,
    marks = 0,
    retained = 0,
    changed = 0;
  for (let i = 0; i < data.length; i++) {
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w),
      p = pixel(i);
    changed += Number(
      data[i] && Math.abs(base[4 * p + 1] - result[4 * p + 1]) >= 3,
    );
    const selected = ink.selected(x, y);
    if (selected !== ink.ink(x, y)) return false;
    if (!selected) continue;
    model[i] = 1;
    total++;
    if (!neutral(base, p)) return false;
    if (base[4 * p + 1] >= 146) continue;
    dark[i] = 1;
    marks++;
    if (result[4 * p + 1] < 146) retained++;
  }
  return (
    marks >= 22 &&
    marks <= 160 &&
    marks < total * 0.14 &&
    retained > 0.8 * marks &&
    changed > 0.04 * total
  );
}

function compact({ ink, frame, dark, owner: { bounds: r } }: Field) {
  const parts = ink.grid.components(dark, 1);
  if (parts.length !== 2) return false;
  const [a, b] = parts.map((p) => p.rect);
  const left = Math.min(a.x, b.x),
    top = Math.min(a.y, b.y),
    right = Math.max(a.x + a.w, b.x + b.w),
    bottom = Math.max(a.y + a.h, b.y + b.h);
  return (
    parts.every((p) => p.area >= 10) &&
    right - left <= frame.w * 0.22 &&
    bottom - top <= frame.h * 0.45 &&
    Math.min(left, top, r.w - right, r.h - bottom) >= 9 &&
    r.x + left >= frame.x + 5 &&
    r.x + right <= frame.x + frame.w - 5 &&
    r.y + top >= frame.y + 5 &&
    r.y + bottom <= frame.y + frame.h - 5
  );
}
function clearPaper(s: Buffer, p: number) {
  return neutral(s, p) && s[4 * p + 1] >= 228;
}
function isolated(edit: RetrySoundEdit, f: Field, target: Buffer, limit: Mask) {
  const { dark, ink, owner, pixel } = f,
    { working, options } = edit;
  const distance = ink.grid.distance(dark),
    allow = nativeInkSampler(limit);
  const mask = new Uint8Array(distance.length);
  const both = [working.bitmap, target];
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] > 8) continue;
    const p = pixel(i);
    if (options.protectedMask?.[p]) return;
    if (distance[i] > 4) {
      if (!both.every((s) => clearPaper(s, p))) return;
      continue;
    }
    if (!both.every((s) => neutral(s, p))) return;
    if (
      !owner.data[i] ||
      !allow(p % working.width, Math.floor(p / working.width))
    )
      return;
    if (!dark[i] && working.bitmap[4 * p + 1] < 146) return;
    mask[i] = 1;
  }
  return mask;
}

// Reconstruct only an independently predictable paper patch. Validate the
// whole accepted model composite with its original ownership and context.
function proposal(
  edit: RetrySoundEdit,
  target: Buffer,
  f: Field,
  patch: Uint8Array,
) {
  const { width: stride, height: rows, bitmap } = edit.working;
  const { bounds: r, data } = f.owner;
  const x = r.x - 24,
    y = r.y - 24,
    width = r.w + 48,
    height = r.h + 48;
  if (Math.min(x, y, stride - x - width, rows - y - height) < 0) return;
  const original = Buffer.alloc(width * height * 4),
    result = Buffer.alloc(original.length);
  const stencil = new Uint8Array(width * height),
    mask = new Uint8Array(stencil.length);
  for (let j = 0; j < height; j++) {
    const offset = 4 * ((j + y) * stride + x);
    bitmap.copy(original, j * width * 4, offset, offset + 4 * width);
    target.copy(result, j * width * 4, offset, offset + 4 * width);
  }
  const index = (i: number) =>
    (Math.floor(i / r.w) + 24) * width + (i % r.w) + 24;
  for (let i = 0; i < data.length; i++) {
    stencil[index(i)] = data[i];
    mask[index(i)] = patch[i];
  }
  const inkBounds = { x: 24, y: 24, w: r.w, h: r.h };
  const crop = { width, height, original, stencil, inkBounds };
  const paper = restorePredictableQwenBackground({ ...crop, stencil: mask });
  if (!paper) return;
  const changed: number[] = [];
  for (let i = 0; i < patch.length; i++) {
    if (!patch[i]) continue;
    const p = index(i),
      k = 4 * p;
    if (!clearPaper(paper, p)) return;
    if (result[k + 1] >= paper[k + 1] - 12) continue;
    paper.copy(result, k, k, k + 4);
    changed.push(i);
  }
  if (!unsupportedQwenPrediction(crop, result))
    return { changed, result, index };
}

function matchesSource(
  f: Field,
  patch: Uint8Array,
  source: Buffer,
  saved: Uint8Array,
  base: Buffer,
) {
  // Both halves of the repeated reading must have lost real original ink.
  const cleared = [0, 0],
    width = f.owner.bounds.w;
  for (let i = 0; i < patch.length; i++) {
    const p = f.pixel(i);
    if (patch[i] && source.readUInt32LE(4 * i) !== base.readUInt32LE(4 * p))
      return false;
    if (!f.model[i] || f.dark[i] || source[4 * i + 1] >= 146) continue;
    if (!saved[p] || !clearPaper(base, p) || !neutral(source, i, 20))
      return false;
    cleared[Number(i % width >= width / 2)]++;
  }
  const total = f.model.reduce((n, v) => n + v, 0);
  return (
    Math.min(...cleared) >= 0.15 * total &&
    cleared[0] + cleared[1] >= 0.5 * total
  );
}

async function confirm(
  edit: RetrySoundEdit,
  f: Field,
  patch: Uint8Array,
  c: SoundWindows,
  target: Buffer,
  fix: NonNullable<ReturnType<typeof proposal>>,
) {
  const { page, working, loadMaskArtifact, loadPageImage, options } = edit;
  if (!page.inpaintMaskPath || !loadMaskArtifact || !loadPageImage) return;
  const { width, height } = working;
  const { signal, decodeFallback } = options;
  const check = () => signal?.throwIfAborted();
  check();
  try {
    const saved = await loadMaskArtifact(page.inpaintMaskPath, width, height);
    check();
    const original = await loadPageImage(page.imagePath, decodeFallback);
    check();
    const size = original.getSize();
    if (size.width !== width || size.height !== height) return;
    const { x, y, w, h } = f.owner.bounds;
    const source = original.crop({ x, y, width: w, height: h }).toBitmap();
    if (source.length !== 4 * w * h) return;
    if (!matchesSource(f, patch, source, saved, working.bitmap)) return;
  } catch (_error) {
    // Missing proof leaves the accepted bitmap intact. Never swallow cancellation.
    check();
    return;
  }
  for (const i of fix.changed) {
    const p = f.pixel(i),
      k = 4 * fix.index(i);
    fix.result.copy(target, 4 * p, k, k + 4);
    c.pageMask[p] = 1;
  }
}

export function finishSoundResidue(
  edit: RetrySoundEdit,
  target: Buffer,
  c: SoundWindows,
  g: SoundGeometry,
) {
  if (!retry(edit) || !single(c)) return;
  const b = edit.page.blocks.find(
    (t) =>
      t.id === c.validationBlockIds[0] && t.id === edit.options.blockIds?.[0],
  );
  const limit = c.inpaintWindowConstraints[0];
  if (!b || !originalSound(b) || !limit) return;
  const ink = detection(edit, b, c, g);
  if (!ink) return;
  const owner = c.inpaintCompositeMasks[0],
    r = owner.bounds;
  const f: Field = {
    ink,
    owner,
    frame: g.bboxToPixelRect(b.bbox, edit.page, "center"),
    pixel: (i) =>
      (r.y + Math.floor(i / r.w)) * edit.working.width + r.x + (i % r.w),
    model: new Uint8Array(owner.data.length),
    dark: new Uint8Array(owner.data.length),
  };
  if (!residual(f, edit.working.bitmap, target) || !compact(f)) return;
  const patch = isolated(edit, f, target, limit);
  if (!patch) return;
  const fix = proposal(edit, target, f, patch);
  if (fix) return confirm(edit, f, patch, c, target, fix);
}
