import type { ClippedReading } from "../bubbleLayout/contracts";
import {
  appendClippedCrops,
  captureCaptionOutline,
  confirmClippedCrops,
  type ConfirmedClippedReading,
} from "./workflowClippedReadings";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { WorkflowRecognitionSegmentSchema } from "../../shared/pageWorkflowBlockMetadata";
import { join } from "node:path";
import type { MangaPage } from "../../shared/libraryTypes";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import { pixelsToBbox } from "../../shared/bboxNormalization";
import {
  workflowRegionKey,
  workflowStageKey,
  workflowTargetBlocks,
} from "../../shared/pageWorkflowPolicy";
import { overlayItemToBlock } from "../pipeline/overlayItems";
import { detectedBlockOrder } from "../pipeline/detectedBlockOrder";
import {
  isVerticalJapaneseRegion,
  prepareHayaiRegions,
} from "../textDetection/hayaiRegionPrepass";
import type { HayaiRegionManifest } from "../textDetection/hayaiRegionManifest";
import type { TranslationOptions } from "../appSettings";
import type { InpaintingModel } from "../../shared/inpaintingSettingsTypes";
import type { TranslationRuntimePort } from "../pipeline/translationRuntimePort";
import { buildKeepBlocksOcrResult } from "../pipeline/keepBlocksResult";
import { drawingGuideCache } from "../soundEffectDrawingGuides";
import {
  appendSideCrops,
  currentDialogueRead,
  markDialogueSides,
  mergeSideReadings,
} from "./workflowSideReadings";

import { confirmSharedColumn } from "./japaneseDialogueOverlap";
import { isNonRetriableRuntimeError } from "../pipeline/failure";
import { isAbortErrorLike } from "../abortSignal";
import { logPipelineWarning } from "../pipeline/pipelineLogger";

type DrawingHints = Map<string, MangaPage["blocks"][number]["bbox"][]>;

export function saveWorkflowDrawingHints(
  chapterId: string,
  page: MangaPage,
  pending: DrawingHints,
  cache = drawingGuideCache,
) {
  const boxes = pending.get(page.id);
  if (!boxes || !page.pageWorkflow?.steps.ocr) return;
  pending.delete(page.id);
  cache.remember(chapterId, page, boxes);
}

/** Keep drawing guides in the current workflow until ordinary OCR can verify script. */
export function workflowDrawingHints(
  page: MangaPage,
  plan: PageWorkflowPlan,
  pending: DrawingHints,
  detect: typeof prepareHayaiRegions = prepareHayaiRegions,
  clipped?: Map<string, ClippedReading[]>,
): typeof prepareHayaiRegions {
  if (
    page.blocks.length ||
    page.soundEffectReview ||
    page.inpaintedImagePath ||
    page.inpaintMaskPath ||
    page.pageWorkflow ||
    plan.overwrite.includes("detect") ||
    !plan.stages.includes("ocr")
  )
    return detect;
  return async (options) => {
    const result = await detect(options, undefined, true);
    const { manifest, drawingHints, clippedReadings } = result;
    if (
      !manifest.dialogueRegions.length ||
      manifest.width !== page.width ||
      manifest.height !== page.height
    )
      return result;
    if (clippedReadings?.length) clipped?.set(page.id, clippedReadings);
    if (drawingHints?.length)
      pending.set(
        page.id,
        drawingHints.map((box) => normalizedRegion(box, page)),
      );
    return result;
  };
}

function alreadyDetected(page: MangaPage, plan: PageWorkflowPlan) {
  return (
    !plan.overwrite.includes("detect") &&
    (page.blocks.length > 0 ||
      page.pageWorkflow?.emptyDetectionKey === workflowStageKey(page, "detect"))
  );
}

function reviewedEffects(manifest: HayaiRegionManifest, page: MangaPage) {
  return manifest.effectRegions.map((region) => ({
    id: region.regionId,
    bbox: normalizedRegion(region.bbox, page),
    detectorConfidence: region.detectorConfidence,
    sourceDetectionIds: region.sourceDetectionIds,
  }));
}

