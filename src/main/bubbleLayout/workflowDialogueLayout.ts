import type { BlockBubbleCandidate } from "./bubbleMaskTypes";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../../shared/blockFormat";
import { findExteriorNotes, measureExteriorNote } from "./workflowExteriorNote";
import { logWarn } from "../logger";
import {
  bboxOverlapRatio,
  bboxToPixels,
  normalizeBboxTo1000,
} from "../../shared/geometry";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../../shared/pageWorkflowPolicy";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";

import type { ComicPageDetection } from "./contracts";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import { fitSharedDialogueRows } from "./workflowDialogueRows";
import { completeOwners, joinedDialogueGroups } from "./workflowJoinedDialogue";
import { fitWorkflowCaptionRows } from "./workflowCaptionRows";
import {
  automaticCaption,
  printedColumn,
  adjacentColumns,
  markedMargin,
  marginColumn,
} from "./workflowCaptionGeometry";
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

function freshDetection(
  page: MangaPage,
  steps: NonNullable<ReturnType<typeof readyRun>>,
  redetected = false,
) {
  const { detect, ocr } = steps;
  return (
    detect?.status === "completed" &&
    ocr?.status === "completed" &&
    (redetected
      ? detect.inputKey !== detect.outputKey
      : detect.inputKey ===
        workflowStageKey({ ...page, blocks: [] }, "detect")) &&
    (detect.resumeKey ?? detect.outputKey) === workflowStageKey(page, "detect")
  );
}

// A re-detection can have a previous set of blocks. Restrict this
// exception to the margins just measured on the new reading.
function verifiedCaptionRows(
  page: MangaPage,
  steps: NonNullable<ReturnType<typeof readyRun>>,
  rows: Map<TranslationBlock, TranslationBlock>,
  selected: Set<TranslationBlock>,
) {
  if (!rows.size || !sameRun(page, steps)) return false;
  if (freshDetection(page, steps)) return true;
  if (!freshDetection(page, steps, true)) return false;
  for (const b of rows.keys())
    if (b.workflowOrigin?.printEvidence !== "margin" || !selected.has(b))
      rows.delete(b);
  return rows.size > 0;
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
    targets.has(b.id) &&
    automaticCaption(b, marked || markedMargin(b)) &&
    unchanged(output, b);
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
  if (!verifiedCaptionRows(page, steps, rows, selected)) return output;
  return {
    ...output,
    blocks: output.blocks.map((block) => rows.get(block) ?? block),
  };
}
