import {
  tryPaperStop,
  tryRestoreMark,
} from "../runtimeSupport/nativePrintNoise";
import { finishCopiedDialogueStrokes } from "./copiedDialogueStrokes";
import { trailingDialoguePause } from "./dialoguePause";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import { levelWhitePaper } from "./dialogueWhitePaper";
import { maskComponents } from "./rasterMasks";
import { usesTypographyInpainting } from "../../shared/inpaintingSettingsTypes";
import type { SoundEdit } from "./ideogramSoundScope";
import { findDialogueMarks } from "./dialoguePaperMarks";
import { finishDialogueContour } from "./dialogueContour";
import { finishCrossedBalloon } from "./crossedBalloonPaper";
import { finishSharedTips, selectedPaper } from "./sharedBalloonTips";

type PaperStop = {
  bounds: PixelRect;
  data: Uint8Array;
  pixels: Uint8Array;
  stem: number[];
};
/** Repair a detached dot only after its paired exclamation stroke was removed. */
export function measuredPaperStop(
  bitmap: Buffer,
  stride: number,
  word: PixelRect,
  owner: InpaintingWindowMask,
  text: string,
): PaperStop | undefined {
  if (
    !/[!！]\s*$/u.test(text) ||
    word.h < word.w ||
    word.w < 12 ||
    word.w * word.h > 45000
  )
    return;
  const fast = tryPaperStop(bitmap, stride, word, owner);
  if (fast !== undefined) return fast ?? undefined;
  const ink = new Uint8Array(word.w * word.h);
  for (let i = 0; i < ink.length; i++) {
    const at =
      4 * ((word.y + Math.floor(i / word.w)) * stride + word.x + (i % word.w));
    ink[i] = Number(Math.max(bitmap[at], bitmap[at + 1], bitmap[at + 2]) < 138);
  }
  const parts = maskComponents(ink, word.w, word.h, 3);
  for (const dot of parts) {
    const d = dot.rect;
    if (!isTerminalDot(d, word)) continue;
    const stem = parts.find(
      ({ rect: r }) =>
        r.h >= 2.5 * d.h &&
        r.h <= 8 * d.h &&
        r.w <= 4 * d.w &&
        r.y + r.h <= d.y &&
        d.y - r.y - r.h < 2.8 * d.h &&
        Math.abs(r.x + r.w / 2 - (d.x + d.w / 2)) < 1.9 * d.w,
    );
    if (!stem) continue;
    const points = Array.from(stem.data, (on, i) =>
      on
        ? (word.y + stem.rect.y + Math.floor(i / stem.rect.w)) * stride +
          word.x +
          stem.rect.x +
          (i % stem.rect.w)
        : -1,
    ).filter((i) => i >= 0);
    const patch = sampleStop(
      bitmap,
      stride,
      { ...d, x: word.x + d.x, y: word.y + d.y },
      owner,
      points,
    );
    if (patch) return patch;
  }
}

function sampleStop(
  bitmap: Buffer,
  stride: number,
  d: PixelRect,
  owner: InpaintingWindowMask,
  stem: number[],
) {
  const bounds = { x: d.x - 2, y: d.y - 2, w: d.w + 4, h: d.h + 4 },
    o = owner.bounds;
  if (
    bounds.x < 1 ||
    bounds.y < 1 ||
    bounds.x + bounds.w >= stride ||
    bounds.y + bounds.h >= bitmap.length / (4 * stride)
  )
    return;
  const colour = paperAroundStop(bitmap, stride, bounds);
  if (!colour) return;
  const data = new Uint8Array(bounds.w * bounds.h),
    pixels = new Uint8Array(3 * data.length);
  for (let i = 0; i < data.length; i++) {
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (
      x < o.x ||
      y < o.y ||
      x >= o.x + o.w ||
      y >= o.y + o.h ||
      !owner.data[(y - o.y) * o.w + x - o.x]
    )
      continue;
    data[i] = 1;
    pixels.set(colour, 3 * i);
  }
  return { bounds, data, pixels, stem };
}

