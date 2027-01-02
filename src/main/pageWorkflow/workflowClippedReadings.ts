import { bboxOverlapRatio, bboxToPixels } from "../../shared/geometry";
import type { MangaPage } from "../../shared/libraryTypes";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import { MAX_BLOCKS_PER_PAGE } from "../../shared/pageLimits";
import type { ClippedReading } from "../bubbleLayout/contracts";
import type { HayaiRegionManifest } from "../textDetection/hayaiRegionManifest";

type Probe = { owner: number; extra: number };
type Hint = { id: number; ocrText: string; recognitionSegments?: unknown[] };
export type ConfirmedClippedReading = {
  blockId: string;
  geometryKey: string;
  sourceText: string;
  outline: ClippedReading["outline"];
};

function rect([x, y, r, b]: ClippedReading["outline"]) {
  return { x, y, w: r - x, h: b - y };
}

function validOutline(
  page: MangaPage,
  { outline: [x, y, r, b] }: ClippedReading,
) {
  return (
    [x, y, r, b].every(Number.isInteger) &&
    x >= 0 &&
    y >= 0 &&
    r <= page.width &&
    b <= page.height &&
    r > x &&
    b > y
  );
}
function singleOwner(
  page: MangaPage,
  manifest: HayaiRegionManifest,
  clip: ClippedReading,
) {
  const box = rect(clip.outline),
    detected = rect(clip.detected);
  if (!validOutline(page, clip)) return;
  const touching = manifest.dialogueRegions.filter(
    (r) => bboxOverlapRatio(box, rect(r.bbox)) > 0,
  );
  if (touching.length !== 1) return;
  const r = touching[0],
    full = rect(r.bbox);
  if (
    r.recognitionBboxes?.length ||
    bboxOverlapRatio(full, detected) < 0.88 ||
    bboxOverlapRatio(full, box) < 0.82
  )
    return;
  if (
    Math.abs(full.h - detected.h) > 0.13 * detected.h ||
    Math.abs(full.w - detected.w) > 0.34 * detected.w ||
    box.y >= full.y
  )
    return;
  if (
    page.soundEffectReview?.regions.some(
      (effect) =>
        bboxOverlapRatio(
          box,
          bboxToPixels(effect.bbox, page.width, page.height),
        ) > 0,
    )
  )
    return;
  return r;
}

// Ask the existing OCR batch for the visible contour as well as the detector
// crop. Keep both answers separate until their shared ending is verified.
export function appendClippedCrops(
  page: MangaPage,
  manifest: HayaiRegionManifest,
  clips: ClippedReading[],
) {
  const regions = manifest.dialogueRegions;
  const probes: Probe[] = [];
  for (const clip of clips) {
    if (regions.length >= MAX_BLOCKS_PER_PAGE || probes.length >= 2) break;
    const owner = singleOwner(page, manifest, clip);
    if (!owner) continue;
    const id = regions.length + 1;
    regions.push({
      ...owner,
      id,
      regionId: "outlined-" + id,
      bbox: clip.outline,
    });
    probes.push({ owner: owner.id, extra: id });
  }
  return probes;
}

function reading(hint: Hint | undefined) {
  if (!hint || hint.recognitionSegments?.length) return;
  return /^([\p{Script=Hiragana}\p{Script=Katakana}ー]{2,9})(\.{2,6}|[。!?]{1,3})?$/u.exec(
    hint.ocrText.normalize("NFKC"),
  );
}

function confirmsHead(a: Hint, b: Hint) {
  const first = reading(a),
    extended = reading(b);
  if (!first || !extended || first[2] !== extended[2]) return false;
  const tail = first[1].slice(1);
  if (extended[1].length !== first[1].length + 1 || !extended[1].endsWith(tail))
    return false;
  // A one-kana suffix alone is weak evidence. Demand the same pause too.
  if (tail.length < 2 && !first[2]) return false;
  return !/^[ーっッゃゅょャュョぁぃぅぇぉァィゥェォ]/u.test(extended[1]);
}

export function confirmClippedCrops<T extends Hint>(
  hints: T[],
  probes: Probe[],
  confirm?: (owner: number, extra: number, text: string) => void,
) {
  if (!probes.length) return hints;
  const byId = new Map(hints.map((h) => [h.id, h]));
  for (const { owner, extra } of probes) {
    const a = byId.get(owner),
      b = byId.get(extra);
    if (a && b && confirmsHead(a, b)) {
      byId.set(owner, { ...a, ocrText: b.ocrText });
      confirm?.(owner, extra, b.ocrText);
    }
    byId.delete(extra);
  }
  return [...byId.values()];
}

// A detected contour is not a new region. Reuse the accepted reading for
// layout only while this exact source, in the same position, still exists.
export function captureCaptionOutline(
  page: MangaPage,
  targets: MangaPage["blocks"],
  manifest: HayaiRegionManifest,
  accepted?: ConfirmedClippedReading[],
) {
  return (owner: number, extra: number, sourceText: string) => {
    const block = targets[owner - 1];
    accepted?.push({
      blockId: block.id,
      geometryKey: workflowRegionKey(page, block),
      sourceText,
      outline: manifest.dialogueRegions[extra - 1].bbox,
    });
  };
}

export function verifiedCaptionOutlines(
  page: MangaPage,
  accepted?: readonly ConfirmedClippedReading[],
) {
  if (!accepted?.length) return;
  const outlines = new Map<string, ReturnType<typeof rect>>();
  for (const hit of accepted) {
    const block = page.blocks.find((b) => b.id === hit.blockId);
    if (
      block?.sourceText === hit.sourceText &&
      hit.geometryKey === workflowRegionKey(page, block)
    )
      outlines.set(block.id, rect(hit.outline));
  }
  return outlines;
}

// A frame, decoration or punctuation alone must not create a translation
// target. Never discard an existing block, an edit or a manual OCR input.
export function confirmBalloonPrint(
  before: MangaPage,
  page: MangaPage,
  fresh: boolean,
) {
  if (
    !fresh ||
    !before.blocks.some((b) => b.workflowOrigin?.printEvidence === "pending")
  )
    return page;
  const rejected = new Set<string>();
  const original = new Map(before.blocks.map((b) => [b.id, b]));
  const blocks = page.blocks.flatMap((b) => {
    if (b.workflowOrigin?.printEvidence !== "pending") return [b];
    const old = original.get(b.id);
    if (
      !old ||
      old.sourceText ||
      old.translatedText ||
      b.workflowOrigin.geometryKey !== workflowRegionKey(before, b)
    )
      return [b];
    const text = b.sourceText.normalize("NFKC");
    if (
      !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ||
      /[\p{Script=Latin}\p{Script=Hangul}]/u.test(text)
    ) {
      rejected.add(b.id);
      return [];
    }
    const { printEvidence: _pending, ...workflowOrigin } = b.workflowOrigin;
    return [{ ...b, workflowOrigin }];
  });
  return {
    ...page,
    blocks,
    blockOrder: page.blockOrder?.filter((id) => !rejected.has(id)),
  };
}
