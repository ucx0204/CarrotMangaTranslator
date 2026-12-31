import { tryPaperFringe, tryWhiteEdges } from "../runtimeSupport/nativeContour";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect,
} from "./maskGeometry";
import { paperColor } from "./flatDialoguePaper";
import { readWindowMaskPixel } from "./koharuTypographyMask";
import type { findDialogueMarks } from "./dialoguePaperMarks";

type Reading = Parameters<typeof findDialogueMarks>[0] & {
  measured?: InpaintingWindowMask;
};
// A curved black rim can depress the estimated paper on the white fringe
// of a measured patch. Require exact opaque greys before and after.
function greyPaper(data: Buffer, p: number, low: number) {
  const g = data[p];
  return g >= low && data.readUInt32LE(p) === 0xff000000 + g * 0x010101;
}
function muted(f: Reading, p: number, x: number, y: number) {
  return (
    f.measured &&
    readWindowMaskPixel(f.measured, x, y) &&
    greyPaper(f.original, p, 250) &&
    greyPaper(f.result, p, 240)
  );
}

// A single compressed pixel can dip below 250 midway through the same
// measured rim. Require identical neutral estimates on both sides.
function measuredDip(f: Reading, p: number, x: number, y: number) {
  if (!greyPaper(f.original, p, 245) || !greyPaper(f.result, p, 240))
    return false;
  const target = f.result[p];
  function agrees(u: number, v: number) {
    const i = v * f.page.width + u;
    return (
      f.changed[i] &&
      !f.protectedMask?.[i] &&
      f.result[i * 4] === target &&
      readWindowMaskPixel(f.owner, u, v) &&
      muted(f, i * 4, u, v)
    );
  }
  return (
    (agrees(x, y - 1) && agrees(x, y + 1)) ||
    (agrees(x - 1, y) && agrees(x + 1, y))
  );
}

function paperLevel(f: Reading, i: number, x: number, y: number) {
  const p = i * 4,
    b = f.result[p],
    g = f.result[p + 1],
    r = f.result[p + 2];
  const low = Math.min(b, g, r);
  if (f.result[p + 3] === 255 && low >= 245 && Math.max(b, g, r) - low <= 2)
    return 0;
  if (
    muted(f, p, x, y) ||
    (f.measured &&
      readWindowMaskPixel(f.measured, x, y) &&
      measuredDip(f, p, x, y))
  )
    return 1;
}

// A crop can look like white paper while retaining a grey copy of the
// printing after blending. Require untouched white substrate, real erased
// strokes and a uniformly blank *entire* changed reading. Never expand the
// erase mask, flatten neighbouring artwork or brighten off-white stock.
function paperFringe(f: Reading, word: PixelRect) {
  const targets: number[] = [];
  let plain = 0,
    light = 0,
    area = 0,
    ink = 0,
    dim = 0,
    ghost = 0;
  for (let y = word.y; y < word.y + word.h; y++)
    for (let x = word.x; x < word.x + word.w; x++) {
      if (!readWindowMaskPixel(f.owner, x, y)) continue;
      const i = y * f.page.width + x,
        p = i * 4;
      const before = f.original[p + 1];
      area++;
      plain += Number(f.original.readUInt32LE(p) === 0xffffffff);
      light += Number(before >= 225);
      if (!f.changed[i] || f.protectedMask?.[i]) continue;
      const level = paperLevel(f, i, x, y);
      if (level === undefined) return;
      dim += level;
      ink += Number(before < 140);
      if (f.result.readUInt32LE(p) === 0xffffffff) continue;
      targets.push(i);
      ghost += Number(before < 140);
    }
  if (
    plain >= Math.max(0.4 * area, 0.54 * light) &&
    ink >= Math.max(72, 20 * dim) &&
    ghost >= Math.max(10, ink * 0.02)
  )
    return targets;
}

export function levelWhitePaper(f: Reading) {
  const { page, block } = f;
  const word = sourceBox(block, page);
  if (word.w * word.h > 180000) return;
  const otherReadings = () =>
    page.blocks
      .filter((b) => b.id !== block.id)
      .map((b) => sourceBox(b, page))
      .filter((b) => rectsTouchOrOverlap(word, b));
  if (tryWhiteEdges(f, word, otherReadings)) return;
  const targets = tryPaperFringe(f, word) ?? paperFringe(f, word);
  if (!targets || targets.length < 18) return;
  const color = paperColor({
    original: f.original,
    stride: page.width,
    word,
    bounds: word,
    maxChroma: 8,
  });
  if (!color?.every((v) => v === 255)) return;
  const peers = otherReadings();
  for (const i of targets) {
    const pt = { x: i % page.width, y: Math.floor(i / page.width) };
    if (!peers.some((b) => pointInRect(pt, b)))
      f.result.writeUInt32LE(0xffffffff, i * 4);
  }
}
