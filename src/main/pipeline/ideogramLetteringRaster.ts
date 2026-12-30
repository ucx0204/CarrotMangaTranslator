import { readNativeImagePng } from "../runtimeSupport/nativeImagePng";
import { readRgbaPng, writeRgbaPng } from "../runtimeSupport/rasterPng";
import {
  reviewedImageSample,
  unchangedSoundSelection,
} from "./ideogramLetteringFrame";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { normalizedSourceFrame } from "../ideogramReviewedSound";
import { RegionCropMasks } from "../regionEditProtection";
import type {
  CodexPageReading,
  CodexPageRegion,
} from "../../shared/codexTypesettingTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { IdeogramLetteringCandidate } from "../../shared/ideogramLettering";
import type { TranslationBlock } from "../../shared/textTypes";
import { sourceRegionCrops } from "./codexTypesettingRaster";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import type { createIdeogramLetteringGuide } from "./ideogramLetteringGuide";
import { alpha, bounds, border, grow } from "./ideogramLetteringPixels";

type Size = { width: number; height: number };
const pngHeader = "data:image/png;base64,";

export function accountForLetteringImages(
  item: IdeogramLetteringCandidate,
  remaining: number,
) {
  const chars = (item.guide?.length ?? 0) + (item.generated?.length ?? 0);
  if (chars <= remaining) return remaining - chars;
  delete item.guide;
  delete item.generated;
  delete item.retrySeed;
  delete item.hollow;
  item.issue = "storage";
  return 0;
}

function region(block: TranslationBlock, page: MangaPage): CodexPageRegion {
  const sourceBbox = normalizedSourceFrame(page, block);
  return {
    id: block.id,
    sourceText: block.sourceText,
    translatedText: block.translatedText,
    sourceBbox,
    renderBbox: sourceBbox,
    direction: block.renderDirection,
    action: block.imageGenerationBlocked ? "keep" : "image",
    role: block.textRole ?? "ordinary",
    background: "artwork",
    reason: "",
  };
}

/** Reuse the existing protected source crop. Never include another panel for style context. */
export async function originalLetteringCrops(
  page: MangaPage,
  blocks: TranslationBlock[],
  reviewed?: CodexPageReading,
  masks?: RegionCropMasks,
) {
  const protectedBlocks = page.blocks.filter(
    (block) => block.imageGenerationBlocked,
  );
  const regions = [...blocks, ...protectedBlocks].map((block) =>
    region(block, page),
  );
  const reading: CodexPageReading = {
    summary: "",
    regions: regions.concat(
      reviewed?.regions.filter(({ action }) => action === "keep") ?? [],
    ),
    editProtection: reviewed?.editProtection,
  };
  const crops = await sourceRegionCrops(
    [page],
    new Map([[page.id, reading]]),
    false,
    masks,
  );
  if (crops.length !== blocks.length)
    throw new Error("원본 글자 영역 개수가 다릅니다.");
  return crops.map(({ dataUrl }) => {
    if (!dataUrl.startsWith(pngHeader))
      throw new Error("원본 글자 이미지를 읽을 수 없습니다.");
    return Buffer.from(dataUrl.slice(pngHeader.length), "base64");
  });
}

export type LetteringCrop = {
  original: Buffer;
  style?: Buffer;
  styleBackground?: Buffer;
  background?: Buffer;
};

// Read the same protected rectangles after erasure, once for the batch.
// Older pages and previews may have no clean background to compare against.
async function letteringBackgrounds(
  page: MangaPage,
  blocks: TranslationBlock[],
  reading: CodexPageReading | undefined,
  read: typeof originalLetteringCrops,
  samples: Set<TranslationBlock>,
) {
  const path = page.inpaintedImagePath;
  if (!path || path === page.imagePath) return;
  const sounds = blocks.filter(
    (b) =>
      b.textRole === "sound" &&
      (samples.has(b) ||
        b.translatedText.replaceAll(" ", "").length >= 6 ||
        reviewedImageSample(b, reading) ||
        unchangedSoundSelection(page, b)),
  );
  if (!sounds.length) return;
  try {
    const clean = await read({ ...page, imagePath: path }, sounds, reading);
    return new Map(sounds.map(({ id }, i) => [id, clean[i]]));
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return;
  }
}

