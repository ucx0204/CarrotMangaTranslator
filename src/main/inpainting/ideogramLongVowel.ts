import type { MangaPage } from "../../shared/libraryTypes";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { IllustratedTitleHint } from "./fluxWorkerTypes";
import { originalTitleScan } from "./ideogramReviewedTitle";
import {
  originalHorizontalSelection,
  type CaptionOptions,
  type SoundWindows,
  type SoundGeometry,
  type SoundImage,
} from "./ideogramSideCaption";
import { nativeInkSampler } from "./ideogramSoundTip";

import { locateVowel, type Stroke } from "./ideogramVowelSource";

type Part = Stroke["stains"][number];
function unchanged({ source, result }: SoundImage, p: number) {
  return source.readUInt32LE(4 * p) === result.readUInt32LE(4 * p);
}
function matching({
  line: b,
  offset: { dx, dy },
  image: {
    box: { h },
  },
  stains,
}: Stroke) {
  const matches = stains.filter(
    ({ rect: r }) => r.x <= b.x && r.x + r.w >= b.x + b.w,
  );
  if (matches.length !== 1) return;
  const { rect: r } = matches[0];
  if (
    r.x < b.x - 2 ||
    r.y < b.y - 2 ||
    r.x + r.w > b.x + b.w + dx + 2 ||
    r.y + r.h > b.y + b.h + dy + 2 ||
    r.x + r.w < b.x + b.w + dx - 1 ||
    r.y + r.h < b.y + b.h + dy ||
    r.y < h / 4 ||
    r.y + r.h > h * 0.75
  )
    return;
  return matches[0];
}
function covers({ rect: r, data }: Part, x: number, y: number) {
  return y >= r.y && y < r.y + r.h && !!data[(y - r.y) * r.w + x - r.x];
}
function core({ line: b, offset: { dx, dy } }: Stroke, x: number, y: number) {
  return x >= b.x + dx && x < b.x + b.w && y >= b.y && y < b.y + b.h + dy;
}
// Only the middle of this one connected print component may have
// survived. Reject any other drawing crossing the gap.
function printed(
  scan: Stroke,
  part: Part,
  x: number,
  y: number,
  shade: number,
) {
  return (core(scan, x, y) && shade < 250) || covers(part, x, y);
}
function acceptable(image: SoundImage, p: number) {
  return image.mask[p] ? image.result[4 * p] >= 235 : unchanged(image, p);
}
function surviving(scan: Stroke, part: Part) {
  const {
    at,
    image,
    line: b,
    offset: { dx },
  } = scan;
  const {
    box: { h },
    source: s,
    mask,
  } = image;
  const points: number[] = [];
  let start = 0,
    end = 0,
    kept = 0;
  for (let x = part.rect.x; x < part.rect.x + part.rect.w; x++) {
    const middle = x >= b.x + dx && x < b.x + b.w - dx;
    for (let y = 0; y < h; y++) {
      const p = at(x, y),
        v = s[4 * p];
      const pen = printed(scan, part, x, y, v);
      if (!pen && middle && v < 225) return;
      if (!pen) continue;
      if (!acceptable(image, p)) return;
      if (mask[p]) {
        start += Number(x < b.x + b.w / 4);
        end += Number(x > b.x + b.w * 0.75);
      } else {
        points.push(p);
        kept += Number(v <= 95);
      }
    }
  }
  if (kept >= 0.35 * b.w * b.h && Math.min(start, end) >= 2 * b.h)
    return points;
}
function fragments({ image, at }: Stroke, { area, rect: r, data }: Part) {
  const spots: number[] = [];
  let gone = 0,
    dark = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const p = at(r.x + (i % r.w), r.y + Math.floor(i / r.w));
    if (image.mask[p] && image.result[4 * p] >= 235) gone++;
    else if (!image.mask[p] && unchanged(image, p)) spots.push(p);
    dark += Number(image.source[4 * p] < 96);
  }
  if (dark >= area / 4 && gone >= 0.99 * area && spots.length <= 4)
    return spots;
  return [];
}
// Restrict the terminal cleanup to fragments of the same printed
// components, already removed almost entirely by the model.
function remnants(scan: Stroke) {
  const {
    image: {
      box: { h },
    },
    stains,
    line: b,
  } = scan;
  const points: number[] = [];
  for (const part of stains) {
    const { rect: r, area } = part;
    if (
      r.x < b.x + b.w ||
      r.h < h / 2 ||
      r.h > h ||
      r.w > h ||
      area < (h * h) / 10
    )
      continue;
    points.push(...fragments(scan, part));
  }
  return points.length <= 6 ? points : [];
}
function nearWhite(scan: Stroke, x: number, y: number) {
  const { image, at, color } = scan;
  const p = at(x, y),
    s = image.source;
  if (image.mask[p] || !unchanged(image, p)) return false;
  return (
    s[4 * p] >= color - 12 &&
    s[4 * p] <= color - 3 &&
    s[4 * at(x, y - 1)] >= color - 3 &&
    s[4 * at(x, y + 1)] >= color - 3
  );
}
// JPEG ringing sometimes leaves two faint rows immediately above
// the long stroke. Require white paper on either side of each row.
function ringing(scan: Stroke) {
  const {
    line: b,
    offset: { dx },
    at,
    color,
  } = scan;
  if (color < 253) return [];
  const rows: number[][] = [];
  for (let y = b.y - 2 * b.h; y < b.y - 1; y++) {
    const row: number[] = [];
    for (let x = b.x + dx; x < b.x + b.w - dx; x++)
      if (nearWhite(scan, x, y)) row.push(at(x, y));
    if (row.length >= 0.8 * b.w) rows.push(row);
  }
  return rows.length >= 2 && rows.length <= b.h ? rows.flat() : [];
}
function detached(scan: Stroke, tail: number[]) {
  const { image, at, color, line: b } = scan;
  if (color < 253 || !tail.length) return [];
  const spots: number[] = [];
  const stop = Math.min(image.box.w - 2, b.x + b.w + image.box.h / 3);
  for (
    let y = Math.max(0, b.y - 3 * b.h);
    y <= Math.min(image.box.h - 1, b.y + 3 * b.h);
    y++
  )
    for (let x = b.x + b.w; x < stop; x++) {
      const p = at(x, y),
        shade = image.source[4 * p];
      if (
        image.mask[p] ||
        shade < color - 35 ||
        shade >= color - 15 ||
        !unchanged(image, p)
      )
        continue;
      if (adjoins(tail, p, image.width)) spots.push(p);
    }
  return spots.length <= 2 ? spots : [];
}
function adjoins(tail: number[], p: number, w: number) {
  const nearby = tail.filter(
    (v) =>
      Math.abs((v % w) - (p % w)) <= 2 &&
      Math.abs(Math.floor(v / w) - Math.floor(p / w)) <= 2,
  );
  return nearby.length >= 2;
}
// Do not feather the whole patch. The gap between a verified terminal
// and the last ringing pixel may contain a few lighter specks.
function lightGap(image: SoundImage, p: number, shade: number, color: number) {
  return (
    !image.mask[p] &&
    shade < color - 2 &&
    shade >= color - 20 &&
    unchanged(image, p)
  );
}
function fade(scan: Stroke, ring: number[], tail: number[]) {
  if (!ring.length || !tail.length) return [];
  const { image, at, color, line: b } = scan;
  const { width: w } = image;
  const end = at(b.x + b.w + 3 * b.h, b.y + b.h);
  const marks = tail.filter((i) => i <= end && i % w <= end % w);
  if (!marks.length) return [];
  const x0 = Math.max(...ring.map((i) => i % w)),
    x1 = Math.max(...marks.map((i) => i % w));
  if (x1 <= x0 || x1 - x0 > 5 * b.h) return [];
  const chosen: number[] = [];
  const start = Math.floor(Math.min(...ring) / w) - 1;
  for (let x = x0 + 1; x <= x1; x++)
    for (let y = start; y < image.box.y + b.y; y++) {
      const p = y * w + x,
        v = image.source[4 * p];
      if (lightGap(image, p, v, color)) chosen.push(p);
    }
  return chosen.length <= 4 * b.h * b.h ? chosen : [];
}
function restoreVowelPaper(image: SoundImage) {
  const scan = locateVowel(image);
  if (!scan) return;
  const part = matching(scan);
  if (!part) return;
  const points = surviving(scan, part);
  if (!points) return;
  const tail = remnants(scan),
    ring = ringing(scan);
  points.push(
    ...tail,
    ...ring,
    ...detached(scan, tail),
    ...fade(scan, ring, tail),
  );
  for (const p of points) {
    image.result.fill(scan.color, 4 * p, 4 * p + 3);
    image.mask[p] = 1;
  }
}

