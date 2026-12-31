import type { BlockBubbleCandidate } from "./bubbleMaskTypes";
import { createHash } from "node:crypto";
import { isGeneratedBubbleLayout } from "../../shared/bubbleLayout";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { resolveEffectiveTextOutlineWidthPx } from "../../shared/textOutline";
import { readUnsuppressedTextLayoutIntent } from "../../shared/textLayoutIntent";
import type {
  BBox,
  RenderTextDirection,
  TranslationBlock,
} from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import { associateComicDetections } from "./association";
import { selectBlockBubbleCandidates } from "./bubbleBlockAssociation";
import { partitionSharedBubbleOwnership } from "./bubbleOwnershipPartition";
import { createBubbleClaimResolver } from "./bubbleMaskOwnership";
import type { ComicPageDetection } from "./contracts";
import {
  clipRegionsToOwnershipPartition,
  resolveBubblePartitionGapPx,
} from "./bubbleRegionPartition";
import { buildBubbleShapeProfile } from "./bubbleShapeProfileBuilder";
import { isBubbleLayoutBlockEligible } from "./bubbleLayoutBlockEligibility";
import {
  createSharedBubbleRefiner,
  refineKoharuBubbleMask,
} from "./koharuMaskRefinement";
import { fitWorkflowDialogue } from "./workflowDialogueLayout";

const BUBBLE_LAYOUT_MODEL_ID =
  "koharu-layout-rfdetr-highres-1920+explicit-padding-v2+ownership-partition-v1";

const POLICY_CONFIDENCE_THRESHOLD = {
  safe: 0.72,
  balanced: 0.61,
  maximize: 0.52,
} as const;

type ScoredRegion = {
  region: import("./bubbleMaskTypes").RefinedBubbleRegion;
  confidence: number;
  insetPx: number;
  sharedGroupIds?: string[];
};

type DetectionInput = {
  page: MangaPage;
  /** Retained only for call-site compatibility; Koharu fitting never reads it. */
  bitmap?: Uint8Array;
  imageWidth: number;
  imageHeight: number;
  detections: ComicPageDetection[];
  policy: BubbleLayoutPolicy;
  paddingRatio?: number;
  sharedOwnershipGapPx?: number;
  sourceEraseMask?: boolean;
  pageRevision: string;
  repairOriginalTextInk?: boolean;
};

export function processDetectedBubbleLayouts(options: DetectionInput) {
  return detectLayouts(options).patches;
}

export async function processRenderedBubbleLayouts(
  options: DetectionInput,
  targets: readonly string[] | undefined,
  signal: AbortSignal,
  loadSource: () => Promise<Electron.NativeImage>,
  loadBackground?: () => Promise<Electron.NativeImage>,
) {
  const { patches, candidatesByBlock } = detectLayouts(options);
  if (options.sourceEraseMask || options.sharedOwnershipGapPx === 0)
    return patches;
  return fitWorkflowDialogue(
    options,
    patches,
    candidatesByBlock,
    targets,
    signal,
    loadSource,
    (block) => resolveBubbleLayoutBlockRevision(options.pageRevision, block),
    loadBackground,
  );
}

function detectLayouts(options: DetectionInput) {
  const associations = associateComicDetections(options.detections);
  const eligibleOwnerships = options.page.blocks
    .filter((block) => isBubbleLayoutBlockEligible(block))
    .map((block) => ({
      owner: block,
      candidates: selectBlockBubbleCandidates(
        blockBboxToPixels(block, options),
        associations,
        options,
      ),
    }));
  const ownerships = partitionSharedBubbleOwnership(
    eligibleOwnerships,
    (block) => blockBboxToPixels(block, options),
    options.sharedOwnershipGapPx ??
      resolveBubblePartitionGapPx(options.imageWidth, options.imageHeight),
  );
  const candidatesByBlock = new Map(
    ownerships.map(({ owner, candidates }) => [owner, candidates]),
  );
  const resolveMaskOwnership = createBubbleClaimResolver(
    options.imageWidth,
    options.imageHeight,
  );
  for (const { candidates } of ownerships)
    for (const candidate of candidates) {
      const partition = candidate.ownershipPartition;
      const mask = candidate.bubbleDetection.mask;
      if (mask && partition?.scope === "full" && partition.gapPx > 0) {
        partition.maskOwnership = resolveMaskOwnership(
          mask,
          partition.ownerBox,
          partition.competingOwnerBoxes,
          partition.gapPx,
        );
      }
    }
  const pageOptions = {
    ...options,
    shared: createSharedBubbleRefiner(ownerships, options),
  };
  const patches: BubbleLayoutBlockPatch[] = [];
  for (const block of options.page.blocks) {
    const patch = processBlock(
      block,
      candidatesByBlock.get(block) ?? [],
      pageOptions,
    );
    if (patch) patches.push(patch);
  }
  return { patches, candidatesByBlock };
}

