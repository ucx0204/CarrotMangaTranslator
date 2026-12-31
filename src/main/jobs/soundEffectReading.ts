import { tryReadingStrokes } from "../runtimeSupport/nativeSound";
import { isolateTitleReading } from "./soundEffectTitleReading";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  normalizedRegionToPixelRect,
  type PixelRect,
} from "../../shared/region";
import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import { isMaskContourPixel } from "../inpainting/qwenHollowSound";
import { enclosedParts } from "../inpainting/qwenSmallSound";
import { bboxContainmentRatio } from "../pipeline/overlayOcrGeometryMath";
import type { TranslationOptions } from "../settings/appSettingsTypes";
import { getLegacyGemmaPresetForVramMode } from "../settings/gemmaModelPresets";

type Shape = ReturnType<typeof enclosedParts>[number];
type Field = {
  data: Buffer;
  width: number;
  height: number;
  target: PixelRect;
  speech: PixelRect;
};

function supportsReading(options: TranslationOptions) {
  if (
    options.modelProvider !== "gemma" ||
    options.modelSource !== "huggingface" ||
    options.targetLanguage !== "ko" ||
    options.sourceLanguage !== "auto" ||
    options.gemmaVramMode !== "economy26b"
  )
    return false;
  const preset = getLegacyGemmaPresetForVramMode(options.gemmaVramMode);
  return (
    options.modelRepo === preset.modelRepo &&
    options.modelFile === preset.modelFile &&
    options.mmprojRepo === preset.mmprojRepo &&
    options.mmprojFile === preset.mmprojFile
  );
}

function reviewed(page: MangaPage, region: SoundEffectReviewRegion) {
  const review = page.soundEffectReview;
  if (
    !review ||
    review.contractVersion !== 3 ||
    review.resolvedRegions.some((r) => r.regionId === region.id) ||
    review.dismissedRegionIds?.includes(region.id)
  )
    return false;
  const stored =
    review.manualRegions.find((r) => r.id === region.id) ??
    (review.regions.some((r) => r.id === region.id) &&
      review.regionOverrides.find((r) => r.regionId === region.id));
  const b = region.bbox;
  return (
    stored &&
    stored.bbox.x === b.x &&
    stored.bbox.y === b.y &&
    stored.bbox.w === b.w &&
    stored.bbox.h === b.h
  );
}

function unchanged(page: MangaPage, block: MangaPage["blocks"][number]) {
  return (
    block.textRole === "ordinary" &&
    block.sourceText.trim() &&
    !block.inpaintExcluded &&
    !block.imageGenerationBlocked &&
    block.workflowOrigin?.geometryKey === workflowRegionKey(page, block)
  );
}

const otherScript =
  /[^\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Common}\p{Script=Inherited}]/u;
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Han-only dialogue is ambiguous under automatic source-language selection.
// Punctuation alone can be a neighbouring reaction but gives no script evidence.
function ambiguousScript(text: string) {
  if (!/\p{Letter}/u.test(text)) return false;
  return !kana.test(text) || otherScript.test(text);
}

// A manually drawn box may enclose a separate balloon. Count only independent
// OCR readings outside the selection as evidence for the source script.
function innerWord(page: MangaPage, target: PixelRect) {
  let speech: PixelRect | undefined;
  const readings: PixelRect[] = [];
  for (const block of page.blocks) {
    if (block.bboxSpace !== "normalized_1000") return;
    const box = normalizedRegionToPixelRect(block.bbox, page, 1);
    const inside = bboxContainmentRatio(box, target);
    if (ambiguousScript(block.sourceText)) return;
    if (inside > 0) {
      if (
        speech ||
        inside !== 1 ||
        !unchanged(page, block) ||
        !compact(box, target)
      )
        return;
      speech = box;
    } else if (kana.test(block.sourceText) && unchanged(page, block))
      readings.push(box);
  }
  return readings.some((box) => !bboxContainmentRatio(box, readings[0]))
    ? speech
    : undefined;
}

function compact(r: PixelRect, b: PixelRect) {
  return r.w <= 0.4 * b.w && r.h <= 0.4 * b.h && r.w * r.h <= 0.06 * b.w * b.h;
}

// A thin printed outline is visible in luma even on a tinted page. Solid
// black strokes must be dark in all three channels.
function inkField(f: Field, outline: boolean) {
  const { width, height, data } = f;
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    const k = 4 * i;
    if (data[k + 3] !== 255) return;
    ink[i] = Number(
      outline
        ? data[k] + 2 * data[k + 1] + data[k + 2] < 4 * 152
        : Math.max(data[k], data[k + 1], data[k + 2]) < 100,
    );
  }
  return ink;
}

function offset(r: PixelRect, width: number, i: number) {
  return (r.y + Math.floor(i / r.w)) * width + r.x + (i % r.w);
}

