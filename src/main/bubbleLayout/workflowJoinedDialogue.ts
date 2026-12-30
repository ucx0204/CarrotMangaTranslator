import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import type { BlockBubbleCandidate } from "./bubbleBlockAssociation";
import type { ComicPageDetection } from "./contracts";
import { captionDisplayArea, captionGeometry } from "./workflowCaptionGeometry";

type Claims = ReadonlyMap<TranslationBlock, readonly BlockBubbleCandidate[]>;
type Patches = ReadonlyMap<string, BubbleLayoutBlockPatch>;
type Owner = {
  block: TranslationBlock;
  source: BBox;
  area: number;
  length: number;
};
type Entry = { block: TranslationBlock; candidate: BlockBubbleCandidate };

export function completeOwners(group: TranslationBlock[], claims: Claims) {
  return group.every(
    (block) =>
      claims.get(block)?.[0].ownershipPartition?.ownerCount === group.length,
  );
}

function joinedOwner(
  b: TranslationBlock,
  candidates: readonly BlockBubbleCandidate[],
) {
  if (candidates.length !== 1 || b.sourceDirection !== "vertical") return;
  const candidate = candidates[0],
    p = candidate.ownershipPartition;
  if (
    !p ||
    p.scope !== "full" ||
    p.maskOwnership ||
    p.ownerCount < 4 ||
    !(p.gapPx > 0) ||
    !candidate.bubbleDetection.mask
  )
    return;
  return p.sharedGroupId;
}

function automaticOwner(page: MangaPage, b: TranslationBlock) {
  return (
    b.workflowOrigin?.fontApplied &&
    b.workflowOrigin.sizeApplied &&
    b.fontSizePx === b.workflowOrigin.initialFontSize &&
    Number(b.sourceFontSizeConfidence) >= 0.65 &&
    captionGeometry(page, b)
  );
}

function splitJoined(
  page: MangaPage,
  entries: Entry[],
  eligible: (b: TranslationBlock) => boolean,
) {
  const byBubble = new Map<ComicPageDetection, TranslationBlock[]>();
  for (const { block, candidate } of entries) {
    if (
      candidate.ownershipPartition?.ownerCount !== entries.length ||
      !eligible(block) ||
      !automaticOwner(page, block)
    )
      return [];
    const key = candidate.bubbleDetection;
    const members = byBubble.get(key) ?? [];
    members.push(block);
    byBubble.set(key, members);
  }
  const groups = [...byBubble.values()];
  if (
    groups.length < 2 ||
    groups.some((group) => group.length < 2 || group.length > 3)
  )
    return [];
  return groups;
}

// A few pixels of contact between different balloons can put all their
// readings in one conflict group. Never treat the combined rectangle as a
// balloon. Keep the exact detector identity and require every owner first.
export function joinedDialogueGroups(
  page: MangaPage,
  claims: Claims,
  eligible: (b: TranslationBlock) => boolean,
  fresh: () => boolean,
) {
  if (!page.inpaintMaskPath || page.maskProvenance !== "actual-mask") return [];
  const groups = new Map<string, Entry[]>();
  for (const [block, all] of claims) {
    const key = joinedOwner(block, all);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push({ block, candidate: all[0] });
    groups.set(key, group);
  }
  if (!groups.size || !fresh()) return [];
  return [...groups.values()].flatMap((group) =>
    splitJoined(page, group, eligible),
  );
}

function besideBody(a: BBox, b: BBox, face: number) {
  const gap = a.x - b.x - b.w;
  return (
    gap >= 0 &&
    gap <= face &&
    a.y < b.y &&
    b.y + b.h / 2 - a.y - a.h / 2 >= 0.15 * b.h &&
    a.h >= 2 * a.w &&
    a.w <= 2.1 * face &&
    a.h <= b.h
  );
}

function squeezed(
  aside: Owner,
  body: Owner,
  patches: Patches,
  page: MangaPage,
) {
  const a = aside.source,
    b = body.source,
    face = Number(aside.block.sourceFontFacePx);
  if (!besideBody(a, b, face) || aside.area > 0.55 * body.area) return false;
  const words = /^([가-힣]{2,4})[,!?]? ([가-힣]{2,5})[.!?]?$/u.exec(
    aside.block.translatedText,
  );
  const frame = patches.get(aside.block.id)?.renderBbox;
  if (!frame || !words || aside.length < 5 || body.length < 1.4 * aside.length)
    return false;
  const averageWidth = aside.area / ((frame.h * page.height) / 1000);
  return averageWidth < Math.max(words[1].length, words[2].length) * face;
}

// If the left voice already has its own lobe, reserve its full displayed
// rectangle as well as its original print. Only the right pair may move.
function freeFrame(
  page: MangaPage,
  full: BBox,
  body: Owner,
  other: Owner | undefined,
  patches: Patches,
  gap: number,
) {
  if (!other) return full;
  const kept = patches.get(other.block.id)?.renderBbox;
  if (!kept || other.source.y <= body.source.y) return;
  const x =
    Math.ceil(
      Math.max(
        other.source.x + other.source.w,
        ((kept.x + kept.w) * page.width) / 1000,
      ),
    ) + gap;
  if (x > body.source.x) return;
  const end = Math.ceil(
    body.source.y + body.source.h + Number(body.block.sourceFontFacePx) * 1.75,
  );
  return {
    x,
    y: full.y,
    w: full.x + full.w - x,
    h: Math.min(full.y + full.h, end) - full.y,
  };
}

export function joinedPair<T extends Owner>(
  page: MangaPage,
  owners: T[],
  shared: BlockBubbleCandidate,
  patches: Patches,
  gap: number,
) {
  if (owners.length < 2 || owners.length > 3) return;
  const [aside, body, other] = owners
    .slice()
    .sort((a, b) => b.source.x - a.source.x);
  if (!squeezed(aside, body, patches, page)) return;
  const field = freeFrame(page, shared.bubbleBox, body, other, patches, gap);
  if (
    !field ||
    field.h < field.w * 1.1 ||
    field.w < aside.source.w + body.source.w ||
    !captionDisplayArea(
      page,
      aside.block,
      field,
      new Set([aside.block, body.block]),
    )
  )
    return;
  const headroom = Math.round(Number(aside.block.sourceFontFacePx) * 0.5);
  return {
    shared: { ...shared, bubbleBox: field },
    readings: [aside, body],
    headroom,
    side: undefined,
    gap,
  };
}
