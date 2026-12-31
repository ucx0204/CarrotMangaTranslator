import { preserveCrossingStripe } from "./ideogramCrossingStripe";
import { restoreBalloonPen } from "./ideogramBalloonPen";
import { finishManualTitle } from "./ideogramManualTitle";
import { preserveAdjacentColumn } from "./ideogramAdjacentColumn";
import {
  finishSoundResidue,
  unclaimed,
  type RetrySoundEdit,
} from "./ideogramSoundResidue";
import { repairLongVowel } from "./ideogramLongVowel";
import { measureWindowMaskedRegionChange } from "./fluxChangeStats";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { IllustratedTitleHint } from "./fluxWorkerTypes";
import { protectCrossingPen, protectReviewedPen } from "./ideogramCrossingPen";
import {
  finishReviewedBand,
  preserveTintedBand,
  tintedWindow,
} from "./ideogramTintedBand";
import {
  preserveSideCaption,
  hasSoundContext,
  sameSoundDetection,
  type SoundWindows as Selection,
  type CaptionOptions,
  type SoundGeometry,
} from "./ideogramSideCaption";
import { isIdeogramModel } from "../../shared/ideogramModels";
import type { MangaPage } from "../../shared/libraryTypes";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import {
  matchesMaterializedSource,
  normalizedSourceFrame,
  sameSoundFrame,
} from "../ideogramReviewedSound";
import type { PixelRect } from "./maskGeometry";
import type { InpaintingEngine } from "./inpaintingEngine";

type Block = MangaPage["blocks"][number];
export type SoundEdit = RetrySoundEdit & {
  options: { inpaintingEngine?: Pick<InpaintingEngine, "model"> };
  runner: {
    illustratedTitleOptions: (
      model: InpaintingEngine["model"],
      context: Selection,
    ) => { illustratedTitleWindows?: IllustratedTitleHint[] };
  };
};
type Input = SoundEdit["working"];

// A review keeps the detector geometry. User additions and overrides own
// their original selection, even when OCR sampled a wider pixel rectangle.
function authoredFrame(page: MangaPage, block: Block) {
  const source =
    block.bboxSpace === "pixels"
      ? normalizedSourceFrame(page, block)
      : block.bbox;
  const review = page.soundEffectReview;
  const binding = review?.resolvedRegions.find((r) => r.blockId === block.id);
  if (!review || !binding)
    return block.workflowOrigin?.geometryKey === workflowRegionKey(page, block)
      ? undefined
      : source;
  return approvedSource(page, block, binding.regionId, review, source);
}
function approvedSource(
  page: MangaPage,
  block: Block,
  id: string,
  review: NonNullable<MangaPage["soundEffectReview"]>,
  source: Block["bbox"],
) {
  const original = review.regions.find((r) => r.id === id);
  const manual =
    review.manualRegions.find((r) => r.id === id) ??
    review.regionOverrides.find((r) => r.regionId === id);
  const region = manual ?? original;
  if (!region || block.bboxSpace === "pixels") return source;
  if (
    sameSoundFrame(source, region.bbox) ||
    matchesMaterializedSource(page, block, region.bbox)
  )
    return manual?.bbox;
  return source;
}

function manualFrames(
  page: MangaPage,
  context: Selection,
  project: SoundGeometry["bboxToPixelRect"],
) {
  const boxes: { box: PixelRect; block: Block }[] = [];
  const selected = new Set(context.validationBlockIds);
  for (const b of page.blocks) {
    if (!selected.has(b.id)) continue;
    if (b.textRole !== "sound") return;
    const frame = authoredFrame(page, b);
    if (!frame) return;
    boxes.push({ box: project(frame, page, "center"), block: b });
  }
  if (boxes.length && boxes.length === selected.size)
    return boxes.sort((a, b) => a.box.x - b.box.x);
}

