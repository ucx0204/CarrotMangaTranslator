import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../shared/blockFormat";
import { findExteriorNotes, measureExteriorNote } from "./workflowExteriorNote";
import { logWarn } from "../logger";
import {
  bboxOverlapRatio,
  bboxToPixels,
  normalizeBboxTo1000,
  resolveEffectiveRenderBbox,
} from "../../shared/geometry";
import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import type { BlockBubbleCandidate } from "./bubbleBlockAssociation";
import type { ComicPageDetection } from "./contracts";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import { fitSharedDialogueRows } from "./workflowDialogueRows";
import { completeOwners, joinedDialogueGroups } from "./workflowJoinedDialogue";
import { fitWorkflowCaptionRows } from "./workflowCaptionRows";
import { panelColumns } from "./workflowPanelColumns";
import { measureCaptionPlate, plateTextMask } from "./measuredCaptionPlate";
import { buildBubbleShapeProfile } from "./bubbleShapeProfileBuilder";

type DetectionInput = {
  page: MangaPage;
  imageWidth: number;
  imageHeight: number;
  detections: ComicPageDetection[];
  policy: BubbleLayoutPolicy;
  paddingRatio?: number;
};
type Claims = ReadonlyMap<TranslationBlock, readonly BlockBubbleCandidate[]>;

function untouchedGeometry(b: TranslationBlock) {
  return (
    !b.renderBbox &&
    !b.bubbleLayout &&
    !b.rotationDeg &&
    !b.curveLayout &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.generatedLettering &&
    !b.inpaintExcluded &&
    b.bboxSpace !== "pixels" &&
    b.fontSizeIntent !== "manual"
  );
}

function unchanged(page: MangaPage, b: TranslationBlock) {
  const receipt = page.erasedWorkflowRegions?.[b.id];
  return (
    receipt &&
    receipt === b.workflowOrigin?.geometryKey &&
    receipt === workflowRegionKey(page, b) &&
    untouchedGeometry(b) &&
    b.textRole === "ordinary" &&
    b.renderDirection === "horizontal" &&
    b.textAlign === "center" &&
    /[가-힣]/u.test(b.translatedText) &&
    !/[\r\n<>]/u.test(b.translatedText)
  );
}

function isolated(
  page: MangaPage,
  owners: TranslationBlock[],
  others: ReadonlyMap<string, BubbleLayoutBlockPatch>,
  patch: Pick<BubbleLayoutBlockPatch, "renderBbox">,
) {
  const rect = patch.renderBbox;
  return (
    !!rect &&
    !page.blocks.some((other) => {
      if (owners.includes(other)) return false;
      const adjusted = others.get(other.id)?.renderBbox;
      if (adjusted && bboxOverlapRatio(adjusted, rect) > 0) return true;
      const bounds = normalizeBboxTo1000(
        other.renderBbox ?? other.bbox,
        page,
        other.renderBbox ? other.renderBboxSpace : other.bboxSpace,
      );
      return bboxOverlapRatio(bounds, rect) > 0;
    })
  );
}

function sharedDetection(
  block: TranslationBlock,
  candidates: readonly BlockBubbleCandidate[],
) {
  if (candidates.length !== 1 || block.sourceDirection !== "vertical") return;
  const { ownershipPartition: partition, bubbleDetection } = candidates[0];
  if (
    partition?.scope === "full" &&
    (partition.ownerCount === 2 || partition.ownerCount === 3) &&
    partition.maskOwnership
  )
    return bubbleDetection;
}

function candidatesForPage(
  options: DetectionInput,
  claims: Claims,
  targets?: readonly string[],
) {
  const groups = new Map<ComicPageDetection, TranslationBlock[]>(),
    plates: TranslationBlock[] = [];
  for (const [block, candidates] of claims) {
    if (targets && !targets.includes(block.id)) continue;
    const detection = sharedDetection(block, candidates);
    if (!detection && (candidates.length || !plateTextMask(options, block)))
      continue;
    if (!unchanged(options.page, block)) continue;
    if (!detection) {
      plates.push(block);
      continue;
    }
    const group = groups.get(detection) ?? [];
    group.push(block);
    groups.set(detection, group);
  }
  return {
    plates,
    groups: [...groups.values()].filter((group) =>
      completeOwners(group, claims),
    ),
  };
}

function placeCaptions(
  source: Electron.NativeImage,
  options: DetectionInput,
  plates: TranslationBlock[],
  replacements: Map<string, BubbleLayoutBlockPatch>,
  revision: (block: TranslationBlock) => string,
) {
  const { page } = options;
  const { width, height } = source.getSize();
  if (width !== page.width || height !== page.height) return;
  for (const block of plates) {
    const region = measureCaptionPlate(source, page, block);
    if (!region) continue;
    const profile = buildBubbleShapeProfile({
      regions: [region],
      pageWidth: width,
      pageHeight: height,
      textBounds: bboxToPixels(block.bbox, width, height),
      renderDirection: "horizontal",
      sourceDirection: block.sourceDirection,
      confidence: region.confidence,
      modelId: "koharu-text+printed-plate-v1",
      sourceImageRevision: revision(block),
      insetPx: 0,
      regionGapPx: 0,
      paddingRatio: block.bubbleLayoutPaddingRatio ?? options.paddingRatio,
    });
    if (profile && isolated(page, [block], replacements, profile))
      replacements.set(block.id, { blockId: block.id, ...profile });
  }
}

