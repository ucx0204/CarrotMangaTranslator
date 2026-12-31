import type { MeasuredPaperPatch } from "./inpaintingEngine";
import { missedSoundPaper } from "./missedSoundPaper";
import type { TranslationBlock } from "../../shared/textTypes";
import { measureSoundBackground } from "./ideogramSoundBackground";
import { measureBurstPaper } from "./ideogramBurstPaper";
import { measureWindowMaskedRegionChange } from "./fluxChangeStats";
import { neutralCrop } from "./neutralBitmap";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { printedCells } from "./flatDialoguePaper";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  type PixelRect,
} from "./maskGeometry";
import { protectUnselectedFluxPlan } from "./patternBlockEligibility";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { PaperSelection } from "./qwenAutomaticDialogue";

import { maskComponents } from "./rasterMasks";

function detectedSound(o: PaperSelection, r: PixelRect, rect: PixelRect) {
  const s = o.typographySegmentation;
  if (
    !s ||
    s.imageWidth !== o.width ||
    s.imageHeight !== o.height ||
    rect.w * rect.h > 240_000
  )
    return;
  const matches = s.detections.filter((d) => {
    const [x, y, right, bottom] = d.box;
    return (
      d.label === "onomatopoeia" &&
      d.score >= 0.5 &&
      Math.abs(x - r.x) + Math.abs(right - r.x - r.w) < 0.22 * r.w &&
      Math.abs(y - r.y) + Math.abs(bottom - r.y - r.h) < 0.22 * r.h
    );
  });
  if (matches.length !== 1) return;
  // A box-only prediction cannot distinguish lettering from a surrounding
  // printed contour. Let the normal shape-aware planner handle that case.
  const native = matches[0].mask;
  if (!native || native.width < 2 || native.height < 2) return;
  const mask = nativeKoharuTextInstance(matches[0], o.page, "onomatopoeia");
  if (!mask) return;
  return projectWindowMask(mask, rect);
}

// Behind a balloon, even the correct rectangle for its smaller overlapping
// sound can contain much of the background type. Narrow the reserve only
// when a single actual instance independently identifies that foreground.
function reservePeer(o: PaperSelection, id: string, rect: PixelRect) {
  const peer = o.page.blocks.find((b) => b.id === id);
  if (
    peer?.textRole !== "sound" ||
    peer.imageGenerationBlocked ||
    peer.bubbleLayout
  )
    return;
  const ink = detectedSound(o, bboxToPixelRect(peer.bbox, o.page), rect);
  if (!ink) return;
  if (ink.reduce((sum, v) => sum + v, 0) < 0.08 * rect.w * rect.h) return;
  return reserveForeground(o, rect, ink);
}

function reserveForeground(
  o: PaperSelection,
  rect: PixelRect,
  ink: Uint8Array,
) {
  // A lettering edit may already have exposed the continuing background
  // stroke under this detector. Reserve detached foreground marks, not that
  // entire stroke. Keep the full instance if the visible type is ambiguous.
  const dark = ink.map((_, i) =>
    Number(
      o.bitmap[
        4 *
          ((rect.y + Math.floor(i / rect.w)) * o.width + rect.x + (i % rect.w))
      ] < 110,
    ),
  );
  const reserve = new Uint8Array(dark.length);
  for (const part of maskComponents(dark, rect.w, rect.h, 3)) {
    const { x, y, w, h } = part.rect;
    if (x && y && x + w < rect.w && y + h < rect.h) {
      mergeMaskIntoPage(reserve, rect.w, part.rect, part.data);
      continue;
    }
    if (overlapCount(part, ink, rect.w) > 0.5 * part.area)
      return { bounds: rect, data: ink };
  }
  if (!reserve.some(Boolean) && !o.page.inpaintedImagePath) return;
  return {
    bounds: rect,
    data: dilateBinaryMaskDisk(reserve, rect.w, rect.h, 2),
  };
}

type Part = ReturnType<typeof maskComponents>[number];
function overlapCount(part: Part, mask: Uint8Array, stride: number) {
  const { x, y, w } = part.rect;
  let hit = 0;
  for (let i = 0; i < part.data.length; i++)
    if (part.data[i] && mask[(y + Math.floor(i / w)) * stride + x + (i % w)])
      hit++;
  return hit;
}

function supportedStrokes(
  bounds: PixelRect,
  dark: Uint8Array,
  instance: Uint8Array,
) {
  const { w, h } = bounds;
  const ink = new Uint8Array(dark.length);
  for (const part of maskComponents(dark, w, h, 2)) {
    const count = overlapCount(part, instance, w);
    if (!count) {
      // Unlabelled pen strokes inside the word can continue behind it.
      // A flat fill would leave the two ends disconnected.
      if (interruptedArtwork(part, w, h)) return;
      continue;
    }
    const a = part.rect;
    if (
      count < 0.65 * part.area ||
      !a.x ||
      !a.y ||
      a.x + a.w >= w ||
      a.y + a.h >= h
    )
      return;
    mergeMaskIntoPage(ink, w, a, part.data);
  }
  return ink;
}

