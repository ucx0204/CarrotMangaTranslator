import type { CoverChecks } from "./ideogramTitleTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { sameSoundFrame } from "../ideogramReviewedSound";
import {
  manualTitle,
  originalTitleScan,
  unmodifiedTitleBlock,
} from "./ideogramReviewedTitle";
import type {
  bboxToPixelRect,
  rectsTouchOrOverlap,
  PixelRect,
} from "./maskGeometry";
import { captionParts } from "./ideogramSoundTip";

type Block = MangaPage["blocks"][number];
export type CaptionOptions = {
  blockId?: string;
  blockIds?: readonly string[];
  excludedBlockIds?: readonly string[];
  typographySegmentation?: KoharuTypographySegmentation;
};
export type SoundGeometry = {
  bboxToPixelRect: typeof bboxToPixelRect;
  rectsTouchOrOverlap: typeof rectsTouchOrOverlap;
};
export type SoundWindows = CoverChecks & {
  pageMask: Uint8Array;
  validationBlockIds: readonly string[];
  inpaintCompositeMasks: Mask[];
  inpaintWindowMasks: Mask[];
  inpaintWindowGroupIds: string[][];
  inpaintWindowConstraints: (Mask | null)[];
  inpaintCompositeFeatherPx: number[];
  inpaintSpeechBubbleWindows: boolean[];
  validationWindowMasks: Mask[];
};
export type SoundImage = {
  box: PixelRect;
  source: Buffer;
  result: Buffer;
  mask: Uint8Array;
  width: number;
  height: number;
};
type Part = ReturnType<typeof captionParts>[number];
type Strip = {
  image: SoundImage;
  pos: (x: number, y: number) => number;
  parts: Part[];
};

