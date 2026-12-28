import { voiceRim } from "./ideogramVoicedRim";
import type { MangaPage } from "../../shared/libraryTypes";
import { unmodifiedTitleBlock } from "./ideogramReviewedTitle";
import {
  monochrome,
  sharesInkBytes,
  separateManualColumn,
  type PrintedPart,
} from "./ideogramManualColumn";
import { captionParts, nativeInkSampler } from "./ideogramSoundTip";
import { stripePatches, type StripeView } from "./ideogramStripeTrace";
import {
  singleSelection,
  type CaptionOptions,
  type SoundGeometry,
  type SoundImage,
  type SoundWindows,
} from "./ideogramSideCaption";

type Block = MangaPage["blocks"][number];
type Mask = SoundWindows["inpaintWindowMasks"][number];
function singlePair(b: Block) {
  return (
    /^(\p{Script=Katakana})\1$/u.test(b.sourceText.normalize("NFKC").trim()) &&
    b.bboxSpace === "normalized_1000" &&
    !!b.translatedText?.trim() &&
    !b.perspectiveTransform &&
    !b.warpTransform &&
    !b.curveLayout &&
    unmodifiedTitleBlock(b)
  );
}
function local(image: SoundImage, owner: Mask) {
  const { box: b, width, height, mask, source, result } = image;
  return (
    b.h >= 1.5 * b.w &&
    b.h <= 2.5 * b.w &&
    b.w >= 80 &&
    b.w * b.h <= 100000 &&
    b.x >= 0 &&
    b.y >= 0 &&
    b.x + b.w <= width &&
    b.y + b.h <= height &&
    mask.length === width * height &&
    source.length === mask.length * 4 &&
    result.length === source.length &&
    contained(b, owner)
  );
}
function contained(b: SoundImage["box"], owner: Mask) {
  const r = owner.bounds;
  return (
    r.x >= b.x &&
    r.y >= b.y &&
    r.x + r.w <= b.x + b.w &&
    r.y + r.h <= b.y + b.h &&
    owner.data.length === r.w * r.h
  );
}
function view(image: SoundImage, owner: Mask) {
  const {
    box: { x, y, w, h },
    width,
    mask,
    source,
    result,
  } = image;
  const on = new Uint8Array(w * h),
    raw = new Uint8Array(w * h),
    filled = new Uint8Array(w * h);
  const read = nativeInkSampler(owner);
  const at = (i: number) => x + (i % w) + (y + Math.floor(i / w)) * width;
  for (let i = 0; i < raw.length; i++) {
    const k = at(i);
    if (
      !monochrome(source, k) ||
      !monochrome(result, k) ||
      !!mask[k] !== !!read(x + (i % w), y + Math.floor(i / w))
    )
      return;
    raw[i] = source[k * 4 + 1];
    filled[i] = result[k * 4 + 1];
    on[i] = Number(!!mask[k]);
  }
  return { w, h, raw, on, filled, at, pitch: h / 2 };
}
// Both large mask components should cover a substantial letter with
// a pale outline. A bright gap in a single object is insufficient.
function print(f: StripeView, q: PrintedPart) {
  const { rect: r, area, data } = q;
  let dark = 0,
    light = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const v = f.raw[(r.y + Math.floor(i / r.w)) * f.w + r.x + (i % r.w)];
      dark += Number(v < 115);
      light += Number(v > 212);
    }
  return dark > area * 0.45 && light > area * 0.08;
}
function lettering(f: StripeView) {
  const marks = captionParts(f.on, f.w, f.h)
    .filter((q) => q.area > 0.06 * f.w * f.h)
    .sort((a, b) => a.rect.y - b.rect.y);
  if (marks.length !== 2 || !marks.every((q) => print(f, q))) return;
  const [a, b] = marks.map((q) => q.rect);
  if (
    Math.abs(b.y - a.y - f.pitch) < 0.25 * f.pitch &&
    Math.min(a.w, b.w) > f.w / 2 &&
    Math.min(a.h, b.h) > f.pitch * 0.75
  )
    return marks;
}
function ownedBy(q: PrintedPart, width: number, index: number) {
  const x = (index % width) - q.rect.x,
    y = Math.floor(index / width) - q.rect.y;
  return (
    x >= 0 &&
    y >= 0 &&
    x < q.rect.w &&
    y < q.rect.h &&
    !!q.data[y * q.rect.w + x]
  );
}
// Only the measured printed rim can extend the saved mask, and only
// inside the original hand-selected area. The model input is unchanged.
export function preserveCrossingStripe(
  image: SoundImage,
  owner: Mask,
  page: MangaPage,
  b: Block,
  o: CaptionOptions,
  g: SoundGeometry,
) {
  if (
    !singlePair(b) ||
    !singleSelection(page, b, o) ||
    !local(image, owner) ||
    !separateManualColumn(page, b, image.box, g)
  )
    return;
  const f = view(image, owner);
  if (!f) return;
  const letter = lettering(f);
  if (!letter) return;
  completeRim(image, owner.data, o, f, letter[0], b);
  const patches = stripePatches(f);
  if (!patches || !patches.every((p) => ownedBy(letter[1], f.w, p.index)))
    return;
  for (const { index, shade } of patches) {
    const i = 4 * f.at(index);
    image.result.fill(shade, i, i + 3);
  }
}
function completeRim(
  image: SoundImage,
  owner: Uint8Array,
  options: CaptionOptions,
  f: StripeView & { at: (i: number) => number },
  upper: PrintedPart,
  b: Block,
) {
  const context = options.typographySegmentation?.contextualText?.get(
    b.id,
  )?.data;
  if (!context) return;
  const { source, result, mask } = image;
  if ([source, result, owner, context].some((b) => sharesInkBytes(mask, b)))
    return;
  const patch = voiceRim(f, upper, b.sourceText);
  if (!patch) return;

  for (const { index } of patch) {
    const k = f.at(index);
    if (mask[k] || source.readUInt32LE(k * 4) !== result.readUInt32LE(k * 4))
      return;
  }
  for (const { index, shade } of patch) {
    const k = f.at(index);
    result.fill(shade, 4 * k, 4 * k + 3);
    mask[k] = 1;
  }
}