function interruptedArtwork({ rect, area }: Part, w: number, h: number) {
  return (
    area >= 8 &&
    Math.abs(rect.x + (rect.w - w) / 2) < 0.38 * w &&
    Math.abs(rect.y + (rect.h - h) / 2) < 0.38 * h
  );
}

function confirmsDarkInk(
  gray: Uint8Array,
  instance: Uint8Array,
  ink: Uint8Array,
) {
  let black = 0,
    detected = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!instance[i]) continue;
    detected++;
    if (gray[i] >= 160) continue;
    if (!ink[i]) return false;
    black++;
  }
  return black >= Math.max(42, 0.18 * detected);
}

function whiteSurroundings(
  gray: Uint8Array,
  ink: Uint8Array,
  data: Uint8Array,
) {
  let ring = 0,
    light = 0,
    bare = 0,
    white = 0;
  for (let i = 0; i < gray.length; i++) {
    const v = gray[i];
    if (!data[i]) {
      bare++;
      if (v >= 254) white++;
      continue;
    }
    if (!ink[i]) {
      ring++;
      if (v >= 249) light++;
    }
  }
  return (
    bare >= 0.38 * gray.length &&
    white >= 0.8 * bare &&
    ring >= 80 &&
    light >= 0.75 * ring
  );
}

function clipStrokes(
  r: PixelRect,
  bounds: PixelRect,
  ink: Uint8Array,
  data: Uint8Array,
  gray: Uint8Array,
) {
  const { w } = bounds;
  for (let i = 0; i < gray.length; i++) {
    if (!data[i]) continue;
    const v = gray[i];
    const x = bounds.x + (i % w),
      y = bounds.y + Math.floor(i / w);
    if (x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) {
      if (ink[i] && v < 160) return false;
      data[i] = 0;
    } else if (v === 255 || (!ink[i] && v < 240)) data[i] = 0;
  }
  return true;
}

function includeFringe(
  r: PixelRect,
  bounds: PixelRect,
  ink: Uint8Array,
  data: Uint8Array,
  gray: Uint8Array,
) {
  // JPEG noise extends to the edge of each printed cell even on pure
  // white. Leave cells shared with another pen stroke alone.
  const printed = printedCells(bounds, ink);
  const shared = printedCells(
    bounds,
    gray.map((v, i) => (v < 240 && !ink[i] ? 1 : 0)),
  );
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = (y - bounds.y) * bounds.w + x - bounds.x;
      if (printed(x, y) && !shared(x, y) && gray[i] < 255) data[i] = 1;
    }
}

// A broad brush can look like a panel line to the generative model. On
// unbroken white paper use the detected lettering itself, requiring that
// each connected piece is enclosed in the frame and supported by the
// original instance. Neighbouring speed lines remain outside the edit.
function whitePaper(
  o: PaperSelection,
  r: PixelRect,
): MeasuredPaperPatch | undefined {
  const bounds = expandRect(r, o.width, o.height, 5);
  const instance = detectedSound(o, r, bounds);
  if (!instance) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const ink = supportedStrokes(
    bounds,
    gray.map((v) => Number(v < 240)),
    instance,
  );
  if (!ink || !confirmsDarkInk(gray, instance, ink)) return;
  const data = dilateBinaryMaskDisk(ink, bounds.w, bounds.h, 3);
  if (
    !whiteSurroundings(gray, ink, data) ||
    !clipStrokes(r, bounds, ink, data, gray)
  )
    return;
  includeFringe(r, bounds, ink, data, gray);
  return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}

function unconstrainedSound(o: PaperSelection, b: TranslationBlock) {
  return (
    b.textRole === "sound" &&
    !b.bubbleLayout &&
    !b.imageGenerationBlocked &&
    !o.sourceEraseConstraintsByBlock?.[b.id] &&
    !o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length
  );
}

function selectedForIdeogram(o: PaperSelection, id: string) {
  return (
    o.measureIdeogramOutline &&
    o.conditionOnTypography &&
    o.mode === "flux-region" &&
    (o.blockId === id || o.blockIds?.includes(id))
  );
}

type Layer = { id: string; rect: PixelRect };
export type LayeredSoundPaper = MeasuredPaperPatch & { foreground?: Layer[] };

