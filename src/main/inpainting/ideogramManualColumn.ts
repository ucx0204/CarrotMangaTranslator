import type { MangaPage } from "../../shared/libraryTypes";
import type {
  SoundWindows,
  SoundImage,
  SoundGeometry,
  CaptionOptions,
} from "./ideogramSideCaption";
import { sameSoundFrame } from "../ideogramReviewedSound";
import {
  originalTitleScan,
  unmodifiedTitleBlock,
} from "./ideogramReviewedTitle";
import { nativeInkSampler, captionParts } from "./ideogramSoundTip";

export type ManualSoundEdit = {
  page: MangaPage;
  options: CaptionOptions & {
    sharedInpaintGroupIdsByBlock?: object;
    sourceEraseConstraintsByBlock?: object;
    bubbleLayoutConstraintBlockIds?: readonly string[];
  };
  working: {
    assetPath?: string;
    width: number;
    height: number;
    bitmap: Buffer;
  };
  loadMaskArtifact?: (
    file: string,
    width: number,
    height: number,
  ) => Promise<Uint8Array>;
};
type Block = MangaPage["blocks"][number];
export type PrintedPart = ReturnType<typeof captionParts>[number];
export type ColumnInk = {
  image: SoundImage;
  text: string;
  w: number;
  h: number;
  pitch: number;
  at: (x: number, y: number) => number;
  raw: Uint8Array;
  erased: Uint8Array;
  parts: PrintedPart[];
};

function unedited(page: MangaPage, b: Block) {
  return (
    page.analysisStatus === "idle" &&
    !page.lastError &&
    !page.translationCompletion &&
    !page.translationCheckpoint &&
    !page.erasedWorkflowRegions &&
    !page.typesettingMethod &&
    b.sourceDirection === "vertical" &&
    b.bboxSpace === "normalized_1000" &&
    !!b.translatedText?.trim() &&
    unmodifiedTitleBlock(b)
  );
}
function single(o: CaptionOptions, p: MangaPage, b: Block) {
  const seg = o.typographySegmentation;
  return (
    o.blockId === b.id &&
    !o.blockIds &&
    !o.excludedBlockIds?.length &&
    seg?.imageWidth === p.width &&
    seg.imageHeight === p.height &&
    !b.perspectiveTransform &&
    !b.warpTransform &&
    !b.curveLayout &&
    !b.workflowOrigin
  );
}
function whole(c: SoundWindows) {
  const model = c.inpaintWindowMasks[0],
    owner = c.inpaintCompositeMasks[0];
  return (
    c.validationBlockIds.length === 1 &&
    !c.coverChecks &&
    !c.reviewedTitle &&
    c.inpaintWindowGroupIds[0].length === 1 &&
    c.inpaintWindowGroupIds[0][0] === "qwen-printed-art" &&
    c.validationWindowMasks[0] === model &&
    model !== owner &&
    c.inpaintCompositeFeatherPx[0] === 0 &&
    !c.inpaintSpeechBubbleWindows[0] &&
    !!c.inpaintWindowConstraints[0]
  );
}
export function linkedManualColumn(p: MangaPage, b: Block) {
  const r = p.soundEffectReview;
  if (
    !r ||
    r.producer !== "hayai-regions-v1" ||
    r.contractVersion !== 3 ||
    r.regionOverrides.length ||
    r.dismissedRegionIds?.length
  )
    return false;
  const [binding, duplicate] = r.resolvedRegions.filter(
    (v) => v.blockId === b.id,
  );
  if (duplicate) return false;
  if (
    r.manualRegions.filter((v) => sameSoundFrame(v.bbox, b.bbox)).length !== 1
  )
    return false;
  const manual = r.manualRegions.find((v) => v.id === binding?.regionId);
  return (
    manual?.detectorConfidence === 1 && sameSoundFrame(manual.bbox, b.bbox)
  );
}