function solid(p: Shape, f: Field) {
  const { rect: r, data, area } = p;
  if (Math.min(r.w, r.h) < 10 || Math.max(r.w, r.h) > 14 * Math.min(r.w, r.h))
    return;
  let total = 0,
    black = 0,
    core = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const k = 4 * offset(r, f.width, i);
    const v = Math.max(f.data[k], f.data[k + 1], f.data[k + 2]);
    total += v;
    black += Number(v < 20);
    core += Number(!isMaskContourPixel(data, r.w, i));
  }
  if (total <= 18 * area && black >= 0.72 * area && core >= 0.5 * area)
    return p;
}

function closed(r: PixelRect, f: Field) {
  return (
    Math.min(r.w, r.h) >= 9 &&
    r.x > 0 &&
    r.y > 0 &&
    r.x + r.w < f.width &&
    r.y + r.h < f.height
  );
}

// Keep the outer contour of an outlined stroke only when the interior is
// consistently white. A line that continues into the margin is ambiguous.
function hollow(p: Shape, f: Field) {
  const { rect: r, area } = p;
  if (!closed(r, f)) return;
  const filled = fillEnclosedMaskHoles(p.data, r.w, r.h);
  let tone = 0,
    white = 0,
    total = 0;
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i]) continue;
    total++;
    const k = 4 * offset(r, f.width, i);
    if (p.data[i]) tone += Math.max(f.data[k], f.data[k + 1], f.data[k + 2]);
    else
      white += Number(Math.min(f.data[k], f.data[k + 1], f.data[k + 2]) >= 220);
  }
  if (
    tone > 50 * area ||
    area > 0.76 * total ||
    white < 0.82 * (total - area) ||
    total > 0.86 * r.w * r.h
  )
    return;
  return { rect: r, data: filled, area: total };
}

function spans(parts: Shape[], b: PixelRect) {
  if (parts.length < 5 || parts.length > 24) return false;
  const x = Math.min(...parts.map((p) => p.rect.x));
  const y = Math.min(...parts.map((p) => p.rect.y));
  const right = Math.max(...parts.map((p) => p.rect.x + p.rect.w));
  const bottom = Math.max(...parts.map((p) => p.rect.y + p.rect.h));
  const area = parts.reduce((n, p) => n + p.area, 0);
  return (
    right - x >= 0.8 * b.w &&
    bottom - y >= 0.8 * b.h &&
    area >= 0.04 * b.w * b.h &&
    area <= 0.36 * b.w * b.h
  );
}

function measure(f: Field, filled: boolean) {
  const ink = inkField(f, filled);
  if (!ink) return;
  const { width, height, target, speech } = f;
  const minArea = Math.max(60, target.w * target.h * (filled ? 0.0005 : 0.001));
  const parts: Shape[] = [];
  // The shared selector traces connected strokes on the whole crop.
  // Here 1 denotes ink, and an inset of zero keeps strokes on the selection edge.
  const bounds = { x: 0, y: 0, w: width, h: height };
  const field = { gray: ink, bounds, rect: target };
  for (const p of enclosedParts(field, 1, true, 0)) {
    if (p.area < minArea || bboxContainmentRatio(p.rect, speech) > 0) continue;
    const stroke = filled ? hollow(p, f) : solid(p, f);
    if (stroke) parts.push(stroke);
  }
  if (!spans(parts, target)) return;
  return separateStrokes(f, ink, parts);
}

function separateStrokes(
  { width, target }: Field,
  ink: Uint8Array,
  parts: Shape[],
) {
  const mask = new Uint8Array(ink.length);
  for (const p of parts) {
    for (let i = 0; i < p.data.length; i++) {
      if (p.data[i]) mask[offset(p.rect, width, i)] = 1;
    }
  }
  // Ordinary lettering on plain paper needs no separation. Only replace
  // the crop when substantial artwork remains outside the measured strokes.
  let scene = 0;
  for (let i = 0; i < target.w * target.h; i++) {
    const k = offset(target, width, i);
    if (ink[k] && !mask[k]) scene++;
  }
  if (scene >= 0.15 * target.w * target.h) return mask;
}

function silhouette(f: Field) {
  const native = tryReadingStrokes(f.data, f.width, f.target, f.speech);
  const mask =
    native === undefined ? (measure(f, false) ?? measure(f, true)) : native;
  if (!mask) return;
  const output = Buffer.alloc(mask.length * 4, 255);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const k = 4 * i;
    output[k] = output[k + 1] = output[k + 2] = 0;
  }
  return output;
}

