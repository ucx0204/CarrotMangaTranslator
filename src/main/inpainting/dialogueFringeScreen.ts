import type { ContourField as Field } from "./dialogueContourTrace";
import { registeredReading } from "./crossingDialogueInk";
import { admitted, measuredDots } from "./dialogueContourBanks";
import { restoreFringePanel } from "./dialogueFringePanel";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  expandRect,
  pointInRect,
  type PixelRect as Rect,
} from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import { boxAverage } from "./screenedSoundTexture";
import { median } from "./qwenSoundRim";

type Reading = { print: Mask; balloon: Mask; peers: Rect[]; word: Rect };

function screenStrip(f: Field, reading: Reading, part: Rect) {
  const r = expandRect(part, f.page.width, f.page.height, 64);
  if (r.w * r.h > 130000) return;
  const n = r.w * r.h;
  const index = (i: number) =>
    (r.y + Math.floor(i / r.w)) * f.page.width + r.x + (i % r.w);
  const gray = Uint8Array.from(
    { length: n },
    (_, i) => f.original[4 * index(i) + 1],
  );
  const result = Uint8Array.from(gray, (_, i) => f.result[4 * index(i) + 1]);
  const mask = gray.map((_, i) => Number(!!f.changed[index(i)]));
  const balloon = projectWindowMask(reading.balloon, r);
  const print = projectWindowMask(reading.print, r);
  const ink = gray.map((v, i) => Number(v < 145 && !!print[i] && !!mask[i]));
  const distance = distanceToMask(mask, r.w, r.h);
  const near = distanceToMask(ink, r.w, r.h);
  const before = Float32Array.from(gray),
    after = Float32Array.from(result),
    tmp = new Float32Array(n);
  boxAverage(before, r, tmp, 3);
  boxAverage(after, r, tmp, 3);
  return {
    r,
    index,
    gray,
    result,
    mask,
    balloon,
    distance,
    near,
    before,
    after,
  };
}
type Strip = NonNullable<ReturnType<typeof screenStrip>>;

function untouched(s: Strip, i: number) {
  return (
    s.distance[i] >= 4 &&
    !s.balloon[i] &&
    s.before[i] > 160 &&
    s.before[i] < 215
  );
}

// Require a continuous, several-dot-wide strip beyond this gap. A checker
// corner, a line beside the word or scattered dust cannot prove that the
// same dots should also be present in a white region.
function extendsBeyond(s: Strip, i: number, dx: number, dy: number) {
  const { w, h } = s.r;
  for (let t = 9; t <= 37; t += 3) {
    const x = (i % w) + t * dx,
      y = Math.floor(i / w) + t * dy;
    if (x < 4 || y < 4 || x >= w - 4 || y >= h - 4) return false;
    for (const across of [-3, 0, 3]) {
      const p = y * w + x + across * (dy - dx * w);
      if (!untouched(s, p)) return false;
    }
  }
  return true;
}

function bandLevel(s: Strip, i: number) {
  for (const [dx, dy] of [
    [1, 0],
    [1, 1],
    [0, 1],
    [1, -1],
  ])
    for (const side of [1, -1]) {
      const offset = side * (dx + s.r.w * dy) * 8;
      const a = i + offset,
        b = i - offset;
      if (
        !untouched(s, a) ||
        !s.mask[b] ||
        s.after[b] < 145 ||
        s.after[b] > 216
      )
        continue;
      if (Math.abs(s.before[a] - s.after[b]) > 24) continue;
      if (extendsBeyond(s, i, dx * side, dy * side)) return s.before[a];
    }
}

function usable(f: Field, reading: Reading, s: Strip, i: number) {
  const col = i % s.r.w;
  if (col < 9 || col >= s.r.w - 9) return false;
  const x = s.r.x + col,
    y = s.r.y + Math.floor(i / s.r.w);
  return (
    !s.balloon[i] &&
    s.near[i] <= 10 &&
    pointInRect({ x, y }, reading.word) &&
    admitted(f, reading.peers, x, y, s.index(i))
  );
}

function alongBand(f: Field, reading: Reading, s: Strip) {
  const seed = new Uint8Array(s.gray.length),
    levels = [];
  for (let i = 0; i < seed.length; i++) {
    if (s.near[i] > 8 || s.result[i] < 224 || !usable(f, reading, s, i))
      continue;
    const level = bandLevel(s, i);
    if (!level) continue;
    seed[i] = 1;
    levels.push(level);
  }
  if (levels.length < 20) return;
  const match = sampleStrip(f, s, median(levels));
  if (match) return { match, near: distanceToMask(seed, s.r.w, s.r.h) };
}

function sampleStrip(f: Field, s: Strip, tone: number) {
  const points = [];
  const bank = new Uint8Array(s.gray.length);
  for (let j = 0; j < bank.length; j++) {
    if (s.balloon[j] || s.distance[j] <= 7 || s.gray[j] <= 43) continue;
    if (Math.abs(s.before[j] - tone) >= 12) continue;
    const i = 4 * s.index(j);
    if (
      f.original[i + 3] !== 255 ||
      Math.abs(f.original[i] - s.gray[j]) > 4 ||
      Math.abs(f.original[i + 2] - s.gray[j]) > 4
    )
      continue;
    bank[j] = 1;
    points.push(j);
  }
  return measuredDots({ width: s.r.w, gray: s.gray, points, bank });
}

function fillStrip(f: Field, reading: Reading, s: Strip) {
  const band = alongBand(f, reading, s);
  if (!band) return;
  for (let j = 0; j < s.gray.length; j++) {
    if (band.near[j] > 3 || s.result[j] < 165 || !usable(f, reading, s, j))
      continue;
    const sample = band.match(j);
    if (sample === undefined) continue;
    const value = s.gray[sample];
    if (value > 225 || s.result[j] - value < 25) continue;
    const i = s.index(j);
    f.result.fill(value, 4 * i, 4 * i + 3);
    f.changed[i] = 1;
  }
}

export function restoreSplitBorder(
  f: Field,
  word: Rect,
  part: Rect,
  bubbles: Field["segmentation"]["detections"],
  peers: Rect[],
) {
  if (
    f.readingBounds ||
    bubbles.length !== 1 ||
    !pointInRect({ x: part.x + part.w / 2, y: part.y + part.h / 2 }, word)
  )
    return;
  const registered = registeredReading(
    {
      bitmap: f.original,
      page: f.page,
      owner: f.owner,
      word,
      peers,
      reading: f.block.sourceText,
    },
    f.segmentation,
  );
  if (!registered) return;
  const balloon = nativeKoharuTextInstance(bubbles[0], f.page, "bubble");
  if (!balloon) return;
  const reading = { ...registered, balloon, word };
  const strip = screenStrip(f, reading, part);
  if (strip) fillStrip(f, reading, strip);
  restoreFringePanel(f, part, word, reading.print, reading.peers);
}
