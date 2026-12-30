import { touchingDialoguePaper } from "./touchingDialoguePaper";
import { measureBalloonEdgeReading } from "./qwenBalloonEdgeReading";
import {
  measureCrossingDialogue,
  sharedPrintMargin,
  splitDialogueFringe,
} from "./crossingDialogueInk";
import {
  clippedDialogueColumn,
  verifiedColumnPaper,
} from "./framedDialoguePaper";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { normalizeBboxTo1000 } from "../../shared/geometry";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BubbleLayoutBlockPatch } from "./bubbleLayoutRunnerPatches";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { bboxToPixelRect, expandRect, type PixelRect } from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import { measureQwenPaperGradient } from "./qwenPaperGradient";
import { unionWindowMasks } from "./koharuTypographyMask";
import { screenedCaptionCorner } from "./screenedCaptionCorner";

/** Extend only a fresh automatic owner, before it becomes the compositor's
 * hard boundary. A detected lobe can cut through the last kana or furigana.
 * The original paper and disconnected ink must independently identify it. */
export function completePaperOwners(
  page: MangaPage,
  patches: BubbleLayoutBlockPatch[],
  bitmap: Buffer,
  signal: AbortSignal,
  targets?: readonly string[],
  segmentation?: KoharuTypographySegmentation,
) {
  const words = page.blocks.map((block) => ({
    block,
    rect: bboxToPixelRect(
      normalizeBboxTo1000(block.bbox, page, block.bboxSpace),
      page,
    ),
  }));
  return patches.map((patch) => {
    signal.throwIfAborted();
    const word = words.find((w) => w.block.id === patch.blockId);
    const original = patch.sourceEraseConstraint;
    if (!original || !word || !isSelectedAutomatic(patch, word.block, targets))
      return patch;
    const peers = words.filter((w) => w !== word).map((w) => w.rect);
    const input = {
      bitmap,
      page,
      word: word.rect,
      owner: original,
      reading: word.block.sourceText,
      peers,
    };
    const shared =
      patch.sharedInpaintGroupIds?.length && !word.block.inpaintExcluded
        ? segmentation
        : undefined;
    const edge =
      measureBalloonEdgeReading(input) ??
      (shared && measureCrossingDialogue(input, shared));
    if (edge)
      return registerEdge(patch, input, shared, edge, () =>
        sharedPeers(words, patch, patches, targets),
      );
    const bounds = expandRect(word.rect, page.width, page.height, 14);
    const measured = measureQwenPaperGradient(
      bitmap,
      page.width,
      bounds,
      word.rect,
    );
    if (!measured)
      return completeClippedColumn(
        patch,
        input,
        word.block,
        shared,
        segmentation,
      );
    const fringe = measuredFringe(measured, original, word.rect, peers);
    return fringe
      ? { ...patch, sourceEraseConstraint: unionWindowMasks(original, fringe) }
      : patch;
  });
}

function freshPrint(page: MangaPage, block: MangaPage["blocks"][number]) {
  return (
    !block.inpaintExcluded &&
    !block.imageGenerationBlocked &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !page.erasedWorkflowRegions?.[block.id]
  );
}

function sharedPeers(
  words: { block: MangaPage["blocks"][number]; rect: PixelRect }[],
  patch: BubbleLayoutBlockPatch,
  patches: BubbleLayoutBlockPatch[],
  targets?: readonly string[],
) {
  const result = new Map<PixelRect, InpaintingWindowMask>();
  for (const { block, rect } of words) {
    if (block.id === patch.blockId || block.inpaintExcluded) continue;
    const peer = patches.find((p) => p.blockId === block.id);
    if (
      !peer?.sourceEraseConstraint ||
      !isSelectedAutomatic(peer, block, targets)
    )
      continue;
    if (
      peer.sharedInpaintGroupIds?.some((id) =>
        patch.sharedInpaintGroupIds?.includes(id),
      )
    )
      result.set(rect, peer.sourceEraseConstraint);
  }
  return result;
}