type Block = MangaPage["blocks"][number];
function soundWindow(c: SoundWindows) {
  const owner = c.inpaintCompositeMasks[0],
    model = c.inpaintWindowMasks[0];
  return (
    c.validationBlockIds.length === 1 &&
    !c.coverChecks &&
    !c.reviewedTitle &&
    c.inpaintWindowGroupIds[0].length === 1 &&
    c.inpaintWindowConstraints[0] === owner &&
    c.validationWindowMasks[0] === model &&
    owner !== model &&
    c.inpaintCompositeFeatherPx[0] === 0
  );
}
function singleReview(p: MangaPage) {
  const review = p.soundEffectReview;
  if (
    !review ||
    review.producer !== "hayai-regions-v1" ||
    review.contractVersion !== 3 ||
    review.manualRegions.length !== 1 ||
    review.resolvedRegions.length !== 1 ||
    review.regionOverrides.length ||
    review.dismissedRegionIds?.length
  )
    return;
  return review;
}
function manual(p: MangaPage, b: Block) {
  const review = singleReview(p);
  if (!review) return;
  const [selected] = review.manualRegions,
    [link] = review.resolvedRegions;
  if (
    link.blockId === b.id &&
    link.regionId === selected.id &&
    selected.detectorConfidence === 1 &&
    sameSoundFrame(selected.bbox, b.bbox)
  )
    return review;
}
function approved(
  p: MangaPage,
  b: Block,
  box: SoundImage["box"],
  geometry: SoundGeometry,
) {
  const review = manual(p, b);
  if (
    !review ||
    !sameSoundFrame(geometry.bboxToPixelRect(b.bbox, p, "center"), box)
  )
    return false;
  const others = p.blocks.filter((v) => v !== b);
  const clear = ({ bbox }: { bbox: Block["bbox"] }) =>
    !geometry.rectsTouchOrOverlap(box, geometry.bboxToPixelRect(bbox, p));
  return (
    others.length > 0 &&
    originalTitleScan(p, others) &&
    others.every(clear) &&
    review.regions.every(clear)
  );
}
function fits({ width, height, box: b, source, result, mask }: SoundImage) {
  return (
    b.h >= 24 &&
    b.h <= 86 &&
    b.w >= 4 * b.h &&
    b.w <= 15 * b.h &&
    b.x >= 3 &&
    b.y >= 3 &&
    b.x + b.w + 3 <= width &&
    b.y + b.h + 3 <= height &&
    mask.length === width * height &&
    source.length === mask.length * 4 &&
    result.length === source.length
  );
}
// Keep model and composite ownership intact. Only a single clean
// gap separating two registered pieces of printing is eligible.
function complete(image: SoundImage, c: SoundWindows) {
  const { box: b, width, mask } = image;
  const owner = c.inpaintCompositeMasks[0],
    model = c.inpaintWindowMasks[0];
  if (mask.buffer === owner.data.buffer || mask.buffer === model.data.buffer)
    return false;
  const has = nativeInkSampler(owner),
    read = nativeInkSampler(model);
  const columns = new Uint8Array(b.w);
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const active = has(x, y);
      if (active !== Number(!!mask[y * width + x]) || (!active && read(x, y)))
        return false;
      columns[x - b.x] |= active + read(x, y) * 2;
    }
  return separate(columns);
}
function separate(columns: Uint8Array) {
  const n = columns.length;
  const first = columns.indexOf(0),
    last = columns.lastIndexOf(0);
  return (
    first > 0 &&
    last - first >= n / 4 &&
    last < n - 1 &&
    columns.subarray(first, last + 1).every((v) => v === 0) &&
    columns.subarray(0, first).includes(3) &&
    columns.subarray(last + 1).includes(3)
  );
}
export function repairLongVowel(
  image: SoundImage,
  c: SoundWindows,
  p: MangaPage,
  b: Block,
  options: CaptionOptions,
  geometry: SoundGeometry,
  overlap: number,
  hint?: IllustratedTitleHint,
) {
  const text = b.sourceText.normalize("NFKC").trim();
  if (
    overlap ||
    hint !== "sound:" + text ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}]{1,5}ー+[ッっ][！!？?]*$/u.test(
      text,
    ) ||
    !soundWindow(c) ||
    !fits(image) ||
    !originalHorizontalSelection(p, b, options) ||
    !approved(p, b, image.box, geometry) ||
    !complete(image, c)
  )
    return;
  restoreVowelPaper(image);
}
