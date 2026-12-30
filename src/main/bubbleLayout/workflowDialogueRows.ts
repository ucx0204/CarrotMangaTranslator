import type { MangaPage } from "../../shared/libraryTypes";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import type { BlockBubbleCandidate } from "./bubbleBlockAssociation";
import { extractPromptedMaskRegions } from "./bubbleMaskComponents";
import {
  isMaskOwnedPoint,
  type BubbleMaskOwnership,
} from "./bubbleMaskOwnership";
import type { RefinedBubbleRegion } from "./bubbleMaskTypes";
import { buildBubbleShapeProfile } from "./bubbleShapeProfileBuilder";
import { refineKoharuBubbleMask } from "./koharuMaskRefinement";
import { joinedPair } from "./workflowJoinedDialogue";

type Layout = NonNullable<TranslationBlock["bubbleLayout"]>;
type Reading = {
  block: TranslationBlock;
  source: BBox;
  layout: Layout;
  area: number;
  length: number;
};

function coveredArea(box: BBox, layout: Layout, page: MangaPage) {
  const fraction = layout.regions[0].spans.reduce(
    (area, s) =>
      area + (s.blockEnd - s.blockStart) * (s.inlineEnd - s.inlineStart),
    0,
  );
  return (fraction * box.w * box.h * page.width * page.height) / 1e6;
}

function closeToEdge(b: BBox, frame: BBox) {
  return (
    Math.min(
      b.x - frame.x,
      b.y - frame.y,
      frame.x + frame.w - b.x - b.w,
      frame.y + frame.h - b.y - b.h,
    ) <= 0
  );
}

function centre(rect: BBox) {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

function sharesTallFrame(a: Reading, b: Reading, box: BBox) {
  const right = centre(a.source),
    left = centre(b.source);
  const [small, large] = a.area < b.area ? [a, b] : [b, a];
  // A compact second voice which crosses a rim can be assigned only
  // the narrow tail of a diagonal cell. Do not split ordinary pairs again.
  return (
    box.h >= 1.1 * box.w &&
    right.x - left.x >= 0.2 * box.w &&
    left.y - right.y >= 0.12 * box.h &&
    right.y >= box.y &&
    left.y <= box.y + box.h &&
    right.x <= box.x + box.w &&
    left.x >= box.x &&
    closeToEdge(small.source, box) &&
    small.area < box.w * box.h * 0.16 &&
    large.area >= box.w * box.h * 0.32
  );
}

function measured(b: TranslationBlock) {
  return (
    b.fontSizeIntent === "source-match" &&
    Number(b.sourceFontSizeConfidence) >= 0.5 &&
    Number(b.sourceFontFacePx) > 0
  );
}

function splitRow(first: Reading, last: Reading, h: number, gap: number) {
  if (!measured(first.block) || !measured(last.block)) {
    const upper = measured(last.block);
    const [short, other] = upper ? [first, last] : [last, first];
    if (short.length > 3 || !measured(other.block) || !short.block.autoFitText)
      return;
    // One row plus its round cap. An unconstrained auto-fit exclamation
    // can otherwise grow much larger than the measured adjacent dialogue.
    const band = Math.round(Number(other.block.sourceFontFacePx) * 2 + gap / 2);
    if (band < h * 0.23 || band > h * 0.45) return;
    return upper ? band : h - band;
  }
  return Math.round(
    h *
      Math.min(0.7, Math.max(0.3, first.length / (first.length + last.length))),
  );
}

function rowBand(
  r: RefinedBubbleRegion,
  start: number,
  end: number,
  neighbour?: BubbleMaskOwnership,
) {
  const width = r.width,
    height = end - start;
  if (height < 10) return;
  const mask = r.mask.slice(start * width, end * width);
  // The straight cut around a neighbouring column does not account for
  // the curved boundary between voices. Keep its whole original claim.
  if (neighbour) {
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const x = r.bounds.x + (i % width),
        y = r.bounds.y + start + Math.floor(i / width);
      if (isMaskOwnedPoint(neighbour, x, y, 0) !== false) mask[i] = 0;
    }
  }
  const regions = extractPromptedMaskRegions({
    mask,
    width,
    height,
    cropX: r.bounds.x,
    cropY: r.bounds.y + start,
    promptBoxes: [],
    minimumArea: 24,
  });
  if (neighbour && regions.length !== 1) return;
  return regions[0];
}