export async function detectWorkflowBlocks(
  page: MangaPage,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
  detect: typeof prepareHayaiRegions = prepareHayaiRegions,
  allowPanelOrder = false,
  context?: Parameters<typeof markDialogueSides>[0],
): Promise<MangaPage> {
  if (alreadyDetected(page, plan)) return page;
  const { manifest, panelOrder, rimReadings } = await detect(options);
  const detectionId = randomUUID();
  const blocks = manifest.dialogueRegions.map((region, index) => {
    const block = overlayItemToBlock(
      {
        id: region.id,
        type: "nonsolid",
        textRole: "ordinary",
        jp: "",
        ko: "",
        bbox: normalizedRegion(region.bbox, page),
        confidence: region.detectorConfidence,
      },
      page,
      index,
      detectionId,
      options.blockFormatDefaults,
    );
    return {
      ...block,
      textDisplayMode: "translation-only" as const,
      workflowOrigin: {
        geometryKey: workflowRegionKey(page, block),
        recognitionBboxes: region.recognitionBboxes,
        initialFontSize: block.fontSizePx,
        initialFontFamily: block.fontFamily,
        initialFontStyle: {
          bold: block.bold,
          italic: block.italic,
          fontWeight: block.fontWeight,
          textColor: block.textColor,
          outlineColor: block.outlineColor,
        },
      },
    };
  });
  const detected: MangaPage = {
    ...page,
    blocks,
    blockOrder:
      detectedBlockOrder(
        page,
        manifest.dialogueRegions,
        blocks,
        allowPanelOrder ? panelOrder : undefined,
      ) ?? blocks.map((block) => block.id),
    analysisStatus: "idle",
    translationCheckpoint: undefined,
    translationCompletion: undefined,
    soundEffectReview: {
      contractVersion: 3,
      producer:
        options.ocrPipeline === "hunyuan"
          ? "hunyuan-regions-v1"
          : "hayai-regions-v1",
      regionOverrides: [],
      manualRegions: [],
      resolvedRegions: [],
      regions: reviewedEffects(manifest, page),
    },
  };
  const rims =
    manifest.width === page.width && manifest.height === page.height
      ? rimReadings
      : undefined;
  return context
    ? markDialogueSides(context, detected, options, rims)
    : detected;
}

function allowSharedColumn(
  page: MangaPage,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
  run: string | undefined,
  model?: InpaintingModel,
) {
  const fx = page.soundEffectReview;
  return (
    fx?.producer === "hayai-regions-v1" &&
    !fx.manualRegions.length &&
    !fx.regionOverrides.length &&
    !fx.resolvedRegions.length &&
    currentDialogueRead(page, plan, options, run, model)
  );
}

async function readManifest(
  manifest: HayaiRegionManifest,
  options: TranslationOptions,
  runtime: TranslationRuntimePort,
) {
  if (!runtime.collectPreparedHayaiHints)
    throw new Error("HayaiOCR 고정 영역 판독을 사용할 수 없습니다.");
  await mkdir(options.outputDir, { recursive: true });
  const path = join(options.outputDir, "workflow-regions.json");
  await writeFile(path, JSON.stringify(manifest), "utf8");
  const result = await runtime.collectPreparedHayaiHints({
    ...options,
    ocrBboxRegionsPath: path,
  });
  return z
    .array(
      z.object({
        id: z.number().int().positive(),
        ocrText: z.string().default(""),
        recognitionSegments: z
          .array(WorkflowRecognitionSegmentSchema)
          .optional(),
      }),
    )
    .parse(result.hints);
}

async function readColumn(
  manifest: HayaiRegionManifest,
  options: TranslationOptions,
  runtime: TranslationRuntimePort,
) {
  try {
    return await readManifest(
      manifest,
      { ...options, outputDir: join(options.outputDir, "shared-column") },
      runtime,
    );
  } catch (error) {
    options.abortSignal?.throwIfAborted();
    if (isNonRetriableRuntimeError(error) || isAbortErrorLike(error))
      throw error;
    logPipelineWarning("Skipped optional shared column confirmation", {
      error,
    });
    return [];
  }
}

function freshDetection(page: MangaPage, runId: string | undefined) {
  // A no-op detect on existing blocks records identical input and output.
  // Only the first read of this run's newly detected geometry owns direction.
  const receipt = page.pageWorkflow;
  const detection = receipt?.steps.detect;
  return (
    receipt !== undefined &&
    receipt.runId === runId &&
    detection?.status === "completed" &&
    detection.inputKey !== detection.outputKey &&
    detection.outputKey === workflowStageKey(page, "detect") &&
    (!receipt.steps.ocr || receipt.steps.ocr.status === "failed")
  );
}

