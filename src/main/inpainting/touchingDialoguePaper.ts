import { erodeBinaryMask } from "../bubbleLayout/bubbleDistanceTransform";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { registeredPrint } from "./crossingDialogueInk";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { distanceToMask } from "./pageMaskComposite";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { visitMaskComponents } from "./rasterMasks";

type Field = {
  bounds: PixelRect;
  gray: Uint8Array;
  owner: Uint8Array;
  core: Uint8Array;
  ink: number;
};

function copyRuns(runs: readonly number[], into: Uint8Array) {
  for (let i = 0; i < runs.length; i += 2) into.fill(1, runs[i], runs[i + 1]);
}
function overlap(runs: readonly number[], mask: Uint8Array) {
  let count = 0;
  for (let i = 0; i < runs.length; i += 2)
    for (let j = runs[i]; j < runs[i + 1]; j++) count += mask[j];
  return count;
}
function strokes(bounds: PixelRect, detected: Uint8Array, gray: Uint8Array) {
  const { w, h } = bounds;
  const n = detected.reduce((sum, v) => sum + Number(!!v), 0);
  if (n < 160 || n > w * h * 0.29) return;
  const core = new Uint8Array(detected.length);
  // A clipped spike entering the detector can produce a tiny isolated island.
  // Never whiten it just because a neighbouring character is selected.
  let groups = 0,
    ink = 0;
  visitMaskComponents(
    detected,
    w,
    h,
    Math.max(12, n * 0.01),
    (runs, area, r) => {
      if (Math.min(r.w, r.h) < 4) return;
      groups++;
      ink += area;
      copyRuns(runs, core);
    },
  );
  if (groups < 3 || ink < 0.98 * n) return;
  let dark = 0;
  for (let i = 0; i < core.length; i++) if (core[i] && gray[i] < 155) dark++;
  if (dark < ink * 0.69) return;
  return { core, ink };
}

// Require repeated, independently enclosed strokes and a separate letter
// joined to the surrounding line art. A solid detector rectangle fails here.
function connectedPrint({ bounds: { w, h }, core, gray, ink }: Field) {
  let anchors = 0,
    joined = 0;
  const tone = gray.map((v) => Number(v < 210));
  visitMaskComponents(tone, w, h, Math.max(20, 0.03 * ink), (runs, area, r) => {
    const selected = overlap(runs, core);
    if (selected < Math.max(20, ink * 0.03)) return;
    if (selected >= 0.84 * area && Math.min(r.w, r.h) >= 6) anchors++;
    if (selected < 0.44 * area) joined++;
  });
  return anchors >= 2 && joined > 0;
}

// Remove only the registered cores from a temporary copy. If that exposes a
// closed sheet of paper supported by the detected balloon, its silhouette
// bounds the anti-aliasing we can remove at a point of contact.
export function enclosedPaperField({
  bounds: { w, h },
  gray,
  ink,
  core,
  owner,
}: Field) {
  const bright = gray.map((v, i) => Number(v >= 230 || core[i]));
  const inside = new Uint8Array(bright.length);
  visitMaskComponents(bright, w, h, ink * 2.2, (runs, area, r) => {
    if (
      !r.x ||
      !r.y ||
      r.x + r.w === w ||
      r.y + r.h === h ||
      area < 0.52 * r.w * r.h
    )
      return;
    if (overlap(runs, core) !== ink || overlap(runs, owner) < area * 0.96)
      return;
    copyRuns(runs, inside);
  });
  let paper = 0,
    pure = 0;
  for (let i = 0; i < inside.length; i++) {
    if (!inside[i] || core[i]) continue;
    paper++;
    if (gray[i] >= 248) pure++;
  }
  if (!paper || pure < 0.928 * paper) return;
  const field = fillEnclosedMaskHoles(inside, w, h);
  const grown = dilateBinaryMaskDisk(field, w, h, 3);
  return erodeBinaryMask(grown, w, h, 3);
}
function measuredInk(f: Field, interior: Uint8Array, safe: PixelRect) {
  const {
    bounds: { w, h },
    core,
    gray,
  } = f;
  const data = new Uint8Array(core.length);
  const reach = distanceToMask(core, w, h);
  const outside = distanceToMask(
    interior.map((v) => 1 - v),
    w,
    h,
  );
  for (let i = 0; i < core.length; i++) {
    if (!interior[i] || gray[i] === 255) continue;
    if (reach[i] > (gray[i] < 218 ? 3.25 : 7)) {
      // Unexplained ink inside the balloon can be another reading or a motif.
      if (gray[i] < 218 && outside[i] > 2.1) return;
      continue;
    }
    const x = f.bounds.x + (i % w),
      y = f.bounds.y + Math.floor(i / w);
    if (!pointInRect({ x, y }, safe)) return;
    data[i] = 1;
  }
  if (!limitedContact(f, data, outside)) return;
  return { bounds: f.bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}

function limitedContact(
  { owner, gray, ink }: Field,
  data: Uint8Array,
  outside: Float32Array,
) {
  let edge = 0,
    extra = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    if (!owner[i]) extra++;
    if (outside[i] < 1.8 && gray[i] < 160) edge++;
  }
  return edge > 0 && edge <= ink * 0.02 && extra <= ink * 0.02;
}

export function touchingDialoguePaper(
  input: Parameters<typeof registeredPrint>[0],
  segmentation: Parameters<typeof registeredPrint>[1],
) {
  const { word, page, bitmap } = input;
  const side = Math.min(word.w, word.h);
  if (side < 28 || Math.max(word.w, word.h) < 1.35 * side) return;
  const scope = registeredPrint(input, segmentation);
  if (
    !scope ||
    !segmentation.detections.some(
      (d) =>
        d.label === "bubble" &&
        d.mask &&
        d.score >= 0.68 &&
        d.box[0] <= word.x + 4 &&
        d.box[1] <= word.y + 4 &&
        d.box[2] >= word.x + word.w - 4 &&
        d.box[3] >= word.y + word.h - 4,
    )
  )
    return;
  const safe = expandRect(word, page.width, page.height, 4);
  if (scope.peers.some((p) => rectsTouchOrOverlap(p, safe))) return;
  const bounds = expandRect(
    word,
    page.width,
    page.height,
    Math.ceil(side * 0.38),
  );
  if (bounds.w * bounds.h > 260000) return;
  const gray = neutralCrop({ width: page.width, bitmap }, bounds);
  if (!gray) return;
  const print = strokes(bounds, projectWindowMask(scope.print, bounds), gray);
  if (!print) return;
  const field = {
    bounds,
    gray,
    ...print,
    owner: projectWindowMask(input.owner, bounds),
  };
  if (field.core.some((v, i) => v && !field.owner[i]) || !connectedPrint(field))
    return;
  const inside = enclosedPaperField(field);
  if (inside) return measuredInk(field, inside, safe);
}
