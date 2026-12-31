import type { ClippedReading } from "../src/main/bubbleLayout/contracts";
import type { ConfirmedClippedReading } from "../src/main/pageWorkflow/workflowClippedReadings";
import type { DialogueColumnPass } from "../src/main/pageWorkflow/workflowOmittedColumn";
import type { RimReading } from "../src/shared/pageWorkflowBlockMetadata";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import {
  detectWorkflowBlocks,
  readWorkflowSource,
} from "../src/main/pageWorkflow/pageWorkflowOcr";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import type { HayaiRegionManifest } from "../src/main/textDetection/hayaiRegionManifest";
import {
  buildBaseOptions,
  buildPageOptions,
} from "../src/main/pipeline/options";
import type { MangaPage } from "../src/shared/libraryTypes";
import { TranslationBlockSchema } from "../src/shared/ipcSchemaPrimitives";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makePage } from "./helpers/workspacePointerFixtures";
import {
  basePipelineOptions,
  loadPipeline,
} from "./helpers/wholePagePipelineHarness";

const runId = "first";
const plan = createPageWorkflowPlan([
  "detect",
  "ocr",
  "translate",
  "typography",
  "erase",
  "layout",
  "review",
]);

function manifest() {
  const regions = buildHayaiRegionManifest({
    imageWidth: 1000,
    imageHeight: 1000,
    detections: [],
  });
  regions.dialogueRegions.push({
    id: 1,
    regionId: "D001",
    kind: "dialogue",
    bbox: [202, 221, 272, 374],
    detectorConfidence: 0.71,
    sourceDetectionIds: ["D012"],
  });
  regions.effectRegions.push({
    id: 1,
    regionId: "FX001",
    kind: "effect",
    bbox: [277, 199, 315, 275],
    detectorConfidence: 0.85,
    sourceDetectionIds: ["F028"],
  });
  return regions;
}

export function reopen(page: MangaPage): MangaPage {
  const copy: MangaPage = JSON.parse(JSON.stringify(page));
  return {
    ...copy,
    blocks: copy.blocks.map((b) => TranslationBlockSchema.parse(b)),
  };
}

type Hint = {
  id: number;
  ocrText: string;
  recognitionSegments?: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    ocrText: string;
  }>;
};
export const agreed = [
  { id: 1, ocrText: "明日は帰ります" },
  { id: 2, ocrText: "では" },
  { id: 3, ocrText: "では" },
];

export async function sideFixture(rimReadings?: RimReading[]) {
  const { dependencies } = await loadPipeline();
  const settings = await dependencies.settings.getAppSettings();
  settings.ocr.pipeline = "hayai";
  settings.inpainting = { model: "ideogram-4.6-q4" };
  const blank: MangaPage = { ...makePage(), blocks: [] };
  const context = {
    runId,
    plan,
    settings,
    initialErasurePages: new Map([[blank.id, blank.imagePath]]),
  };
  const { runPaths } = basePipelineOptions([blank], []);
  const base = buildBaseOptions(
    runId,
    runPaths.runDir,
    settings,
    dependencies.paths,
  );
  const options = buildPageOptions(base, blank, 0, 1);
  options.sourceLanguage = "auto";
  const regions = manifest();
  const detect = async (start = true) => {
    const detected = await detectWorkflowBlocks(
      blank,
      options,
      plan,
      async () => ({ manifest: regions, manifestPath: "", rimReadings }),
      false,
      start ? context : undefined,
    );
    return completeWorkflowReceipt(
      workflowReceipt(context, blank),
      blank,
      detected,
      "detect",
    );
  };
  const requests: HayaiRegionManifest[] = [];
  const read = async (
    page: MangaPage,
    hints: Hint[] | ((outputDir: string) => Hint[]) = agreed,
    id = runId,
    clips?: ClippedReading[],
    accepted?: ConfirmedClippedReading[],
    column?: DialogueColumnPass,
  ) => {
    const next = await readWorkflowSource(
      page,
      options,
      plan,
      {
        ...dependencies.runtime,
        collectPreparedHayaiHints: async ({
          ocrBboxRegionsPath,
          outputDir,
        }) => {
          assert(ocrBboxRegionsPath);
          requests.push(JSON.parse(await readFile(ocrBboxRegionsPath, "utf8")));
          return {
            hints: typeof hints === "function" ? hints(outputDir) : hints,
            diagnostics: [],
          };
        },
      },
      id,
      context.settings.inpainting?.model,
      clips,
      accepted,
      column,
    );
    return completeWorkflowReceipt(
      workflowReceipt(context, page),
      page,
      next,
      "ocr",
    );
  };
  const finish = (read: MangaPage) => {
    const next = completeWorkflowReceipt(
      workflowReceipt(context, read),
      read,
      {
        ...read,
        analysisStatus: "completed",
        blocks: read.blocks.map((b) => ({
          ...b,
          translatedText: "그럼 내일 돌아갈게요.",
        })),
      },
      "translate",
    );
    return completeWorkflowReceipt(
      workflowReceipt(context, next),
      next,
      next,
      "typography",
    );
  };
  return { options, regions, requests, context, detect, read, finish };
}