export function finishPaperStop(
  patch: PaperStop,
  bitmap: Buffer,
  stride: number,
) {
  const bright = patch.stem.filter((i) => bitmap[4 * i + 1] > 200).length;
  if (bright < 0.88 * patch.stem.length) return;
  const { bounds, data, pixels } = patch;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const at =
      4 *
      ((bounds.y + Math.floor(i / bounds.w)) * stride +
        bounds.x +
        (i % bounds.w));
    if (bitmap[at + 1] >= pixels[3 * i + 1] - 6) continue;
    for (let k = 0; k < 3; k++) bitmap[at + k] = pixels[3 * i + k];
  }
}

function isTerminalDot(d: PixelRect, word: PixelRect) {
  return (
    d.y >= word.h * 0.65 &&
    Math.max(d.w, d.h) <= 7 &&
    Math.max(d.w, d.h) <= 1.75 * Math.min(d.w, d.h)
  );
}

function paperAroundStop(bitmap: Buffer, stride: number, bounds: PixelRect) {
  const channel: number[][] = [[], [], []];
  for (let y = -1; y <= bounds.h; y++)
    for (let x = -1; x <= bounds.w; x++) {
      if (x >= 0 && y >= 0 && x < bounds.w && y < bounds.h) continue;
      const at = 4 * ((bounds.y + y) * stride + bounds.x + x);
      channel.forEach((values, k) => values.push(bitmap[at + k]));
    }
  const paper = channel.map((values) => values.sort((a, b) => a - b));
  if (
    paper.some(
      (v) =>
        v[Math.floor(v.length * 0.15)] < 185 ||
        v[Math.ceil(v.length * 0.85)] - v[Math.floor(v.length * 0.15)] > 26,
    )
  )
    return;
  return paper.map((v) => v[v.length >> 1]);
}

export type PaperEdit = SoundEdit;

type Mark = InpaintingWindowMask & { spread: number };

// A letter beside a drawing can fail the whole-letter paper check even
// when the very last pixels of its stroke lie on isolated white paper.
// Only inspect a connected, already validated print component. An entire
// punctuation mark or a new model artifact never qualifies as a tip.
function tipBounds(
  { bounds: b, data }: Mark,
  original: Buffer,
  result: Buffer,
  mask: Uint8Array,
  width: number,
) {
  let l = b.w,
    r = -1,
    t = b.h,
    bottom = -1,
    count = 0,
    erased = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = i % b.w,
      y = Math.floor(i / b.w);
    const at = (b.y + y) * width + b.x + x;
    const old = original[4 * at + 1],
      now = result[4 * at + 1];
    if (old < 155 && now > 225) erased += Number(!!mask[at]);
    if (now >= 202 || old >= 202) continue;
    count++;
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    bottom = Math.max(bottom, y);
  }
  if (count < 3 || erased < 12 * count || r - l >= 4 || bottom - t >= 4) return;
  return {
    x: b.x + l - 2,
    y: b.y + t - 2,
    w: r - l + 5,
    h: bottom - t + 5,
  };
}

function survivingTip(
  mark: Mark,
  original: Buffer,
  result: Buffer,
  mask: Uint8Array,
  width: number,
) {
  const bounds = tipBounds(mark, original, result, mask, width);
  if (!bounds) return;
  const { bounds: b, data, spread } = mark;
  const tip = new Uint8Array(bounds.w * bounds.h);
  for (let i = 0; i < tip.length; i++) {
    const x = bounds.x - b.x + (i % bounds.w),
      y = bounds.y - b.y + Math.floor(i / bounds.w);
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
    tip[i] = data[y * b.w + x];
    const at = 4 * ((b.y + y) * width + b.x + x) + 1;
    if (result[at] < 229 && (!tip[i] || original[at] >= 229)) return;
  }
  return { bounds, data: tip, spread };
}