// Both hand-drawn rectangles and individually picked drawing guides
// are saved as manual regions. An automatic region alone cannot opt in.
export function separateManualColumn(
  page: MangaPage,
  b: Block,
  box: SoundImage["box"],
  g: SoundGeometry,
) {
  const { bboxToPixelRect: project, rectsTouchOrOverlap: touch } = g;
  const review = page.soundEffectReview;
  if (
    !review ||
    !linkedManualColumn(page, b) ||
    !sameSoundFrame(box, project(b.bbox, page, "center"))
  )
    return false;
  const clear = ({ bbox }: { bbox: Block["bbox"] }) =>
    !touch(box, project(bbox, page));
  const ordinary = page.blocks.filter((v) => v.textRole === "ordinary");
  return (
    ordinary.length > 0 &&
    originalTitleScan(page, ordinary) &&
    page.blocks.every((v) => v === b || clear(v)) &&
    review.regions.every(clear) &&
    review.manualRegions.every(
      (v) => sameSoundFrame(v.bbox, b.bbox) || clear(v),
    )
  );
}
function dimensions(r: SoundImage["box"], d: number, pair: boolean) {
  if (pair) return d >= 40 && d <= 88 && r.w >= d && r.w <= 1.65 * d;
  return d >= 16 && d <= 60 && r.w >= 1.5 * d && r.w <= 3.5 * d;
}
function size(
  { width, height, mask, box: r }: SoundImage,
  d: number,
  pair: boolean,
) {
  return (
    dimensions(r, d, pair) &&
    r.h >= 2 * r.w &&
    r.w * r.h <= 100000 &&
    r.x >= 0 &&
    r.y >= 0 &&
    r.x + r.w <= width &&
    r.y + r.h <= height &&
    mask.length === width * height
  );
}
export function monochrome(s: Buffer, i: number) {
  const k = 4 * i,
    a = s[k],
    b = s[k + 1],
    c = s[k + 2];
  return s[k + 3] === 255 && Math.max(a, b, c) - Math.min(a, b, c) <= 16;
}
function solid(image: SoundImage, k: number) {
  return monochrome(image.source, k) && monochrome(image.result, k);
}
// Serialized views can share a buffer while occupying disjoint ranges.
export function sharesInkBytes(mask: Uint8Array, data: Uint8Array) {
  return (
    data.buffer === mask.buffer &&
    data.byteOffset < mask.byteOffset + mask.byteLength &&
    mask.byteOffset < data.byteOffset + data.byteLength
  );
}
function scan(
  image: SoundImage,
  c: SoundWindows,
  text: string,
  pitch: number,
): ColumnInk | undefined {
  const {
    source,
    result,
    width,
    mask,
    box: { x, y, w, h },
  } = image;
  const rule = c.inpaintWindowConstraints[0];
  if (
    !rule ||
    source.length !== mask.length * 4 ||
    result.length !== source.length
  )
    return;
  const windows = [rule, c.inpaintCompositeMasks[0], c.inpaintWindowMasks[0]];
  if (windows.some((q) => sharesInkBytes(mask, q.data))) return;
  const checks = windows.map(nativeInkSampler);
  const raw = new Uint8Array(w * h),
    erased = new Uint8Array(w * h);
  const at = (u: number, v: number) => x + u + (y + v) * width;
  let white = 0;
  for (let i = 0; i < raw.length; i++) {
    const u = i % w,
      v = Math.floor(i / w),
      k = at(u, v);
    if (!mask[k] || !checks.every((read) => read(x + u, y + v))) return;
    if (!solid(image, k)) return;
    raw[i] = source[k * 4 + 1];
    if (raw[i] >= 230) white++;
    erased[i] = Number(raw[i] < 145 && result[k * 4 + 1] > 185);
  }
  if (white < raw.length / 2) return;
  const parts = captionParts(
    raw.map((v) => Number(v < 145)),
    w,
    h,
  );
  return { image, text, w, h, pitch, at, raw, erased, parts };
}
export function readManualColumn(
  image: SoundImage,
  c: SoundWindows,
  page: MangaPage,
  b: Block,
  o: CaptionOptions,
  g: SoundGeometry,
) {
  if (!whole(c) || !unedited(page, b) || !single(o, page, b)) return;
  const text = b.sourceText.normalize("NFKC").trim();
  const count = [...text].length;
  const pair = /^(\p{Script=Katakana}{2})\1$/u.test(text);
  if (
    !pair &&
    (count < 5 ||
      count > 14 ||
      !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ||
      !/^([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]+[!?]?)$/u.test(
        text,
      ))
  )
    return;
  const pitch = image.box.h / count;
  if (!size(image, pitch, pair) || !separateManualColumn(page, b, image.box, g))
    return;
  return scan(image, c, text, pitch);
}