export async function readWorkflowSource(
  page: MangaPage,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
  runtime: TranslationRuntimePort,
  runId?: string,
  model?: InpaintingModel,
  clipped?: ClippedReading[],
  accepted?: ConfirmedClippedReading[],
): Promise<MangaPage> {
  const targets = workflowTargetBlocks(page, "ocr", plan);
  if (!targets.length) return page;
  const manifest = manifestForBlocks(page, targets);
  const probes = appendSideCrops(page, plan, options, runId, manifest, model);
  const outlines =
    clipped?.length &&
    !probes.length &&
    allowSharedColumn(page, options, plan, runId, model)
      ? appendClippedCrops(page, manifest, clipped)
      : [];
  const hints = confirmClippedCrops(
    await readManifest(manifest, options, runtime),
    outlines,
    captureCaptionOutline(page, targets, manifest, accepted),
  );
  const byId = new Map(hints.map((hint) => [hint.id, hint]));
  const recognized = new Map(
    targets.map((block, index) => [block.id, byId.get(index + 1)]),
  );
  if (targets.some((block) => !recognized.get(block.id)))
    throw new Error("일부 블록의 OCR 결과가 누락되었습니다.");
  const fresh = freshDetection(page, runId);
  // Appended side crops are evidence only. A rim fragment on another
  // bubble must not disable the independent column check on this page.
  const plain = ({ id }: { id: number }) => {
    const block = targets[id - 1];
    return !!block && !block.workflowOrigin?.sideReading;
  };
  const shared = fresh
    ? await confirmSharedColumn(
        manifest.dialogueRegions.filter(plain),
        hints.filter(plain),
        async (dialogueRegions) => {
          if (!allowSharedColumn(page, options, plan, runId, model)) return [];
          return readColumn({ ...manifest, dialogueRegions }, options, runtime);
        },
      )
    : undefined;
  const output: MangaPage = {
    ...page,
    blocks: page.blocks.map((block) => {
      const hint = recognized.get(block.id);
      if (!hint) return block;
      const vertical =
        fresh &&
        !block.sourceText &&
        !block.translatedText &&
        block.textRole === "ordinary" &&
        block.workflowOrigin?.geometryKey === workflowRegionKey(page, block) &&
        isVerticalJapaneseRegion(
          options,
          manifest.dialogueRegions[hint.id - 1],
          hint,
        );
      return {
        ...block,
        sourceText: shared?.get(hint.id) ?? hint.ocrText,
        ...(vertical ? { sourceDirection: "vertical" as const } : {}),
        ...(block.workflowOrigin
          ? {
              workflowOrigin: {
                ...block.workflowOrigin,
                recognitionSegments: hint.recognitionSegments,
              },
            }
          : {}),
      };
    }),
  };
  return mergeSideReadings(output, probes, hints, runId);
}

function manifestForBlocks(
  page: MangaPage,
  blocks: MangaPage["blocks"],
): HayaiRegionManifest {
  const hints = buildKeepBlocksOcrResult({ ...page, blocks }).hints as Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }>;
  return {
    schemaVersion: "hayai-dialogue-effect-separated-v1",
    width: page.width,
    height: page.height,
    dialogueRegions: blocks.map((block, index) => ({
      id: index + 1,
      regionId: block.id,
      kind: "dialogue",
      bbox: [
        hints[index].x1,
        hints[index].y1,
        hints[index].x2,
        hints[index].y2,
      ],
      detectorConfidence: block.confidence,
      sourceDetectionIds: [],
      recognitionBboxes:
        block.workflowOrigin?.geometryKey === workflowRegionKey(page, block)
          ? block.workflowOrigin.recognitionBboxes
          : undefined,
    })),
    effectRegions: [],
    diagnostics: {
      dialogueFragmentMerges: 0,
      dialogueOverlapMerges: 0,
      dialogueOverlapCuts: 0,
      dialogueOwnershipSkips: 0,
      rejectedDialogueCount: 0,
      effectOverlapMerges: 0,
      effectOverlapCuts: 0,
      rejectedEffectCount: 0,
    },
  };
}

function normalizedRegion(
  box: [number, number, number, number],
  page: MangaPage,
) {
  return pixelsToBbox(
    { x: box[0], y: box[1], w: box[2] - box[0], h: box[3] - box[1] },
    page.width,
    page.height,
  );
}
