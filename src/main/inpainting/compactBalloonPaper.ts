import type { TranslationBlock } from "../../shared/textTypes";
import { distanceFromMaskBoundary } from "../bubbleLayout/bubbleDistanceTransform";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { distanceToMask } from "./pageMaskComposite";
import {
  automaticIdeogramDialogue,
  automaticQwenDialogue,
  originalQwenPage,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import type { FluxPlan } from "./qwenSelectedPlan";
import { maskComponents } from "./rasterMasks";
import { freshAutomaticReading } from "./sharedBalloonPaper";

type Field = {
  bounds: PixelRect;
  gray: Uint8Array;
  core: Uint8Array;
  allowed: Uint8Array;
};

function compactField({ bounds: { w, h }, gray, core, allowed }: Field) {
  const bright = gray.map((v) => Number(v >= 220));
  const candidates = maskComponents(bright, w, h, 100).filter(
    ({ rect: r, area }) =>
      r.x > 1 &&
      r.y > 1 &&
      r.x + r.w < w - 1 &&
      r.y + r.h < h - 1 &&
      area > 0.44 * r.w * r.h &&
      area < 0.9 * r.w * r.h,
  );
  for (const part of candidates) {
    const field = new Uint8Array(gray.length);
    mergeMaskIntoPage(field, w, part.rect, part.data);
    const closed = fillEnclosedMaskHoles(field, w, h);
    if (core.some((v, i) => v && !closed[i])) continue;
    // A second, unrelated piece of paper next to the active bubble cannot
    // justify filling the space between the two balloons.
    let seen = 0;
    for (let i = 0; i < closed.length; i++) if (closed[i] && allowed[i]) seen++;
    if (seen < 0.62 * part.area) continue;
    const depth = distanceFromMaskBoundary(closed, w, h);
    const paper = gray.filter((_, i) => field[i] && depth[i] >= 2).sort();
    if (
      paper.length < 60 ||
      paper[Math.floor(paper.length * 0.25)] < 241 ||
      paper[paper.length >> 1] < 249
    )
      continue;
    return {
      depth,
      holes: closed.map((v, i) => Number(v && !field[i])),
      white: paper[Math.floor(paper.length * 0.8)],
    };
  }
}

function verifiedHoles(f: Field, holes: Uint8Array, depth: Float32Array) {
  const {
    bounds: { w, h },
    gray,
    core,
    allowed,
  } = f;
  const reach = distanceToMask(core, w, h);
  let selected = 0,
    ink = 0,
    covered = 0,
    dark = 0;
  for (let i = 0; i < core.length; i++) {
    if (core[i]) selected++;
    if (!holes[i]) continue;
    if (!allowed[i] || depth[i] < 2 || reach[i] > 3) return false;
    ink++;
    if (core[i]) covered++;
    if (gray[i] < 142) dark++;
  }
  return (
    densePrint(ink, dark, covered, selected) &&
    separateLetters(holes, core, w, h)
  );
}

function densePrint(
  ink: number,
  dark: number,
  covered: number,
  selected: number,
) {
  return (
    ink >= 24 &&
    dark >= 0.28 * ink &&
    covered >= 0.43 * ink &&
    covered >= 0.64 * selected
  );
}

function separateLetters(
  holes: Uint8Array,
  core: Uint8Array,
  w: number,
  h: number,
) {
  let letters = 0;
  for (const part of maskComponents(holes, w, h, 1)) {
    const { rect: r, area } = part;
    if (area <= 3) continue;
    if (Math.max(r.w, r.h) > 23) return false;
    let owned = 0;
    for (let j = 0; j < part.data.length; j++)
      if (
        part.data[j] &&
        core[(r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w)]
      )
        owned++;
    if (owned < 0.27 * area) return false;
    if (area >= 10 && Math.min(r.w, r.h) >= 3) letters++;
  }
  return letters >= 2;
}

function restore(f: Field) {
  const { gray, allowed, bounds } = f;
  const field = compactField(f);
  if (!field || !verifiedHoles(f, field.holes, field.depth)) return;
  const { depth, holes, white } = field;
  const distance = distanceToMask(holes, bounds.w, bounds.h);
  const data = holes.map((v, i) =>
    Number(
      !!v ||
        (allowed[i] && gray[i] < white && depth[i] >= 2 && distance[i] <= 2.3),
    ),
  );
  return { bounds, data, pixels: new Uint8Array(gray.length * 3).fill(white) };
}

function selection(o: PaperSelection, b: TranslationBlock, plan: FluxPlan) {
  const owners = o.sourceEraseConstraintsByBlock;
  const owner = owners?.[b.id];
  if (
    !owners ||
    !owner ||
    owner.outlinedReading ||
    !plan.speechBubble ||
    !plan.constraint ||
    !plan.usesTypographySegmentation ||
    Math.max(owner.bounds.w, owner.bounds.h) > 72 ||
    !(automaticIdeogramDialogue(o, b) || automaticQwenDialogue(o, b))
  )
    return;
  return { owners, owner, constraint: plan.constraint };
}

function compactBounds(o: PaperSelection, b: TranslationBlock) {
  const word = bboxToPixelRect(b.bbox, o.page);
  if (
    Math.max(word.w, word.h) > 72 ||
    !freshAutomaticReading(o, b, word) ||
    o.width !== o.page.width ||
    o.height !== o.page.height ||
    !/\p{Letter}.*\p{Letter}/su.test(b.sourceText)
  )
    return;
  return expandRect(word, o.width, o.height, 12);
}

function registeredField(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
) {
  const scope = selection(o, b, plan);
  if (!scope) return;
  const bounds = compactBounds(o, b);
  if (!bounds) return;
  const chosen = plan.modelMask.bounds;
  if (
    chosen.x < bounds.x ||
    chosen.y < bounds.y ||
    chosen.x + chosen.w > bounds.x + bounds.w ||
    chosen.y + chosen.h > bounds.y + bounds.h
  )
    return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const core = projectWindowMask(plan.modelMask, bounds);
  const allowed = projectWindowMask(scope.owner, bounds);
  protectNeighbours(allowed, bounds, scope, b.id, plan);
  if (!core.some(Boolean) || core.some((v, i) => v && !allowed[i])) return;
  return { bounds, gray, core, allowed };
}

function protectNeighbours(
  allowed: Uint8Array,
  bounds: PixelRect,
  { constraint, owners }: NonNullable<ReturnType<typeof selection>>,
  blockId: string,
  plan: FluxPlan,
) {
  for (const region of [plan.compositeMask, constraint]) {
    const mask = projectWindowMask(region, bounds);
    for (let i = 0; i < mask.length; i++) if (!mask[i]) allowed[i] = 0;
  }
  for (const [id, peer] of Object.entries(owners)) {
    if (id === blockId || !rectsTouchOrOverlap(bounds, peer.bounds)) continue;
    const other = projectWindowMask(peer, bounds);
    for (let i = 0; i < other.length; i++) if (other[i]) allowed[i] = 0;
  }
}

// Compact balloons leave too little paper for the usual wide sampling band.
// Verify the closed white interior and the ownership of each stroke even
// when several readings share a single model request.
export function measureCompactBalloon(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
) {
  const field = registeredField(o, b, plan);
  if (!field) return;
  const result = restore(field);
  if (
    result &&
    (originalQwenPage(o.page) || translatedQwenPage(o, bboxToPixelRect))
  )
    return result;
}