function allowedContext(o: CaptionOptions, c: Selection) {
  return !hasSoundContext(o) || (singleWindow(c) && sameSoundDetection(o, c));
}
function fresh({ page, options: o }: SoundEdit, c: Selection) {
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !!o.typographySegmentation &&
    allowedContext(o, c) &&
    !Object.keys(o.sourceEraseConstraintsByBlock ?? {}).length &&
    !Object.keys(o.sharedInpaintGroupIdsByBlock ?? {}).length &&
    !o.bubbleLayoutConstraintBlockIds?.length
  );
}
function untouched(block: Block, bubble: boolean) {
  return !(
    bubble ||
    block.bubbleLayout ||
    block.generatedLettering ||
    block.inpaintExcluded ||
    block.rotationDeg ||
    !block.sourceText?.trim() ||
    block.workflowOrigin
  );
}
function singleWindow(c: Selection, hints?: IllustratedTitleHint[]) {
  const owner = c.inpaintCompositeMasks[0];
  return (
    // A measured paper patch needs validation but has no model window.
    c.validationBlockIds.length === 1 &&
    c.inpaintCompositeMasks.length === 1 &&
    !hints?.[0] &&
    !c.coverChecks &&
    c.inpaintWindowGroupIds[0]?.length === 0 &&
    c.inpaintWindowMasks[0] === owner &&
    c.inpaintWindowConstraints[0] === owner &&
    c.inpaintCompositeFeatherPx[0] === 0
  );
}
function brushWindow(c: Selection, i: number, hint?: IllustratedTitleHint) {
  return (
    hint === "brush" &&
    c.inpaintWindowConstraints[i] === c.inpaintCompositeMasks[i] &&
    !c.inpaintCompositeFeatherPx[i]
  );
}
function restoreLetters(...args: Parameters<typeof repairLongVowel>) {
  const [image, c, page, block, options, geometry, hits, hint] = args;
  if (hint !== "lettering") return repairLongVowel(...args);
  if (hits) return;
  preserveAdjacentColumn(image, c, page, block, options, geometry);
}
function restoreSingle(...args: Parameters<typeof preserveSideCaption>) {
  if (hasSoundContext(args[4])) return preserveCrossingStripe(...args);
  preserveSideCaption(...args);
}
function restoreInk(
  { page, options, working }: SoundEdit,
  { box, block }: { box: PixelRect; block: Block },
  c: Selection,
  result: Buffer,
  hints: IllustratedTitleHint[] | undefined,
  geometry: SoundGeometry,
) {
  const i = c.validationBlockIds.indexOf(block.id);
  const owner = c.inpaintCompositeMasks[i],
    seg = options.typographySegmentation;
  if (!seg || !untouched(block, c.inpaintSpeechBubbleWindows[i])) return;
  const hits = seg.detections.filter(
    ({ label, box: [x, y, r, b] }) =>
      label !== "panel" &&
      x < box.x + box.w &&
      y < box.y + box.h &&
      r > box.x &&
      b > box.y,
  );
  if (hits.length && hasSoundContext(options)) return;
  const hint = hints?.[i];
  const image = {
    box,
    source: working.bitmap,
    result,
    width: page.width,
    height: page.height,
    mask: c.pageMask,
  };
  if (c.validationWindowMasks[i] !== owner) {
    restoreLetters(image, c, page, block, options, geometry, hits.length, hint);
    return;
  }
  if (!hits.length) {
    if (tintedWindow(c, i)) preserveTintedBand(image, owner);
    if (singleWindow(c, hints))
      restoreSingle(image, owner, page, block, options, geometry);
  }
  if (hits.length === 1 && brushWindow(c, i, hint))
    protectCrossingPen(image, c.inpaintWindowMasks[i], owner, hits[0], page);
}

type Rim = { depth: number; light: number; length: number };
function fade(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return 1 - t * t * (3 - 2 * t);
}
function dim(bitmap: Buffer, i: number) {
  return Math.min(bitmap[i * 4], bitmap[i * 4 + 1], bitmap[i * 4 + 2]);
}
// End the halo sooner on either side of a protected stroke. Cross-column
// averaging avoids a visible stripe at every one-pixel step in the mask.
function falloff(rim: Rim[], radius: number) {
  for (const [x, col] of rim.entries()) {
    let distance = 3 * radius;
    for (
      let j = Math.max(0, x - distance);
      j < Math.min(rim.length, x + 3 * radius);
      j++
    ) {
      const other = rim[j];
      if (other.depth && other.light > 0.65)
        distance = Math.min(distance, Math.abs(j - x));
    }
    col.length = radius * (0.45 + 0.65 * fade(distance / (2.1 * radius)));
    if (distance === 3 * radius) col.light = 0;
  }
}
function rimGain(rim: Rim[], x: number, y: number) {
  const reach = Math.round(0.8 * (y - rim[x].depth) + 2);
  let light = 0,
    weight = 0;
  for (
    let u = Math.max(0, x - reach);
    u < Math.min(rim.length, x + reach + 1);
    u++
  ) {
    const c = rim[u],
      w = reach + 1 - Math.abs(x - u);
    weight += w;
    light += w * c.light * fade((y - c.depth + 1) / (c.length + 1));
  }
  return light / weight;
}
// Reconstruct a fading white halo only on the inside of the measured
// edge, using the adjacent paper brightness and the generated background.
function fadeTitleEdge(
  input: Input,
  result: Buffer,
  mask: Uint8Array,
  owner: Mask,
  radius: number,
) {
  const { width, bitmap: s } = input,
    { bounds: b, data } = owner;
  if (!b.y) return;
  const pixel = (x: number, y: number) => (b.y + y) * width + b.x + x;
  const rim = Array.from({ length: b.w }, (_, x) => {
    let depth = 0;
    while (depth < 2 * radius && !data[depth * b.w + x]) depth++;
    const i = pixel(x, depth),
      paper = Math.max(dim(s, i - width), dim(s, pixel(x, -1))),
      ground = dim(result, i);
    const light =
      depth < 2 * radius && paper > Math.max(80, ground + 3)
        ? (paper - ground) / (255 - ground)
        : 0;
    return { depth, light, length: radius };
  });
  falloff(rim, radius);
  for (const [x, { depth }] of rim.entries()) {
    if (depth === 2 * radius) continue;
    for (let y = depth; y < depth + 2 * radius; y++) {
      const i = pixel(x, y);
      if (!mask[i] || !data[y * b.w + x]) continue;
      const alpha = rimGain(rim, x, y);
      for (let k = 4 * i; k < 4 * i + 3; k++)
        result[k] = Math.round(result[k] + alpha * (255 - result[k]));
    }
  }
}

