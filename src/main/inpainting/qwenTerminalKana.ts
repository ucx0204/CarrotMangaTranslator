import type { MangaPage } from "../../shared/libraryTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type { BubbleLayoutBlockPatch } from "./bubbleLayoutRunnerPatches";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
  trimWindowMask,
  unionWindowMasks,
} from "./koharuTypographyMask";
import {
  expandRect,
  bboxToPixelRect,
  mergeMaskIntoPage,
  pointInRect,
  resolveBlockSourceBboxInPixels,
  type PixelRect,
} from "./maskGeometry";
import { nativeLuminance } from "./qwenOutlinedLettering";
import { printMaskGrid, knockoutRings } from "./qwenPrintedPigment";
import { enclosedParts, sameInk } from "./qwenSmallSound";

export const terminalPrint = {
  bboxToPixelRect,
  mergeMaskIntoPage,
  unionWindowMasks,
  readWindowMaskPixel,
  nativeKoharuTextInstance,
  nativeLuminance,
  printMaskGrid,
  knockoutRings,
};

type Selection = {
  page: MangaPage;
  block: MangaPage["blocks"][number];
  sourceRect: PixelRect;
  segmentation?: KoharuTypographySegmentation;
};
type Part = ReturnType<typeof enclosedParts>[number];
type Field = Parameters<typeof enclosedParts>[0];

function eligible({ block, sourceRect: box, page }: Selection) {
  const review = page.soundEffectReview;
  return (
    block.textRole === "sound" &&
    !block.inpaintExcluded &&
    block.bubbleLayout?.origin !== "manual" &&
    /^[ぁ-ゖァ-ヺー]{1,5}っ$/u.test(
      block.sourceText.normalize("NFKC").trim(),
    ) &&
    box.w >= 24 &&
    box.h >= 24 &&
    box.w * box.h <= 96000 &&
    !review?.resolvedRegions.some(
      (r) =>
        r.blockId === block.id &&
        review.manualRegions.some((m) => m.id === r.regionId),
    )
  );
}

function soundInk({ segmentation, page, sourceRect: b }: Selection) {
  const hits = segmentation?.detections.filter(
    ({ label, box: [x, y, r, e] }) =>
      label === "onomatopoeia" &&
      x < b.x + b.w &&
      y < b.y + b.h &&
      r > b.x &&
      e > b.y &&
      r - x < 1.5 * b.w &&
      e - y < 1.5 * b.h,
  );
  if (hits?.length === 1)
    return nativeKoharuTextInstance(hits[0], page, "onomatopoeia");
}

function atReadingEnd(p: Part, { bounds, rect }: Field) {
  const { x, y, w, h } = p.rect;
  const u = (x + w / 2 + bounds.x - rect.x) / rect.w;
  const v = (y + h / 2 + bounds.y - rect.y) / rect.h;
  return v >= 0.72 || (u >= 0.7 && v >= 0.4);
}

// The horizontal sweep turns down on the right. Check the lower tip as
// well, so a pair of accents or a short speed line cannot finish the word.
export function isTerminalKanaHook(p: Part) {
  const { w, h } = p.rect;
  if (w < 7 || h < 6 || w < 0.67 * h || w > 1.85 * h) return false;
  const top = span(p, 0, Math.ceil(h / 3));
  const tip = span(p, Math.ceil((2 * h) / 3), h);
  return (
    top.left < 0.26 &&
    top.right > 0.82 &&
    tip.left > 0.19 &&
    tip.right - tip.left < 0.62 &&
    tip.right > 0.43
  );
}

function span(p: Part, start: number, end: number) {
  const { w } = p.rect;
  let left = w,
    right = 0;
  for (let i = start * w; i < end * w; i++) {
    if (!p.data[i]) continue;
    left = Math.min(left, i % w);
    right = Math.max(right, (i % w) + 1);
  }
  return { left: left / w, right: right / w };
}

function follows(head: Part, tail: Part) {
  if (head.area < 2 * tail.area) return false;
  const a = head.rect,
    b = tail.rect;
  const dx = (b.x + b.w / 2 - a.x) / a.w;
  const dy = (b.y + b.h / 2 - a.y) / a.h;
  return (
    (dx >= 0.7 && Math.abs(dy - 0.5) < 1.1) ||
    (dy >= 0.76 && Math.abs(dx - 0.5) < 0.8)
  );
}

function measure(
  p: Part,
  field: Field,
  detected: InpaintingWindowMask,
  selected: InpaintingWindowMask,
) {
  const { bounds, gray } = field;
  let hits = 0,
    owned = 0;
  const tones: number[] = [];
  p.data.forEach((v, i) => {
    if (!v) return;
    const x = p.rect.x + (i % p.rect.w),
      y = p.rect.y + Math.floor(i / p.rect.w);
    const px = bounds.x + x,
      py = bounds.y + y;
    hits += Number(!!readWindowMaskPixel(detected, px, py));
    owned += Number(!!readWindowMaskPixel(selected, px, py));
    tones.push(gray[y * bounds.w + x]);
  });
  tones.sort((a, b) => a - b);
  return {
    detected: hits / p.area,
    selected: owned / p.area,
    tone: tones[Math.floor(tones.length / 4)],
  };
}