type PageOptions = DetectionInput & {
  shared: ReturnType<typeof createSharedBubbleRefiner>;
};

function processBlock(
  block: TranslationBlock,
  candidates: readonly BlockBubbleCandidate[],
  options: PageOptions,
): BubbleLayoutBlockPatch | null {
  if (!isBubbleLayoutBlockEligible(block)) return null;
  const scoredRegions = candidates.flatMap((candidate) =>
    refineCandidateRegions(block, candidate, options),
  );
  const initialRegions = deduplicateRegions(scoredRegions).slice(0, 4);
  const blockBounds = blockBboxToPixels(block, options);
  const regions = initialRegions;
  const confidence = resolveCombinedConfidence(regions);
  const hasSharedOwnership = candidates.some(
    (candidate) => candidate.ownershipPartition !== undefined,
  );
  if (
    regions.length === 0 ||
    !isUsableAutomaticBubbleRegionSet(
      regions.map((item) => item.region),
      blockBounds,
    ) ||
    (!hasSharedOwnership &&
      confidence < POLICY_CONFIDENCE_THRESHOLD[options.policy])
  ) {
    return clearGeneratedLayoutPatch(block);
  }
  const insetPx = Math.max(...regions.map((item) => item.insetPx));
  const profile = buildBubbleShapeProfile({
    regions: regions.map((item) => item.region),
    pageWidth: options.imageWidth,
    pageHeight: options.imageHeight,
    textBounds: blockBounds,
    renderDirection: resolveAutomaticBubbleRenderDirection(block),
    sourceDirection: block.sourceDirection,
    confidence,
    modelId: BUBBLE_LAYOUT_MODEL_ID,
    sourceImageRevision: resolveBubbleLayoutBlockRevision(
      options.pageRevision,
      block,
    ),
    insetPx,
    sourceEraseMask: options.sourceEraseMask,
    regionGapPx: resolveBubblePartitionGapPx(
      options.imageWidth,
      options.imageHeight,
    ),
    paddingRatio: options.sourceEraseMask
      ? 0
      : (block.bubbleLayoutPaddingRatio ?? options.paddingRatio),
  });
  if (!profile) return clearGeneratedLayoutPatch(block);
  const sharedInpaintGroupIds = resolveSharedInpaintGroupIds(
    regions,
    options.sharedOwnershipGapPx,
  );
  return {
    blockId: block.id,
    ...profile,
    ...(!options.sourceEraseMask && block.bubbleLayoutPaddingRatio !== undefined
      ? {
          bubbleLayoutPaddingRatio: block.bubbleLayoutPaddingRatio,
        }
      : {}),
    ...(sharedInpaintGroupIds.length ? { sharedInpaintGroupIds } : {}),
  };
}

function resolveSharedInpaintGroupIds(
  regions: readonly ScoredRegion[],
  sharedOwnershipGapPx: number | undefined,
): string[] {
  if (sharedOwnershipGapPx !== 0) return [];
  return [...new Set(regions.flatMap((region) => region.sharedGroupIds ?? []))];
}

function refineCandidateRegions(
  block: TranslationBlock,
  candidate: BlockBubbleCandidate,
  options: PageOptions,
): ScoredRegion[] {
  const outlineWidthPx = resolveBubbleLayoutOutlineWidthPx(block);
  if (isImplausiblyPageWideBubble(candidate, options)) return [];
  if (!candidate.bubbleDetection.mask) return [];
  const shared = options.shared(candidate);
  const refined =
    shared === undefined
      ? refineKoharuBubbleMask({
          mask: candidate.bubbleDetection.mask,
          imageWidth: options.imageWidth,
          imageHeight: options.imageHeight,
          bubbleBox: candidate.bubbleBox,
          promptBoxes: candidate.promptBoxes,
          fontSizePx: block.fontSizePx,
          outlineWidthPx,
          policy: options.policy,
          sourceEraseMask: options.sourceEraseMask,
        })
      : shared;
  if (refined) {
    const regions =
      shared === undefined
        ? clipRegionsToOwnershipPartition(
            refined.regions,
            candidate.ownershipPartition,
          )
        : refined.regions;
    if (regions.length > 0) {
      const confidence = candidate.score * 0.72 + refined.confidence * 0.28;
      return regions.map((region) => ({
        region,
        confidence,
        insetPx: refined.insetPx,
        ...(candidate.ownershipPartition?.sharedGroupId
          ? {
              sharedGroupIds: [candidate.ownershipPartition.sharedGroupId],
            }
          : {}),
      }));
    }
  }
  return [];
}