// A crop detection alone does not authorize a change. The reviewed
// sound must own every pixel of the exact verified detector mask.
export function sameSoundDetection(o: CaptionOptions, c: SoundWindows) {
  const map = o.typographySegmentation?.contextualText;
  const owner = c.inpaintCompositeMasks[0];
  if (!o.blockId || map?.size !== 1 || c.validationWindowMasks[0] !== owner)
    return false;
  const found = map.get(o.blockId);
  return (
    found?.label === "onomatopoeia" &&
    sameSoundFrame(found.bounds, owner.bounds) &&
    owner.data.length <= 100000 &&
    found.data.length === owner.data.length &&
    found.data.every((v, i) => v === owner.data[i])
  );
}
export function hasSoundContext(o: CaptionOptions) {
  return !!o.typographySegmentation?.contextualText?.size;
}
function originalPage(p: MangaPage) {
  return (
    p.analysisStatus === "idle" &&
    !p.lastError &&
    !p.translationCompletion &&
    !p.translationCheckpoint &&
    !p.erasedWorkflowRegions &&
    !p.typesettingMethod
  );
}
export function singleSelection(p: MangaPage, b: Block, o: CaptionOptions) {
  const seg = o.typographySegmentation;
  return (
    o.blockId === b.id &&
    !o.blockIds &&
    !o.excludedBlockIds?.length &&
    seg?.imageWidth === p.width &&
    seg.imageHeight === p.height &&
    originalPage(p)
  );
}
export function originalHorizontalSelection(
  p: MangaPage,
  b: Block,
  o: CaptionOptions,
) {
  return singleSelection(p, b, o) && straight(b);
}
function straight(b: Block) {
  return (
    b.bboxSpace === "normalized_1000" &&
    unmodifiedTitleBlock(b) &&
    b.sourceDirection === "horizontal" &&
    b.renderDirection === "horizontal" &&
    b.rotationDeg === 0 &&
    !b.perspectiveTransform &&
    !b.warpTransform &&
    !b.curveLayout &&
    !!b.translatedText?.trim()
  );
}
// The model includes touched pixels. The final sound edit includes pixel
// centers. Both must come from the same unmodified manual rectangle.
function approved(
  p: MangaPage,
  b: Block,
  box: PixelRect,
  owner: Mask,
  { bboxToPixelRect, rectsTouchOrOverlap }: SoundGeometry,
) {
  const frame = manualTitle(p, b);
  if (
    !frame ||
    !sameSoundFrame(frame, b.bbox) ||
    !sameSoundFrame(box, bboxToPixelRect(frame, p, "center")) ||
    !sameSoundFrame(owner.bounds, bboxToPixelRect(frame, p))
  )
    return false;
  const others = p.blocks.filter((v) => v !== b);
  return (
    others.length > 0 &&
    originalTitleScan(p, others) &&
    others.every((v) => !rectsTouchOrOverlap(box, bboxToPixelRect(v.bbox, p)))
  );
}
function fullWindow({ bounds: r, data }: Mask, { mask, width }: SoundImage) {
  if (data.length !== r.w * r.h || data.buffer === mask.buffer) return false;
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) {
      if (!data[y * r.w + x] || !mask[(r.y + y) * width + r.x + x])
        return false;
    }
  return true;
}
function fits({ box: b, width, height, mask, source, result }: SoundImage) {
  return (
    b.h >= 120 &&
    b.h <= 360 &&
    b.w >= 2 * b.h &&
    b.w * b.h >= 60000 &&
    b.w * b.h <= 350000 &&
    b.x > 0 &&
    b.y > 0 &&
    b.x + b.w < width &&
    b.y + b.h < height &&
    mask.length === width * height &&
    source.length === mask.length * 4 &&
    result.length === source.length
  );
}
function low(s: Buffer, k: number) {
  return Math.min(s[k], s[k + 1], s[k + 2]);
}
function high(s: Buffer, k: number) {
  return Math.max(s[k], s[k + 1], s[k + 2]);
}
// Orient both strips outwards. Column zero is the first pixel outside
// the approved edit. Only negative columns can be restored.
function strip(image: SoundImage, sign: number): Strip | undefined {
  const { box: b, width, source, result } = image;
  const edge = sign > 0 ? b.x + b.w : b.x - 1;
  const inside = Math.ceil(b.h / 8),
    outside = Math.ceil(b.h / 2);
  if (edge + outside * sign < 0 || edge + outside * sign >= width) return;
  const pos = (x: number, y: number) => (b.y + y) * width + edge + sign * x;
  const w = inside + outside,
    mask = new Uint8Array(w * b.h);
  for (let y = 0; y < b.h; y++)
    for (let x = -inside; x < outside; x++) {
      const n = 4 * pos(x, y);
      if (source[n + 3] !== 255 || result[n + 3] !== 255) return;
      mask[y * w + x + inside] = Number(low(source, n) >= 192);
    }
  const parts = captionParts(mask, w, b.h);
  if (parts.length > 64) return;
  for (const part of parts) part.rect.x -= inside;
  return { image, pos, parts };
}
// A straight rule, slanted slash, parenthesis or bracket alone may belong
// to the title. Require distinct branches on the same printed stroke.
function branched({ rect: { w, h }, data }: Part) {
  let split = 0;
  for (let j = 0; j < h; j++) {
    let runs = 0;
    for (let i = 0; i < w; i++)
      if (data[j * w + i] && (!i || !data[j * w + i - 1])) runs++;
    if (runs >= 2) split++;
  }
  return split >= Math.max(2, h / 16);
}
function candidate({ rect: r, area }: Part, h: number) {
  const d = r.h;
  return (
    d >= h / 14 &&
    d <= h / 5 &&
    r.w >= d / 8 &&
    r.w <= d / 2 &&
    r.x >= -0.8 * d &&
    r.x + r.w <= -2 &&
    r.y >= d &&
    r.y + 2 * d <= h &&
    area >= (r.w * d) / 4 &&
    area <= 0.85 * r.w * d
  );
}
function whitePrint(
  { image: { source: s }, pos }: Strip,
  { rect: r, data, area }: Part,
) {
  let white = 0;
  for (let j = 0; j < r.h; j++)
    for (let i = 0; i < r.w; i++) {
      if (!data[j * r.w + i]) continue;
      const k = 4 * pos(r.x + i, r.y + j);
      white += Number(high(s, k) - low(s, k) <= 32 && low(s, k) >= 224);
    }
  return white >= area / 2;
}
function sameRow({ parts }: Strip, { x, y, h: d }: PixelRect) {
  const row = parts.filter(
    ({ rect: r }) => r.x > x && r.x < 3 * d && r.y < y + d && r.y + r.h > y,
  );
  return row.sort((a, b) => a.rect.x - b.rect.x);
}
// The remainder of the clipped glyph has ink at different heights
// immediately outside. More letters must continue along that same line.
function continues(row: Part[], d: number) {
  const near = row
    .map((v) => v.rect)
    .filter((r) => r.x <= d / 6 && r.w >= d / 4 && r.h < d / 2);
  return near.some((r) => near.some((b) => b.y > r.y + r.h + d / 8));
}
function aligned(r: PixelRect, end: number, y: number, d: number) {
  return (
    r.x >= 0 &&
    r.x - end <= d / 2 &&
    r.y >= y - d / 3 &&
    r.y + r.h <= y + (4 * d) / 3 &&
    r.w <= 1.4 * d
  );
}
function outside(view: Strip, box: PixelRect) {
  const { h: d, y, x, w } = box,
    row = sameRow(view, box);
  if (row.length < 4 || !continues(row, d)) return false;
  let end = x + w,
    large = 0,
    area = 0;
  for (const { rect: r, area: n } of row) {
    if (!aligned(r, end, y, d)) return false;
    if (r.h > d / 2 && r.w > d / 3 && n < r.w * r.h * 0.8) large++;
    end = Math.max(end, r.x + r.w);
    area += n;
  }
  return (
    large >= 2 &&
    end >= 3 * d &&
    area > (d * d) / 2 &&
    area < 2 * d * d &&
    row.every((part) => whitePrint(view, part))
  );
}
// A much larger, saturated title must have lost its colour. A white
// title, a flat patch or an unchanged illustration gives no authority.
function heading(
  { image: { source: s, result: r }, pos }: Strip,
  { x, y, h: d }: PixelRect,
) {
  let chroma = 0,
    white = 0,
    lost = 0,
    rows = 0,
    dark = 0;
  for (let j = y - d; j < y + 2 * d; j++) {
    let run = 0,
      span = 0;
    for (let u = x - 2 * d; u < x - 2; u++) {
      const k = 4 * pos(u, j);
      const hi = high(s, k),
        lo = low(s, k);
      if (s[k + 3] !== 255 || r[k + 3] !== 255) return false;
      white += Number(lo >= 192);
      dark += Number(hi <= 112);
      if (hi - lo < 128 || hi < 176) {
        run = 0;
        continue;
      }
      span = Math.max(span, ++run);
      chroma++;
      lost += Number(high(r, k) - low(r, k) < 96);
    }
    rows += Number(span >= d / 2);
  }
  return (
    dark >= (d * d) / 2 &&
    rows >= d * 1.5 &&
    chroma >= d * d &&
    white * 10 < chroma &&
    lost * 5 >= chroma * 4
  );
}
function erased(
  { image: { source: s, result: r }, pos }: Strip,
  { rect: { x, y, w, h }, area }: Part,
) {
  let light = 0,
    dark = 0,
    removed = 0;
  for (let j = y - 2; j < y + h + 2; j++)
    for (let i = x - 2; i < x + w + 2; i++) {
      const k = pos(i, j) * 4,
        hi = high(s, k),
        lo = low(s, k);
      const rim = Math.min(i - x, x + w - 1 - i, j - y, y + h - 1 - j) === -2;
      if (hi - lo > 72 || (rim && hi > 160)) return false;
      dark += Number(rim && hi < 112);
      light += Number(lo >= 224);
      removed += Number(lo >= 192 && high(r, k) <= 128);
    }
  return light >= 0.5 * area && removed >= 0.9 * area && dark >= 1.5 * (w + h);
}
function locate(view: Strip | undefined) {
  if (!view) return [];
  return view.parts
    .filter(
      (part) =>
        candidate(part, view.image.box.h) &&
        branched(part) &&
        outside(view, part.rect) &&
        erased(view, part) &&
        heading(view, part.rect),
    )
    .map((part) => ({ view, part }));
}
function restore(
  { image: { source, result, mask }, pos }: Strip,
  x: number,
  y: number,
) {
  for (let v = -1; v <= 1; v++)
    for (let u = -1; u <= 1; u++) {
      const p = pos(x + u, y + v);
      source.copy(result, p * 4, p * 4, p * 4 + 4);
      mask[p] = 0;
    }
}
export function preserveSideCaption(
  image: SoundImage,
  owner: Mask,
  p: MangaPage,
  b: Block,
  o: CaptionOptions,
  geometry: SoundGeometry,
) {
  if (
    !originalHorizontalSelection(p, b, o) ||
    !fits(image) ||
    !approved(p, b, image.box, owner, geometry) ||
    !fullWindow(owner, image)
  )
    return;
  const matches = [-1, 1].flatMap((sign) => locate(strip(image, sign)));
  if (matches.length !== 1) return;
  const {
    part: {
      rect: { x, y, w, h },
      data,
    },
    view,
  } = matches[0];
  // Copy the missing connected stroke and its one-pixel antialiased rim.
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      if (data[j * w + i]) restore(view, x + i, y + j);
}