// Free-standing sound windows receive an 11-pixel paste envelope in
// prepareGroupedRegionWindows. Include that seam and the 2.2-pixel ink
// support in the clearance check, even beyond the source rectangle.
const isolatedClearance = 14;

function paper(field: Field, part: Part, isolated = false) {
  const { bounds, gray } = field;
  const ink = new Uint8Array(gray.length);
  mergeMaskIntoPage(ink, bounds.w, part.rect, part.data);
  const distances = printMaskGrid(bounds.w, bounds.h).distance(ink);
  let count = 0,
    light = 0;
  for (let i = 0; i < distances.length; i++) {
    const d = distances[i];
    if (isolated && d > 3.6 && d <= isolatedClearance && gray[i] < 175) return;
    if (!d || d > 3.6) continue;
    if (gray[i] < 130) return;
    if (d < 2) continue;
    count++;
    light += Number(gray[i] >= 215);
  }
  if (light > 0.9 * count) return distances;
}

function gap(head: Part, distance: Float32Array, stride: number) {
  const { x, y, w } = head.rect;
  let shortest = Infinity;
  head.data.forEach((v, i) => {
    if (v)
      shortest = Math.min(
        shortest,
        distance[(y + Math.floor(i / w)) * stride + x + (i % w)],
      );
  });
  return shortest;
}

// Require one connected face at both ink thresholds. Fine hatching can
// otherwise merge into an apparent hook at the lighter threshold.
function stableInk(field: Field) {
  const possible = enclosedParts(field, 130, false, 2).filter(
    (p) => p.area >= 20,
  );
  if (possible.length > 32) return [];
  const dark = enclosedParts(field, 74, false, 2).filter((p) => p.area >= 11);
  return possible.filter((p) =>
    dark.some((q) => q.area >= 0.55 * p.area && sameInk(p, q) > 0.92 * q.area),
  );
}

// Grow only into exposed paper. Adjacent dialogue keeps its source ink
// even when the reviewed sound rectangle overlaps the dialogue rectangle.
function reserveNeighbors(
  { block, page }: Selection,
  mask: InpaintingWindowMask,
  patches: readonly BubbleLayoutBlockPatch[] = [],
) {
  const peers = page.blocks
    .filter((b) => b.id !== block.id)
    .map((b) =>
      expandRect(
        resolveBlockSourceBboxInPixels(b, page),
        page.width,
        page.height,
        2,
      ),
    );
  const { bounds, data } = mask;
  let total = 0,
    clipped = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    total++;
    if (
      patches.some(
        (p) =>
          p.blockId !== block.id &&
          p.sourceEraseConstraint &&
          readWindowMaskPixel(p.sourceEraseConstraint, x, y),
      )
    )
      return;
    if (peers.some((r) => pointInRect({ x, y }, r))) {
      data[i] = 0;
      clipped++;
    }
  }
  if (clipped <= 0.08 * total) return trimWindowMask(mask);
}

/** Only a fresh automatic balloon may recover its cut main kana as well.
 * A free-standing reading may add just the undetected, isolated small tsu. */
export function terminalKanaInk(
  input: Selection,
  bitmap: Buffer,
  selected: InpaintingWindowMask,
  fresh?: readonly BubbleLayoutBlockPatch[],
) {
  if (!eligible(input) || selected.outlinedReading) return;
  const detected = soundInk(input);
  if (!detected) return;
  const { page, sourceRect: rect } = input;
  const bounds = expandRect(rect, page.width, page.height, isolatedClearance);
  const field = {
    bounds,
    rect,
    gray: nativeLuminance(bitmap, page.width, bounds),
  };
  const parts = stableInk(field);
  const hooks = parts.filter(isTerminalKanaHook);
  if (hooks.length !== 1 || !atReadingEnd(hooks[0], field)) return;
  const hook = hooks[0];
  const tail = measure(hook, field, detected, selected);
  if (tail.selected > 0.15 || (fresh && tail.detected < 0.84)) return;
  const distances = paper(field, hook, !fresh);
  if (!distances) return;
  const heads = parts.filter((p) => {
    if (!follows(p, hook)) return false;
    const prior = measure(p, field, detected, selected);
    return (
      prior.detected >= 0.72 &&
      prior.selected >= (fresh ? 0.24 : 0.65) &&
      Math.abs(prior.tone - tail.tone) <= 20 &&
      gap(p, distances, bounds.w) <= 1.35 * Math.max(hook.rect.w, hook.rect.h)
    );
  });
  if (heads.length !== 1) return;
  const body = paper(field, heads[0]);
  if (!body) return;
  const data = Uint8Array.from(distances, (d, i) =>
    Number(d <= 2.2 || (fresh && body[i] <= 2.2)),
  );
  return reserveNeighbors(input, { bounds, data }, fresh);
}