function isImplausiblyPageWideBubble(
  candidate: BlockBubbleCandidate,
  options: Pick<DetectionInput, "imageWidth" | "imageHeight">,
): boolean {
  const imageArea = options.imageWidth * options.imageHeight;
  const bubbleArea = candidate.bubbleBox.w * candidate.bubbleBox.h;
  const promptArea = candidate.promptBoxes.reduce(
    (sum, prompt) => sum + prompt.w * prompt.h,
    0,
  );
  return (
    bubbleArea / Math.max(1, imageArea) >= 0.8 &&
    promptArea / Math.max(1, bubbleArea) < 0.25
  );
}

function blockBboxToPixels(
  block: TranslationBlock,
  options: DetectionInput,
): BBox {
  if (block.bboxSpace === "pixels") {
    return {
      x: (block.bbox.x / Math.max(1, options.page.width)) * options.imageWidth,
      y:
        (block.bbox.y / Math.max(1, options.page.height)) * options.imageHeight,
      w: (block.bbox.w / Math.max(1, options.page.width)) * options.imageWidth,
      h:
        (block.bbox.h / Math.max(1, options.page.height)) * options.imageHeight,
    };
  }
  return {
    x: (block.bbox.x / 1000) * options.imageWidth,
    y: (block.bbox.y / 1000) * options.imageHeight,
    w: (block.bbox.w / 1000) * options.imageWidth,
    h: (block.bbox.h / 1000) * options.imageHeight,
  };
}

export function resolveBubbleLayoutOutlineWidthPx(
  block: TranslationBlock,
): number {
  return resolveEffectiveTextOutlineWidthPx(block, block.fontSizePx);
}

function deduplicateRegions(regions: ScoredRegion[]): ScoredRegion[] {
  const ordered = [...regions].sort(
    (left, right) => right.confidence - left.confidence,
  );
  const kept: ScoredRegion[] = [];
  for (const candidate of ordered) {
    if (
      !kept.some(
        (existing) =>
          intersectionOverUnion(
            existing.region.bounds,
            candidate.region.bounds,
          ) > 0.68,
      )
    ) {
      kept.push(candidate);
    }
  }
  return kept;
}

function resolveCombinedConfidence(regions: ScoredRegion[]): number {
  if (regions.length === 0) return 0;
  return (
    regions.reduce((total, item) => total + item.confidence, 0) / regions.length
  );
}

function clearGeneratedLayoutPatch(
  block: TranslationBlock,
): BubbleLayoutBlockPatch | null {
  if (!isGeneratedBubbleLayout(block.bubbleLayout)) return null;
  return {
    blockId: block.id,
    renderBbox: null,
    renderBboxSpace: null,
    bubbleLayout: null,
  };
}

export function resolveBubbleLayoutBlockRevision(
  pageRevision: string,
  block: TranslationBlock,
): string {
  return createHash("sha256")
    .update(
      `${pageRevision}:${block.bboxSpace ?? "normalized_1000"}:${block.bbox.x}:${block.bbox.y}:${block.bbox.w}:${block.bbox.h}:${resolveAutomaticBubbleRenderDirection(block)}:${BUBBLE_LAYOUT_MODEL_ID}`,
    )
    .digest("hex");
}

function resolveAutomaticBubbleRenderDirection(
  block: TranslationBlock,
): RenderTextDirection {
  // A vertical Gemma advisory is unresolved until this detector proves the
  // block is not a balloon. Automatic balloon profiles therefore stay on the
  // ordinary horizontal default and can safely veto the advisory afterward.
  return readUnsuppressedTextLayoutIntent(block) === "vertical"
    ? "horizontal"
    : block.renderDirection;
}

function intersectionOverUnion(left: BBox, right: BBox): number {
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.w, right.x + right.w);
  const y2 = Math.min(left.y + left.h, right.y + right.h);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = left.w * left.h + right.w * right.h - intersection;
  return intersection / Math.max(1, union);
}

function isUsableAutomaticBubbleRegionSet(
  regions: readonly import("./bubbleMaskTypes").RefinedBubbleRegion[],
  blockBounds: BBox,
): boolean {
  if (regions.length === 0 || regions.length > 2) return false;
  if (regions.length === 1) return true;
  const blockArea = blockBounds.w * blockBounds.h;
  if (blockArea <= 0) return false;
  return regions.every(
    (region) =>
      countRegionPixelsInsideBox(region, blockBounds) / blockArea >= 0.17,
  );
}

function countRegionPixelsInsideBox(
  region: import("./bubbleMaskTypes").RefinedBubbleRegion,
  box: BBox,
): number {
  const originX = Math.round(region.bounds.x);
  const originY = Math.round(region.bounds.y);
  const startX = Math.max(0, Math.floor(box.x - originX));
  const startY = Math.max(0, Math.floor(box.y - originY));
  const endX = Math.min(region.width, Math.ceil(box.x + box.w - originX));
  const endY = Math.min(region.height, Math.ceil(box.y + box.h - originY));
  let pixels = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      pixels += region.mask[y * region.width + x] ?? 0;
    }
  }
  return pixels;
}