type Frame = { box: PixelRect; block: Block };
function changedTitle(
  row: Frame,
  frames: Frame[],
  context: Selection,
  input: Input,
  target: Buffer,
  touch: SoundGeometry["rectsTouchOrOverlap"],
) {
  const check = context.coverChecks?.get(row.block.id);
  if (!check) return true;
  const i = context.validationBlockIds.indexOf(row.block.id);
  const owner = context.inpaintCompositeMasks[i];
  if (
    frames.some(
      (p) =>
        p !== row &&
        (touch(p.box, row.box) ||
          touch(p.box, context.validationWindowMasks[i].bounds)),
    )
  )
    return true;
  const delta = measureWindowMaskedRegionChange(
    input.bitmap,
    target,
    input.width,
    check.ink,
    false,
  );
  // Roll back just this edit before ordinary page validation. A prior
  // inpainted bitmap is the baseline and successful siblings stay intact.
  if (delta.changedRatio < 0.01)
    return !!check.protectedOnly && !unclaimed(check.ink, owner);
  if (check.blend)
    fadeTitleEdge(input, target, context.pageMask, owner, check.blend);
  return true;
}
function restoreOutside(
  boxes: PixelRect[],
  input: Input,
  target: Buffer,
  mask: Uint8Array,
) {
  const { width, height, bitmap } = input;
  function keep(from: number, to: number) {
    if (to <= from) return;
    bitmap.copy(target, 4 * from, 4 * from, 4 * to);
    mask.fill(0, from, to);
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let edge = 0;
    for (const b of boxes) {
      if (y < b.y || y >= b.y + b.h) continue;
      keep(row + edge, row + b.x);
      edge = Math.max(edge, b.x + b.w);
    }
    keep(row + edge, row + width);
  }
}

// Clip authored edits to their original frames. A verified automatic brush
// can give back original ink in its margin without clipping the whole edit.
// Leave measurement, model and validation masks unchanged in both paths.
export function limitSoundEdit(
  edit: SoundEdit,
  target: Buffer,
  context: Selection,
  geometry: SoundGeometry,
) {
  const { page, options, working: input } = edit;
  const model = options.inpaintingEngine?.model;
  if (
    !isIdeogramModel(model) ||
    input.width !== page.width ||
    input.height !== page.height
  )
    return;
  restoreBalloonPen(edit, target, context, geometry);
  const frames = manualFrames(page, context, geometry.bboxToPixelRect);
  if (!frames) {
    if (fresh(edit, context))
      return protectReviewedPen(edit, target, context, geometry);
    return finishSoundResidue(edit, target, context, geometry);
  }
  if (
    fresh(edit, context) &&
    frames.length === context.inpaintCompositeMasks.length
  ) {
    const hints = edit.runner.illustratedTitleOptions(
      model,
      context,
    ).illustratedTitleWindows;
    for (const row of frames) {
      if (
        frames.some(
          (peer) =>
            peer !== row && geometry.rectsTouchOrOverlap(peer.box, row.box),
        )
      )
        continue;
      restoreInk(edit, row, context, target, hints, geometry);
    }
  }
  restoreOutside(
    frames
      .filter((r) =>
        changedTitle(
          r,
          frames,
          context,
          input,
          target,
          geometry.rectsTouchOrOverlap,
        ),
      )
      .map((r) => r.box),
    input,
    target,
    context.pageMask,
  );
  return (
    finishManualTitle(edit, frames, target, context, geometry) ??
    finishReviewedBand(edit, frames, target, context, geometry)
  );
}