// Include both the integer crop and every partly selected pixel. Flooring the
// origin and rounding the width alone can lose the last fractional column.
function cover(
  page: MangaPage,
  bbox: SoundEffectReviewRegion["bbox"],
  minimum: number,
) {
  const { x, y, w, h } = bbox;
  if (
    ![x, y, w, h].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    w <= 0 ||
    h <= 0 ||
    x + w > 1000 ||
    y + h > 1000
  )
    return;
  const box = normalizedRegionToPixelRect(bbox, page, minimum);
  const left = Math.min(box.x, Math.floor((x * page.width) / 1000));
  const top = Math.min(box.y, Math.floor((y * page.height) / 1000));
  return {
    x: left,
    y: top,
    w: Math.max(box.x + box.w, Math.ceil(((x + w) * page.width) / 1000)) - left,
    h: Math.max(box.y + box.h, Math.ceil(((y + h) * page.height) / 1000)) - top,
  };
}

function soleManualRegion(page: MangaPage, region: SoundEffectReviewRegion) {
  const review = page.soundEffectReview;
  return (
    review?.producer === "hayai-regions-v1" &&
    review.manualRegions.length === 1 &&
    review.manualRegions[0].id === region.id &&
    review.manualRegions[0].detectorConfidence === 1 &&
    !review.regions.length &&
    !review.regionOverrides.length &&
    !review.resolvedRegions.length &&
    !review.dismissedRegionIds?.length
  );
}

function currentTitle(page: MangaPage, region: SoundEffectReviewRegion) {
  const ocr = page.pageWorkflow?.steps.ocr;
  return (
    soleManualRegion(page, region) &&
    region.detectorConfidence === 1 &&
    !region.recognizedText &&
    !region.sourceDetectionIds?.length &&
    (page.analysisStatus === "idle" || page.analysisStatus === "completed") &&
    ocr?.status === "completed" &&
    ocr.outputKey === workflowStageKey(page, "ocr")
  );
}

function validResize(
  page: MangaPage,
  crop: PixelRect,
  width: number,
  height: number,
) {
  return (
    [
      width,
      height,
      page.width,
      page.height,
      crop.x,
      crop.y,
      crop.w,
      crop.h,
    ].every(Number.isSafeInteger) &&
    width > crop.w &&
    height > crop.h &&
    crop.x >= 0 &&
    crop.y >= 0 &&
    crop.w > 0 &&
    crop.h > 0 &&
    crop.x + crop.w <= page.width &&
    crop.y + crop.h <= page.height
  );
}

// A Han-only fragment is ambiguous. Require a second independent
// kana-and-Han reading when one is present.
function japaneseTitleContext(page: MangaPage, target: PixelRect) {
  const readings: PixelRect[] = [];
  let ambiguous = false;
  for (const block of page.blocks) {
    if (!unchanged(page, block) || block.bboxSpace !== "normalized_1000")
      return;
    const box = cover(page, block.bbox, 1);
    if (!box || bboxContainmentRatio(box, target) > 0) return;
    const text = block.sourceText.normalize("NFKC");
    if (otherScript.test(text)) return;
    if (/\p{Script=Han}/u.test(text)) {
      if (kana.test(text)) readings.push(box);
      else ambiguous = true;
    }
  }
  return ambiguous
    ? readings.some((box) => !bboxContainmentRatio(box, readings[0]))
    : readings.length > 0;
}

// Restrict this cue to a prominent hand-drawn selection. The size alone
// is insufficient without independent text and the neighbouring print.
function titleSelection(page: MangaPage, region: SoundEffectReviewRegion) {
  if (!currentTitle(page, region)) return;
  const target = cover(page, region.bbox, 2);
  if (!target || target.w * target.h * 32 < page.width * page.height) return;
  if (japaneseTitleContext(page, target)) return target;
}

// Only the model's reading image uses these isolated strokes. The page,
// the marked context image and the selected erase area remain unchanged.
export function isolateSoundReading(
  page: MangaPage,
  region: SoundEffectReviewRegion,
  options: TranslationOptions | undefined,
  crop: PixelRect,
  image: { width: number; height: number; toBitmap: () => Buffer },
) {
  if (!options || !supportsReading(options) || !reviewed(page, region)) return;
  const { width, height } = image;
  if (width * height > 1_000_000) return;
  if (width !== crop.w || height !== crop.h) {
    if (!validResize(page, crop, width, height)) return;
    const title = titleSelection(page, region);
    return title && isolateTitleReading(crop, title, image);
  }
  const target = normalizedRegionToPixelRect(region.bbox, page, 2);
  const speech = innerWord(page, target);
  if (!speech) return;
  const local = (box: PixelRect) => ({
    ...box,
    x: box.x - crop.x,
    y: box.y - crop.y,
  });
  const data = image.toBitmap();
  if (data.length !== width * height * 4) return;
  return silhouette({
    width,
    height,
    data,
    target: local(target),
    speech: local(speech),
  });
}