function selectedLayer(o: PaperSelection, id: string, peer: TranslationBlock) {
  return (
    peer.id !== id &&
    peer.textRole === "sound" &&
    !peer.imageGenerationBlocked &&
    peer.bubbleLayout?.origin !== "manual" &&
    o.blockIds?.includes(peer.id) &&
    !o.excludedBlockIds?.includes(peer.id)
  );
}

function foregroundSounds(o: PaperSelection, id: string, bounds: PixelRect) {
  if (o.blockId || !o.blockIds || o.blockIds.length < 2) return;
  const layers: Layer[] = [];
  for (const peer of o.page.blocks) {
    if (!selectedLayer(o, id, peer)) continue;
    const box = bboxToPixelRect(peer.bbox, o.page);
    const rect = expandRect(box, o.width, o.height, 2);
    if (
      rect.x >= bounds.x &&
      rect.y >= bounds.y &&
      rect.x + rect.w <= bounds.x + bounds.w &&
      rect.y + rect.h <= bounds.y + bounds.h &&
      rect.w * rect.h < 0.35 * bounds.w * bounds.h
    )
      layers.push({ id: peer.id, rect });
  }
  if (layers.length) return layers;
}

type Mask = Pick<MeasuredPaperPatch, "bounds" | "data">;
type Checks = {
  validationWindowMasks: Mask[];
  validationBlockIds: string[];
  pageMask: Uint8Array;
};

// Erasing a small foreground sound can reconstruct the large lettering
// behind it. Sample that area after the model edit, before the background
// pass. Neither an unselected neighbour nor a failed model crop qualifies.
export function revealSoundPaper(
  {
    page,
    working,
  }: { page: PaperSelection["page"]; working: { bitmap: Buffer } },
  bitmap: Buffer,
  checks: Checks,
  blockId: string,
  patch: LayeredSoundPaper,
) {
  const { width, height } = page;
  const layers = patch.foreground?.filter(({ id }) => {
    const mask =
      checks.validationWindowMasks[checks.validationBlockIds.indexOf(id)];
    if (!mask) return false;
    const { changedPixels, maskedPixels } = measureWindowMaskedRegionChange(
      working.bitmap,
      bitmap,
      width,
      mask,
    );
    return changedPixels >= Math.max(16, maskedPixels * 0.06);
  });
  if (!layers?.length) return;
  const fresh = measureSoundBackground(
    { page, bitmap, width, height },
    patch.bounds,
  );
  if (!fresh) return;
  const plan = {
    modelMask: fresh,
    compositeMask: fresh,
    constraint: fresh,
    featherPx: 0,
  };
  protectUnselectedFluxPlan(plan, {
    page,
    blockIds: [blockId, ...layers.map((l) => l.id)],
  });
  const b = patch.bounds;
  for (const { rect } of layers) {
    const mask = projectWindowMask(plan.compositeMask, rect);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const x = rect.x + (i % rect.w),
        y = rect.y + Math.floor(i / rect.w);
      const j = (y - b.y) * b.w + x - b.x;
      if (patch.data[j]) continue;
      checks.pageMask[y * width + x] = patch.data[j] = 1;
      patch.pixels.set(fresh.pixels.subarray(3 * j, 3 * j + 3), 3 * j);
    }
  }
}

function measuredSelection(
  o: PaperSelection,
  b: TranslationBlock,
  bounds: PixelRect,
  free: boolean,
) {
  if (free)
    return {
      patch: whitePaper(o, bounds) ?? measureBurstPaper(o, bounds),
      reserve: undefined,
    };
  return (
    missedSoundPaper(o, b, bounds, detectedSound) ?? {
      patch: undefined,
      reserve: undefined,
    }
  );
}

export function measureIdeogramSoundPaper(
  o: PaperSelection,
  b: TranslationBlock,
): LayeredSoundPaper | undefined {
  if (!selectedForIdeogram(o, b.id)) return;
  const free = unconstrainedSound(o, b);
  const bounds = bboxToPixelRect(b.bbox, o.page, "center");
  const { patch: paper, reserve } = measuredSelection(o, b, bounds, free);
  const patch = paper ?? (free ? measureSoundBackground(o, bounds) : undefined);
  if (!patch) return;
  const plan = {
    modelMask: patch,
    compositeMask: patch,
    constraint: patch,
    featherPx: 0,
  };
  protectUnselectedFluxPlan(plan, {
    ...o,
    blockId: b.id,
    soundPeer: paper ? reserve : (id, rect) => reservePeer(o, id, rect),
  });
  const data = plan.compositeMask.data;
  if (
    !data.some(Boolean) ||
    (paper && paper.data.some((v, i) => v && !data[i]))
  )
    return;
  const foreground = !paper && foregroundSounds(o, b.id, bounds);
  return { ...patch, data, ...(foreground && { foreground }) };
}