function neckAtRow(r: RefinedBubbleRegion, cut: number) {
  const span = r.mask.subarray(cut * r.width, (cut + 1) * r.width);
  return (
    span.indexOf(1) < 0 ||
    span.lastIndexOf(1) - span.indexOf(1) + 1 < r.width * 0.68 ||
    span.subarray(span.indexOf(1), span.lastIndexOf(1)).includes(0)
  );
}

type Claims = ReadonlyMap<TranslationBlock, readonly BlockBubbleCandidate[]>;
type Patches = ReadonlyMap<string, BubbleLayoutBlockPatch>;
type Options = {
  page: MangaPage;
  policy: BubbleLayoutPolicy;
  paddingRatio?: number;
};
function readOwners(
  page: MangaPage,
  blocks: TranslationBlock[],
  claims: Claims,
  patches: Patches,
) {
  const readings: Reading[] = [];
  for (const block of blocks) {
    const source = claims.get(block)?.[0].ownershipPartition?.ownerBox;
    const patch = patches.get(block.id),
      layout = patch?.bubbleLayout;
    if (
      !source ||
      !patch?.renderBbox ||
      layout?.regions.length !== 1 ||
      layout.direction !== "horizontal"
    )
      return;
    readings.push({
      block,
      source,
      layout,
      area: coveredArea(patch.renderBbox, layout, page),
      length: Array.from(block.translatedText.replace(/\s/gu, "")).length,
    });
  }
  return readings;
}

// A third voice may already have a clear column of its own. Reflow only
// the stacked pair beside it when a long aside is squeezed into a corner.
function stackedPair(readings: Reading[], box: BBox, gap: number) {
  if (
    !readings.every(
      ({ block }) => measured(block) && block.workflowOrigin?.sizeApplied,
    )
  )
    return;
  const [left, middle, right] = readings.sort(
    (a, b) => centre(a.source).x - centre(b.source).x,
  );
  const before = middle.source.x - left.source.x - left.source.w;
  const after = right.source.x - middle.source.x - middle.source.w;
  if (Math.max(before, after) < gap) return;
  const other = before > after ? left : right,
    paired = other === left ? right : left;
  const [small, large] =
    middle.area < paired.area ? [middle, paired] : [paired, middle];
  const overlap = Math.min(middle.source.w, paired.source.w);
  if (
    Math.min(before, after) > -0.15 * overlap ||
    Math.abs(centre(small.source).y - centre(large.source).y) < 0.2 * box.h ||
    small.length < 5 ||
    large.length < 3 ||
    small.area > 0.15 * box.w * box.h ||
    small.area / small.length > 0.4 * (large.area / large.length)
  )
    return;
  return {
    other,
    pair: [middle, paired],
    small,
    overlap,
    onLeft: other === left,
  };
}

function besideColumn(
  page: MangaPage,
  readings: Reading[],
  claims: Claims,
  patches: Patches,
  box: BBox,
  gap: number,
) {
  if (readings.length !== 3) return;
  const stack = stackedPair(readings, box, gap);
  if (!stack) return;
  const { other, pair, small, overlap, onLeft } = stack;
  const field = claims.get(other.block)?.[0].ownershipPartition?.maskOwnership;
  const kept = patches.get(other.block.id)?.renderBbox;
  if (!field || !kept) return;
  const x = onLeft
    ? Math.ceil(
        Math.max(
          other.source.x + other.source.w,
          ((kept.x + kept.w) * page.width) / 1000,
        ),
      ) + gap
    : box.x;
  const end = !onLeft
    ? Math.floor(Math.min(other.source.x, (kept.x * page.width) / 1000)) - gap
    : box.x + box.w;
  if (end - x < overlap || box.h < 1.1 * (end - x)) return;
  return {
    pair,
    box: { ...box, x, w: end - x },
    field,
    small,
  };
}

