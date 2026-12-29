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
  markDialogueSides,
  mergeSideReadings,
} from "./workflowSideReadings";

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
    const { manifest, drawingHints } = result;
    if (
      drawingHints?.length &&
      manifest.dialogueRegions.length &&
      manifest.width === page.width &&
      manifest.height === page.height
    )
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

export async function detectWorkflowBlocks(
  page: MangaPage,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
  detect: typeof prepareHayaiRegions = prepareHayaiRegions,
  allowPanelOrder = false,
  context?: Parameters<typeof markDialogueSides>[0],
): Promise<MangaPage> {
  if (alreadyDetected(page, plan)) return page;
  const { manifest, panelOrder } = await detect(options);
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
      regions: manifest.effectRegions.map((region) => ({
        id: region.regionId,
        bbox: normalizedRegion(region.bbox, page),
        detectorConfidence: region.detectorConfidence,
        sourceDetectionIds: region.sourceDetectionIds,
      })),
    },
  };
  return context ? markDialogueSides(context, detected, options) : detected;
}

export async function readWorkflowSource(
  page: MangaPage,
  options: TranslationOptions,
  plan: PageWorkflowPlan,
  runtime: TranslationRuntimePort,
  runId?: string,
  model?: InpaintingModel,
): Promise<MangaPage> {
  const targets = workflowTargetBlocks(page, "ocr", plan);
  if (!targets.length) return page;
  if (!runtime.collectPreparedHayaiHints)
    throw new Error("HayaiOCR 고정 영역 판독을 사용할 수 없습니다.");
  const manifest = manifestForBlocks(page, targets);
  const probes = appendSideCrops(page, plan, options, runId, manifest, model);
  await mkdir(options.outputDir, { recursive: true });
  const path = join(options.outputDir, "workflow-regions.json");
  await writeFile(path, JSON.stringify(manifest), "utf8");
  const result = await runtime.collectPreparedHayaiHints({
    ...options,
    ocrBboxRegionsPath: path,
  });
  const hints = z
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
  const byId = new Map(hints.map((hint) => [hint.id, hint]));
  const recognized = new Map(
    targets.map((block, index) => [block.id, byId.get(index + 1)]),
  );
  if (targets.some((block) => !recognized.get(block.id)))
    throw new Error("일부 블록의 OCR 결과가 누락되었습니다.");
  // A no-op detect on existing blocks records identical input and output.
  // Only the first read of this run's newly detected geometry owns direction.
  const receipt = page.pageWorkflow;
  const detection = receipt?.steps.detect;
  const fresh =
    receipt !== undefined &&
    receipt.runId === runId &&
    detection?.status === "completed" &&
    detection.inputKey !== detection.outputKey &&
    detection.outputKey === workflowStageKey(page, "detect") &&
    (!receipt.steps.ocr || receipt.steps.ocr.status === "failed");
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
        sourceText: hint.ocrText,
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