// Group IDs normally name the selected region. They can also be opaque
// after a split. Only active image regions on this page may supply style.
function groupReferences(page: MangaPage, reading?: CodexPageReading) {
  const anchors = new Map<string, TranslationBlock>();
  const byId = new Map(page.blocks.map((b) => [b.id, b]));
  const members = new Map<string, string>();
  for (const { id, action, styleGroupId: group } of reading?.regions ?? []) {
    const block = byId.get(id);
    if (!group || action !== "image" || !block || block.imageGenerationBlocked)
      continue;
    members.set(id, group);
    if (id === group || !anchors.has(group)) anchors.set(group, block);
  }
  return (block: TranslationBlock) => {
    const group = members.get(block.id);
    const ref = group && anchors.get(group);
    return ref && ref.id !== block.id ? ref : block;
  };
}

/** Share the protected original, not the text or position, even when the
 * selected reference comes later or lives in another renderer batch. */
export async function letteringBatchCrops(
  page: MangaPage,
  blocks: TranslationBlock[],
  reading: CodexPageReading | undefined,
  read: typeof originalLetteringCrops = originalLetteringCrops,
): Promise<LetteringCrop[]> {
  if (reading?.editProtection && read === originalLetteringCrops) {
    const masks = new RegionCropMasks();
    read = (source, selected, reviewed) =>
      originalLetteringCrops(source, selected, reviewed, masks);
  }
  const match = groupReferences(page, reading);
  const refs = blocks.map(match);
  const unique = Array.from(new Set([...blocks, ...refs]));
  const images = await read(page, unique, reading);
  // A moved reference still supplies its protected source ink. Its
  // display rectangle never determines where the other letters go.
  const samples = new Set(refs.filter((ref, i) => ref !== blocks[i]));
  const backgrounds = await letteringBackgrounds(
    page,
    unique,
    reading,
    read,
    samples,
  );
  const byId = new Map(unique.map((b, i) => [b.id, images[i]]));
  return blocks.map((block, i) => ({
    original: images[i],
    background: backgrounds?.get(block.id),
    style: refs[i] === block ? undefined : byId.get(refs[i].id),
    styleBackground:
      refs[i] === block ? undefined : backgrounds?.get(refs[i].id),
  }));
}

function flattenTransparency(pixels: PNG) {
  for (let i = 0; i < pixels.data.length; i += 4) {
    const a = pixels.data[i + 3];
    if (a === 255) continue;
    for (let j = 0; j < 3; j++)
      pixels.data[i + j] = Math.round(255 - a + (a * pixels.data[i + j]) / 255);
    pixels.data[i + 3] = 255;
  }
}

/** Preserve the original glyph aspect even when a vertical source becomes horizontal dialogue. */
export function fitLetteringReference(
  bytes: Buffer,
  { width, height }: Size,
  pair?: { margin?: Size & { pixel: Buffer } },
): PNG {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error("원본 글자를 읽을 수 없습니다.");
  const size = image.getSize();
  if (size.width === width && size.height === height) {
    const pixels = readRgbaPng(bytes);
    flattenTransparency(pixels);
    return pixels;
  }
  const {
    x,
    y,
    w: innerW,
    h: innerH,
  } = letteringReferenceFrame({ width, height }, size);
  const scaled = image.resize({
    width: innerW,
    height: innerH,
    quality: "best",
  });
  const pixels = readNativeImagePng(scaled);
  flattenTransparency(pixels);
  // A removed coloured edge can change the paper estimate. Keep synthetic
  // margins identical for matching crops so they cannot become text rows.
  const margin = pair?.margin;
  const pixel =
    margin?.width === size.width && margin.height === size.height
      ? margin.pixel
      : Buffer.from([...border(pixels).paper, 255]);
  if (pair && !margin) pair.margin = { ...size, pixel };
  const padded = new PNG({ width, height });
  padded.data.fill(pixel);
  PNG.bitblt(pixels, padded, 0, 0, innerW, innerH, x, y);
  return padded;
}