function layoutRows(
  options: Options,
  patches: Patches,
  readings: Reading[],
  gap: number,
  regions: Array<RefinedBubbleRegion | undefined>,
) {
  const { page } = options;
  const replacements: BubbleLayoutBlockPatch[] = [];
  for (const [index, { block, layout, source }] of readings.entries()) {
    const region = regions[index];
    if (!region || !layout.sourceImageRevision) return;
    const profile = buildBubbleShapeProfile({
      regions: [region],
      pageWidth: page.width,
      pageHeight: page.height,
      textBounds: source,
      renderDirection: "horizontal",
      sourceDirection: block.sourceDirection,
      confidence: layout.confidence,
      modelId: layout.modelId + "+dialogue-rows-v1",
      sourceImageRevision: layout.sourceImageRevision,
      insetPx: 0,
      regionGapPx: gap,
      paddingRatio: block.bubbleLayoutPaddingRatio ?? options.paddingRatio,
    });
    if (!profile) return;
    replacements.push({
      ...patches.get(block.id),
      blockId: block.id,
      ...profile,
    });
  }
  return replacements;
}

function sharedFrame(
  { page, policy }: Options,
  shared: BlockBubbleCandidate,
  readings: Reading[],
) {
  const mask = shared.bubbleDetection.mask;
  if (!mask) return;
  const result = refineKoharuBubbleMask({
    mask,
    imageWidth: page.width,
    imageHeight: page.height,
    bubbleBox: shared.bubbleBox,
    promptBoxes: readings.map((r) => r.source),
    policy,
    fontSizePx: 0,
    outlineWidthPx: 0,
  });
  if (result?.regions.length !== 1) return;
  const frame = result.regions[0];
  if (frame.area < 0.68 * frame.width * frame.height) return;
  return frame;
}

function splitBands(
  frame: RefinedBubbleRegion,
  readings: Reading[],
  gap: number,
  side: ReturnType<typeof besideColumn>,
  headroom = 0,
) {
  const [first, last] = readings;
  let cut = splitRow(first, last, frame.height - headroom, gap);
  // Leave half a face at the crown and a quarter face near the divide.
  if (!cut) return;
  cut += headroom + Math.round(headroom / 2);
  if (side) {
    // Keep the main speaker's line breaks and the visual hierarchy.
    cut =
      side.small === last
        ? Math.max(cut, Math.round(frame.height * 0.45))
        : Math.min(cut, Math.round(frame.height * 0.55));
  }
  if (neckAtRow(frame, cut)) return;
  const regions = [
    rowBand(frame, headroom, cut - Math.ceil(gap / 2), side?.field),
    rowBand(frame, cut + Math.floor(gap / 2), frame.height, side?.field),
  ];
  if (
    side &&
    !regions.every(
      (r, i) =>
        r &&
        r.area >= readings[i].area * (readings[i] === side.small ? 1.25 : 0.6),
    )
  )
    return;
  return regions;
}

function selectRowPair(
  page: MangaPage,
  blocks: TranslationBlock[],
  claims: Claims,
  patches: Patches,
) {
  const shared = claims.get(blocks[0])?.[0];
  if (!shared?.ownershipPartition?.gapPx) return;
  const { gapPx: gap, ownerCount } = shared.ownershipPartition;
  const owners = readOwners(page, blocks, claims, patches);
  if (!owners) return;
  if (ownerCount >= 4) return joinedPair(page, owners, shared, patches, gap);
  const side = besideColumn(
    page,
    owners,
    claims,
    patches,
    shared.bubbleBox,
    gap,
  );
  const readings = side?.pair ?? owners;
  const [first, last] = readings.sort(
    (a, b) => centre(a.source).y - centre(b.source).y,
  );
  if (
    !side &&
    (owners.length !== 2 || !sharesTallFrame(first, last, shared.bubbleBox))
  )
    return;
  return { shared, side, readings, gap, headroom: 0 };
}

/** Both new cells come from a single measured contour. A narrow neck,
 * distinct lobes, or a disconnected reading keeps the original ownership. */
export function fitSharedDialogueRows(
  options: Options,
  blocks: TranslationBlock[],
  claims: Claims,
  patches: Patches,
) {
  const pair = selectRowPair(options.page, blocks, claims, patches);
  if (!pair) return;
  const { shared, side, readings, gap } = pair;
  const frame = sharedFrame(
    options,
    side ? { ...shared, bubbleBox: side.box } : shared,
    readings,
  );
  if (!frame) return;
  const regions = splitBands(frame, readings, gap, side, pair.headroom);
  if (!regions) return;
  return layoutRows(options, patches, readings, gap, regions);
}