function nearWhite(paper: number[]) {
  const lo = Math.min(...paper);
  return lo >= 248 && Math.max(...paper) - lo <= 3;
}

function restoreMark(
  mark: Mark,
  bitmap: Buffer,
  mask: Uint8Array,
  width: number,
  original?: Buffer,
): void {
  const { bounds: b } = mark;
  if (!surrounded(b, width, mask.length / width)) return;
  if (tryRestoreMark(mark, bitmap, mask, width, original)) return;
  const paper = paperAroundStop(bitmap, width, b);
  if (!paper || !nearWhite(paper)) {
    const tip = original && survivingTip(mark, original, bitmap, mask, width);
    if (tip) restoreMark(tip, bitmap, mask, width);
    return;
  }
  paintPunctuation(mark, bitmap, mask, width, paper);
}
function paintPunctuation(
  mark: Mark,
  bitmap: Buffer,
  mask: Uint8Array,
  width: number,
  paper: number[],
) {
  const { bounds: b, data, spread } = mark;
  const targets: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const at = (b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w);
    const j = 4 * at;
    const lo = Math.min(bitmap[j], bitmap[j + 1], bitmap[j + 2]);
    const hi = Math.max(bitmap[j], bitmap[j + 1], bitmap[j + 2]);
    if (bitmap[j + 3] !== 255 || hi - lo > spread) return;
    if (hi < paper[1] - 1) targets.push(at);
  }
  for (const at of targets) {
    mask[at] = 1;
    bitmap.set(paper, at * 4);
  }
}

function surrounded(b: PixelRect, width: number, height: number) {
  return b.x >= 1 && b.y >= 1 && b.x + b.w < width && b.y + b.h < height;
}

function segmentationFor({ page, options, working }: PaperEdit) {
  const segmentation = options.typographySegmentation;
  if (
    usesTypographyInpainting(options.inpaintingEngine?.model) &&
    segmentation?.imageWidth === page.width &&
    segmentation.imageHeight === page.height &&
    working.width === page.width &&
    working.height === page.height
  )
    return segmentation;
}

// Run after both the model and measured patches. A surviving mark is only
// actionable when ink belonging to the same dialogue was actually erased.
export function finishDialogueMarks(
  edit: PaperEdit,
  result: Buffer,
  context: Parameters<typeof finishSharedTips>[2],
) {
  finishSharedTips(edit, result, context);
  const { page, options, working } = edit;
  const segmentation = segmentationFor(edit);
  if (!segmentation) return;
  for (const block of page.blocks) {
    const owner = selectedPaper(options, block, context.validationBlockIds);
    if (!owner) {
      const input = {
        edit,
        result,
        block,
        validationBlockIds: context.validationBlockIds,
        validationWindowMasks: context.validationWindowMasks,
      };
      finishCopiedDialogueStrokes(input, context.pageMask);
      for (const mark of trailingDialoguePause(input))
        restoreMark(mark, result, context.pageMask, page.width);
      continue;
    }
    const field = {
      page,
      block,
      owner,
      segmentation,
      result,
      original: working.bitmap,
      changed: context.pageMask,
      measured: context.measuredPaper?.find((m) => m.blockId === block.id)
        ?.patch,
      protectedMask: options.protectedMask,
      active: context.validationBlockIds,
      owners: options.sourceEraseConstraintsByBlock,
      groups: options.sharedInpaintGroupIdsByBlock,
    };
    levelWhitePaper(field);
    finishDialogueContour(field);
    if (owner.outlinedReading) {
      finishCrossedBalloon(field, owner.outlinedReading);
      continue;
    }
    const marks = findDialogueMarks(field);
    for (const mark of marks)
      restoreMark(mark, result, context.pageMask, page.width, working.bitmap);
  }
}