// A small brush drawing can lose half the selection to transparent
// margins. Remove only empty pixels, leaving room for the printed rim.
function fitSmallInk(layer: PNG, target: Size) {
  const { width: w, height: h } = layer;
  const mask = alpha(layer);
  if (!mask.some(Boolean)) return layer;
  const b = bounds(mask, w, h, 0);
  const margin = Math.min(
    (Math.min(b.x, w - b.x - b.w) * target.width) / w,
    (Math.min(b.y, h - b.y - b.h) * target.height) / h,
  );
  if (margin < 3) return layer;
  const span =
    target.height > target.width
      ? (b.w * target.width) / w
      : (b.h * target.height) / h;
  const scale = Math.min(
    1.18,
    1 + (24 - span) * 0.028,
    (0.84 * w) / b.w,
    (0.84 * h) / b.h,
  );
  if (scale < 1.025) return layer;
  const width = Math.ceil(w / scale),
    height = Math.ceil(h / scale);
  const x = Math.max(
    0,
    Math.min(w - width, Math.round(b.x + (b.w - width) / 2)),
  );
  const y = Math.max(
    0,
    Math.min(h - height, Math.round(b.y + (b.h - height) / 2)),
  );
  const crop = new PNG({ width, height });
  PNG.bitblt(layer, crop, x, y, width, height, 0, 0);
  return crop;
}

// The pale join between two strokes must not become the new stroke.
function openPaper(ink: Uint8Array, i: number, w: number) {
  const across = (step: number) =>
    Math.min(ink[i - step] ?? 0, ink[i + step] ?? 0);
  const valley = Math.max(across(1), across(w), across(w - 1), across(w + 1));
  return Math.min(1, Math.max(0, 1 - (valley - ink[i]) / 110));
}

// A white keyline and a black stroke average to opaque gray at page
// resolution. Recover the ink independently of the surrounding white.
function restoreSmallInk({ width: w, height: h, data }: PNG, density: number) {
  const ink = new Uint8Array(w * h);
  let mass = 0,
    core = 0;
  for (let i = 0; i < ink.length; i++) {
    const k = i * 4;
    if (data[k] !== data[k + 1] || data[k] !== data[k + 2]) return;
    ink[i] = Math.round(((255 - data[k]) * data[k + 3]) / 255);
    mass += ink[i];
    core += ink[i] * ink[i];
  }
  if (!mass) return;
  const strength = core / (255 * mass);
  if (strength >= 0.78) return;
  const ratio = (255 * density * ink.length) / mass;
  const gain =
    Math.min(
      0.85,
      Math.max(0.45, 2.1 * (0.8 - strength) + 0.42 * (ratio - 0.9)),
    ) * Math.min(1, (0.8 - strength) * 10);
  const rim = grow(ink, w, h, 2);
  for (let i = 0; i < ink.length; i++) {
    const k = 4 * i;
    const a = Math.min(255, Math.max(data[k + 3], Math.round(rim[i] * 1.85)));
    if (!a) continue;
    const v = ink[i] && Math.min(a, ink[i] * (1 + gain * openPaper(ink, i, w)));
    data[k] = data[k + 1] = data[k + 2] = Math.round(255 - (255 * v) / a);
    data[k + 3] = a;
  }
}