const requiredStages = ["erase", "typography", "translate"] as const;
function readyRun(
  options: Pick<DetectionInput, "page" | "imageWidth" | "imageHeight">,
) {
  const { page } = options,
    steps = page.pageWorkflow?.steps;
  if (
    !page.inpaintedImagePath ||
    page.width !== options.imageWidth ||
    page.height !== options.imageHeight ||
    !steps ||
    steps.layout ||
    !requiredStages.every((id) => steps[id]?.status === "completed")
  )
    return;
  return steps;
}

function sameRun(
  page: MangaPage,
  steps: NonNullable<ReturnType<typeof readyRun>>,
) {
  return requiredStages.every(
    (id) => steps[id]?.outputKey === workflowStageKey(page, id),
  );
}

// A failed optional sample cannot invalidate a completed erasure. Cancellation
// still propagates even when the decoder rejects at the same instant.
export async function readCaptionImage(
  load: () => Promise<Electron.NativeImage>,
  signal: AbortSignal,
  stage: "original" | "background",
) {
  signal.throwIfAborted();
  const image = await load().catch((error: unknown) => {
    signal.throwIfAborted();
    logWarn("Could not sample the caption image during layout", {
      stage,
      error,
    });
    return undefined;
  });
  signal.throwIfAborted();
  return image;
}

/** Only a fresh automatic run may change the division between two speakers.
 * Each original region must be erased, selected, and still have the exact
 * typography and translation which were approved for this page. */
export async function fitWorkflowDialogue(
  options: DetectionInput,
  patches: BubbleLayoutBlockPatch[],
  claims: Claims,
  targets: readonly string[] | undefined,
  signal: AbortSignal,
  loadSource: () => Promise<Electron.NativeImage>,
  revision: (block: TranslationBlock) => string,
  loadBackground?: () => Promise<Electron.NativeImage>,
) {
  const steps = readyRun(options);
  if (!steps) return patches;
  const { groups, plates } = candidatesForPage(options, claims, targets);
  const { page } = options;
  const captionEligible = (b: TranslationBlock, band = false) =>
    !!loadBackground &&
    page.inpaintedImagePath !== page.imagePath &&
    (!targets || targets.includes(b.id)) &&
    !!unchanged(page, b) &&
    (band || b.sourceDirection === "vertical") &&
    !!automaticCaption(b, band) &&
    b.lineHeight === DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
  const notes = findExteriorNotes(page, claims, patches, captionEligible, {
    detections: options.detections,
    revision,
  });
  const fresh = () => freshDetection(page, steps);
  groups.push(...joinedDialogueGroups(page, claims, captionEligible, fresh));
  if (!(groups.length + plates.length + notes.length) || !sameRun(page, steps))
    return patches;
  const replacements = new Map(patches.map((patch) => [patch.blockId, patch]));
  const eligible = groups.filter((group) => group.length === 2 || fresh());
  for (const group of eligible) {
    const values = fitSharedDialogueRows(options, group, claims, replacements);
    if (!values) continue;
    // An unchanged neighbour in the same balloon remains a hard exclusion.
    const pair = group.filter((b) => values.some((p) => p.blockId === b.id));
    if (!values.every((v) => isolated(options.page, pair, replacements, v)))
      continue;
    for (const patch of values) replacements.set(patch.blockId, patch);
  }
  if (plates.length) {
    const source = await readCaptionImage(loadSource, signal, "original");
    if (source) placeCaptions(source, options, plates, replacements, revision);
  }
  if (loadBackground && notes.length)
    await placeNotes(
      options,
      steps,
      notes,
      replacements,
      signal,
      loadBackground,
    );
  return [...replacements.values()];
}

async function placeNotes(
  options: DetectionInput,
  steps: NonNullable<ReturnType<typeof readyRun>>,
  notes: ReturnType<typeof findExteriorNotes>,
  replacements: Map<string, BubbleLayoutBlockPatch>,
  signal: AbortSignal,
  load: () => Promise<Electron.NativeImage>,
) {
  const { page } = options;
  if (!freshDetection(page, steps)) return;
  const background = await readCaptionImage(load, signal, "background");
  if (
    !background ||
    readyRun(options) !== steps ||
    !sameRun(page, steps) ||
    !freshDetection(page, steps)
  )
    return;
  for (const note of notes) {
    const result = measureExteriorNote(
      page,
      note,
      background,
      options.paddingRatio,
    );
    if (result && isolated(page, [note.block], replacements, result))
      replacements.set(note.block.id, { ...note.previous, ...result });
  }
}

