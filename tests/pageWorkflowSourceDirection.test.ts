import { afterEach, describe, expect, it } from "vitest";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import {
  detectWorkflowBlocks,
  readWorkflowSource,
} from "../src/main/pageWorkflow/pageWorkflowOcr";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import {
  buildBaseOptions,
  buildPageOptions,
} from "../src/main/pipeline/options";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makePage } from "./helpers/workspacePointerFixtures";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
} from "./helpers/wholePagePipelineHarness";

const { buildSemanticCandidates } =
  require("../src/main/runtime/semantic-ocr/candidates.cjs") as {
    buildSemanticCandidates: (
      options: Record<string, unknown>,
    ) => { orientation: string }[];
  };
const runId = "first-pass";
const plan = createPageWorkflowPlan(["detect", "ocr"]);
const tall = [10, 20, 60, 220] as const;
type Box = readonly [number, number, number, number];
type Hint = {
  id: number;
  ocrText: string;
  recognitionSegments?: ReturnType<typeof segment>[];
};

afterEach(cleanupPipelineTempDirs);

function segment([x1, y1, x2, y2]: Box) {
  return { x1, y1, x2, y2, ocrText: "こんにちは" };
}

async function fixture(boxes: Box[] = [tall]) {
  const { dependencies } = await loadPipeline();
  const settings = await dependencies.settings.getAppSettings();
  settings.ocr.pipeline = "hayai";
  const blank = { ...makePage(), blocks: [] };
  const { runPaths } = basePipelineOptions([blank], []);
  const base = buildBaseOptions(
    runId,
    runPaths.runDir,
    settings,
    dependencies.paths,
  );
  const options = buildPageOptions(base, blank, 0, 1);
  options.sourceLanguage = "auto";
  const manifest = buildHayaiRegionManifest({
    imageWidth: 1000,
    imageHeight: 1000,
    detections: [],
  });
  boxes.forEach((bbox, i) =>
    manifest.dialogueRegions.push({
      id: i + 1,
      regionId: String(i + 1),
      kind: "dialogue",
      bbox: [...bbox],
      detectorConfidence: 0.98,
      sourceDetectionIds: [],
    }),
  );
  const detected = await detectWorkflowBlocks(
    blank,
    options,
    plan,
    async () => ({ manifest, manifestPath: "" }),
  );
  const receipt = workflowReceipt({ runId, plan }, blank);
  const page = completeWorkflowReceipt(receipt, blank, detected, "detect");
  function read(hints: Hint[], input = page, id = runId, selection = plan) {
    return readWorkflowSource(
      input,
      options,
      selection,
      {
        ...dependencies.runtime,
        collectPreparedHayaiHints: async () => ({ hints, diagnostics: [] }),
      },
      id,
    );
  }
  return { page, options, read };
}

describe("source writing direction on first workflow recognition", () => {
  it("matches semantic OCR pixel geometry, including split regions, without changing output or order", async () => {
    const boxes: Box[] = [
      tall,
      [100, 20, 140, 70],
      [200, 20, 240, 71],
      [300, 20, 510, 70],
      [600, 20, 740, 180],
    ];
    const { page, read } = await fixture(boxes);
    const hints = boxes.map((bbox, index) => ({
      ...segment(bbox),
      id: index + 1,
      recognitionSegments:
        index === 4
          ? [segment([600, 20, 640, 180]), segment([650, 20, 690, 180])]
          : undefined,
    }));
    const candidates = buildSemanticCandidates({
      sourceLanguage: "auto",
      imageWidth: 1000,
      imageHeight: 1000,
      ocrBboxHints: hints,
    });
    const output = await read([...hints].reverse());
    expect(candidates.map((c) => c.orientation)).toEqual([
      "vertical",
      "horizontal",
      "vertical",
      "horizontal",
      "vertical",
    ]);
    expect(output.blockOrder).toEqual(page.blockOrder);
    expect(output.blocks).toEqual(
      page.blocks.map((block, index) => ({
        ...block,
        sourceText: hints[index].ocrText,
        sourceDirection: candidates[index].orientation,
        workflowOrigin: {
          ...block.workflowOrigin,
          recognitionSegments: hints[index].recognitionSegments,
        },
      })),
    );
  });

  it("requires Japanese evidence for each tall box and abstains on ambiguous script", async () => {
    const texts = [
      "またね",
      "ﾐﾗｲ",
      "明日",
      "！ー…",
      "あ？",
      "한국어",
      "ABC",
      "한글カナ",
      "ABCかな",
      "",
    ];
    const { read, options } = await fixture(texts.map(() => tall));
    const hints = texts.map((ocrText, index) => ({ id: index + 1, ocrText }));
    for (const [language, expected] of [
      ["auto", ["またね", "ﾐﾗｲ"]],
      ["ja-JP", ["またね", "ﾐﾗｲ", "明日"]],
      ["zh-Hant", []],
      ["ko", []],
      ["en", []],
    ] as const) {
      options.sourceLanguage = language;
      const output = await read(hints);
      expect(
        output.blocks
          .filter((b) => b.sourceDirection === "vertical")
          .map((b) => b.sourceText),
      ).toEqual(expected);
    }
  });

  it("keeps existing, edited, legacy, detached and re-read regions under their saved direction", async () => {
    const { page, read } = await fixture();
    const hints = [{ id: 1, ocrText: "おはよう" }];
    const [block] = page.blocks;
    const old = completeWorkflowReceipt(
      workflowReceipt({ runId, plan }, page),
      page,
      page,
      "detect",
    );
    const first = await read([{ id: 1, ocrText: "" }]);
    const reread = completeWorkflowReceipt(
      workflowReceipt({ runId, plan }, page),
      page,
      first,
      "ocr",
    );
    for (const prior of [
      old,
      reread,
      { ...page, pageWorkflow: undefined },
      { ...page, blocks: [{ ...block, workflowOrigin: undefined }] },
      {
        ...page,
        blocks: [{ ...block, bbox: { ...block.bbox, x: block.bbox.x + 5 } }],
      },
      { ...page, blocks: [{ ...block, translatedText: "직접 번역" }] },
    ]) {
      expect((await read(hints, prior)).blocks[0]).toMatchObject({
        sourceText: "おはよう",
        sourceDirection: "horizontal",
      });
    }
    expect((await read(hints, page, "other")).blocks[0].sourceDirection).toBe(
      "horizontal",
    );
    const edited = { ...page, blocks: [{ ...block, sourceText: "직접 교정" }] };
    expect(
      (await read(hints, edited, runId, { ...plan, overwrite: ["ocr"] }))
        .blocks[0].sourceDirection,
    ).toBe("horizontal");
    const vertical = await read(hints);
    expect(
      (
        await read([{ id: 1, ocrText: "ABC" }], vertical, runId, {
          ...plan,
          overwrite: ["ocr"],
        })
      ).blocks[0].sourceDirection,
    ).toBe("vertical");
  });
});