export function letteringLayerUrl(
  layer: PNG,
  target: Size,
  handDensity?: number,
) {
  const resized = target.width < layer.width && target.height < layer.height;
  const shown = resized && handDensity ? fitSmallInk(layer, target) : layer;
  const raw = writeRgbaPng(shown);
  if (!resized) return pngHeader + raw.toString("base64");
  const native = nativeImage
    .createFromBuffer(raw)
    .resize({ ...target, quality: "best" });
  const pixels = readRgbaPng(native.toPNG());
  if (pixels.width !== target.width || pixels.height !== target.height)
    throw new Error("글자 이미지 크기가 표시 영역과 다릅니다.");
  // The final page renderer will use this exact size. Restore contrast lost during downsampling.
  for (let i = 3; i < pixels.data.length; i += 4) {
    const opacity = Math.round((pixels.data[i] - 127.5) * 1.3 + 127.5);
    pixels.data[i] = Math.min(255, Math.max(0, opacity));
    if (!pixels.data[i]) pixels.data.fill(0, i - 3, i);
  }
  if (handDensity && shown !== layer) restoreSmallInk(pixels, handDensity);
  return pngHeader + writeRgbaPng(pixels).toString("base64");
}

type Drawing = ReturnType<typeof createIdeogramLetteringGuide>;

// Called only after the automatic title checks, including the exact reviewed
// source rectangle. An explicitly chosen guide has a separate specimen.
export function reviewedSubtitle(
  {
    page,
    block,
    dimensions: { target },
  }: { page: MangaPage; block: TranslationBlock; dimensions: { target: Size } },
  specimen: TranslationBlock,
) {
  return (
    !!page.soundEffectReview &&
    specimen === block &&
    !block.fontFamily &&
    block.autoFitText === true &&
    block.fontSizeIntent !== "manual" &&
    block.sourceDirection === "horizontal" &&
    !block.renderBbox &&
    target.width >= 8 * target.height &&
    target.height >= 24 &&
    /^[가-힣\p{P}\p{S} ]+$/u.test(block.translatedText) &&
    block.translatedText.replace(/[^가-힣]/gu, "").length >= 8
  );
}

// A plain guide keeps the model's minimum tile height, even when the
// fitted reference is a single thin row. Remove only fully transparent
// rows. If the ink needs more headroom, pad the sides to keep its aspect.
function subtitleLayer(img: PNG, target: Size) {
  const { width: w, height: h } = img;
  const ideal = Math.round((w * target.height) / target.width);
  if (ideal < 24 || ideal > h * 0.5) return img;
  const mask = alpha(img);
  if (!mask.some(Boolean)) return img;
  const b = bounds(mask, w, h, 0);
  const pad = Math.max(2, Math.round(ideal * 0.05));
  const height = Math.max(ideal, b.h + pad * 2);
  if (
    height > ideal * 1.15 ||
    b.w < w * 0.65 ||
    b.h < ideal * 0.5 ||
    Math.abs(2 * b.y + b.h - h) > ideal * 0.3 ||
    b.x < pad ||
    b.x + b.w > w - pad
  )
    return img;
  const width = Math.max(
    w,
    Math.round((height * target.width) / target.height),
  );
  const y = Math.min(
    b.y - pad,
    Math.max(b.y + b.h + pad - height, Math.floor((h - height) / 2)),
  );
  const dst = new PNG({ width, height });
  PNG.bitblt(img, dst, 0, y, w, height, Math.floor((width - w) / 2), 0);
  return dst;
}
export function fitSubtitleRows(
  drawing: Drawing,
  target: Size,
  layout?: LetteringLayout,
) {
  const { layer, stats } = drawing;
  if (
    !layout?.subtitle ||
    drawing.paint ||
    drawing.display ||
    !stats.clear ||
    Math.abs(stats.theta) > 2
  )
    return drawing;
  const display = (img: PNG) => subtitleLayer(img, target);
  const shown = display(layer);
  return shown === layer ? drawing : { ...drawing, layer: shown, display };
}