function automaticCaption(b: TranslationBlock, band = false) {
  return (
    b.fontSizeIntent === "source-match" &&
    b.workflowOrigin?.sizeApplied &&
    !b.layoutIntentSuppressed &&
    (!b.layoutIntent || b.layoutIntent === "auto") &&
    !b.letterSpacing &&
    (b.fontWidthScale ?? 1) === 1 &&
    (band || /^[가-힣0-9\p{P} ]+$/u.test(b.translatedText))
  );
}

function printedColumn(page: MangaPage, block: TranslationBlock) {
  if (block.sourceDirection !== "vertical") return;
  const box = bboxToPixels(block.bbox, page.width, page.height);
  const size = MIN_READABLE_FONT_SIZE_PX;
  const glyphs = Array.from(block.translatedText).length;
  // Long Korean text must fit a single original column even at minimum size.
  if (
    box.h < 4 * box.w ||
    box.w < 1.5 * size ||
    glyphs < 5 ||
    box.h < glyphs * size * Math.max(1, block.lineHeight)
  )
    return;
  const expanded = resolveEffectiveRenderBbox(
    block,
    page,
    block.translatedText,
  );
  return { block, box, expanded };
}
type Column = NonNullable<ReturnType<typeof printedColumn>>;

function adjacentColumns(first: Column, second: Column) {
  const a = first.box,
    b = second.box;
  const h = Math.max(a.h, b.h),
    w = Math.max(a.w, b.w);
  const gap = Math.max(a.x - b.x - b.w, b.x - a.x - a.w);
  return (
    gap >= 0 &&
    gap <= 1.2 * w &&
    Math.abs(a.y - b.y) < 0.12 * h &&
    Math.min(a.h, b.h) >= 0.7 * h &&
    Math.min(a.w, b.w) >= 0.6 * w &&
    bboxOverlapRatio(first.expanded, second.expanded) >= 0.2
  );
}

function freshDetection(
  page: MangaPage,
  steps: NonNullable<ReturnType<typeof readyRun>>,
) {
  const { detect, ocr } = steps;
  return (
    detect?.status === "completed" &&
    ocr?.status === "completed" &&
    detect.inputKey === workflowStageKey({ ...page, blocks: [] }, "detect") &&
    (detect.resumeKey ?? detect.outputKey) === workflowStageKey(page, "detect")
  );
}

// A tall marginal caption that is only one or two source glyphs wide has
// no room for horizontal words. Require a measured face and space for a
// single vertical reading; a long thin sound effect alone is not evidence.
function marginColumn({ block, box }: Column, page: MangaPage) {
  const center = (box.x + box.w / 2) / page.width;
  return (
    Math.min(center, 1 - center) <= 0.16 &&
    box.h >= 0.2 * page.height &&
    box.h >= 5 * box.w &&
    Number(block.sourceFontSizeConfidence) >= 0.5 &&
    box.w <= 2 * Number(block.sourceFontFacePx) &&
    block.translatedText.replace(/[^가-힣0-9]/gu, "").length >= 8
  );
}

/** Keep disjoint vertical captions in their own columns and stack the halves
 * of a continuous caption when independent horizontal fits would collide. */
export function fitWorkflowCaptionColumns(
  page: MangaPage,
  output: MangaPage,
  targetIds: readonly string[],
  runId: string,
  outlines?: ReadonlyMap<string, BBox>,
  marks?: ReadonlyMap<TranslationBlock, TranslationBlock>,
) {
  if (page.pageWorkflow?.runId !== runId || !targetIds.length) return output;
  const steps = readyRun({
    page,
    imageWidth: output.width,
    imageHeight: output.height,
  });
  if (!steps) return output;
  const targets = new Set(targetIds);
  const eligible = (b: TranslationBlock, marked = false) =>
    targets.has(b.id) && automaticCaption(b, marked) && unchanged(output, b);
  const captions = output.blocks.filter((b) => eligible(b));
  const columns = captions.flatMap((b) => printedColumn(output, b) ?? []);
  const selected = new Set(
    columns
      .filter(
        (a) =>
          marginColumn(a, page) ||
          columns.some((b) => a !== b && adjacentColumns(a, b)),
      )
      .map((c) => c.block),
  );
  panelColumns(page, output, columns, selected).forEach((b) => {
    if (targets.has(b.id) && unchanged(output, b)) selected.add(b);
  });
  const remaining = captions.filter((b) => !selected.has(b));
  const rows = fitWorkflowCaptionRows(page, output, remaining, outlines);
  for (const b of selected)
    rows.set(b, { ...b, renderDirection: "vertical", autoFitText: true });
  for (const [b, fit] of marks ?? []) if (eligible(b, true)) rows.set(b, fit);
  if (!rows.size || !freshDetection(page, steps) || !sameRun(page, steps))
    return output;
  return {
    ...output,
    blocks: output.blocks.map((block) => rows.get(block) ?? block),
  };
}