function registerEdge(
  patch: BubbleLayoutBlockPatch,
  input: Parameters<typeof screenedCaptionCorner>[0] & { page: MangaPage },
  shared: KoharuTypographySegmentation | undefined,
  edge: InpaintingWindowMask,
  peers: () => ReturnType<typeof sharedPeers>,
) {
  const { page, owner } = input;
  const paper =
    shared &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance
      ? screenedCaptionCorner(input, shared, edge, () =>
          sharedPrintMargin(shared, input, peers()),
        )
      : undefined;
  return {
    ...patch,
    sourceEraseConstraint: {
      ...unionWindowMasks(owner, paper ?? edge),
      ...(paper ? { captionPaper: paper } : { outlinedReading: edge }),
    },
  };
}

function completeClippedColumn(
  patch: BubbleLayoutBlockPatch,
  input: Parameters<typeof clippedDialogueColumn>[0] & { page: MangaPage },
  block: MangaPage["blocks"][number],
  shared?: KoharuTypographySegmentation,
  segmentation?: KoharuTypographySegmentation,
) {
  const column = clippedDialogueColumn(input, block, shared);
  if (!column) {
    if (!segmentation || !freshPrint(input.page, block)) return patch;
    const split = splitDialogueFringe(input, segmentation);
    if (!split && !patch.sharedInpaintGroupIds?.length) {
      const paper = touchingDialoguePaper(input, segmentation);
      if (paper)
        return {
          ...patch,
          sourceEraseConstraint: {
            ...unionWindowMasks(input.owner, paper),
            captionPaper: paper,
          },
        };
    }
    return split
      ? {
          ...patch,
          sourceEraseConstraint: {
            ...unionWindowMasks(input.owner, split),
            splitReading: split.bounds,
          },
        }
      : patch;
  }
  const {
    bitmap,
    page: { width, height },
    owner,
    word,
    peers,
  } = input;
  const frame = expandRect(column, width, height, 8);
  const letters = measureQwenPaperGradient(bitmap, width, frame, column, true);
  if (!letters || !verifiedColumnPaper({ bitmap, width }, column, letters))
    return patch;
  const margin = measuredFringe(letters, owner, word, peers);
  return {
    ...patch,
    sourceEraseConstraint: {
      ...(margin ? unionWindowMasks(owner, margin) : owner),
      clippedReading: column,
    },
  };
}

function isSelectedAutomatic(
  patch: BubbleLayoutBlockPatch,
  block: MangaPage["blocks"][number],
  targets?: readonly string[],
) {
  return (
    block.textRole === "ordinary" &&
    !!block.sourceText.trim() &&
    patch.bubbleLayout?.origin === "detected" &&
    block.bubbleLayout?.origin !== "manual" &&
    (!targets || targets.includes(block.id))
  );
}

export function measuredFringe(
  letters: InpaintingWindowMask,
  original: InpaintingWindowMask,
  word: PixelRect,
  peers: readonly PixelRect[],
) {
  const { bounds, data } = letters;
  const owned = projectWindowMask(original, bounds),
    fringe = new Uint8Array(data.length);
  const distances = distanceToMask(owned, bounds.w, bounds.h);
  const reach = Math.min(48, Math.max(10, Math.min(word.w, word.h) * 1.1));
  let total = 0,
    extra = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    total++;
    if (owned[i]) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (distances[i] > reach) return;
    if (peers.some((r) => inRect(x, y, r))) continue;
    fringe[i] = 1;
    extra++;
  }
  if (extra > 0 && extra <= 0.32 * total) return { bounds, data: fringe };
}

function inRect(x: number, y: number, r: PixelRect) {
  return x >= r.x - 1 && y >= r.y - 1 && x < r.x + r.w + 1 && y < r.y + r.h + 1;
}
