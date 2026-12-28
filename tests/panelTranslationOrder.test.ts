import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TranslationOptions } from "../src/main/appSettings";
import type { OcrBboxResult } from "../src/main/pipeline/types";
import type { PreparedTranslationCheckpoint } from "../src/main/pipeline/preparedTranslationCheckpointContract";
import type { TranslationRuntimePort } from "../src/main/pipeline/translationRuntimePort";
import { applyPageReadingOrder } from "../src/main/pipeline/translatedPageResult";
import {
  readCachedOcrHints,
  writeCachedOcrHints,
} from "../src/main/pipeline/ocrHintsCache";
import {
  buildBaseOptions,
  buildPageOptions,
} from "../src/main/pipeline/options";
import {
  detectWorkflowBlocks,
  readWorkflowSource,
} from "../src/main/pageWorkflow/pageWorkflowOcr";
import { translateWorkflowPage } from "../src/main/pageWorkflow/pageWorkflowTranslation";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { resolvePageBlocksForReading } from "../src/shared/blockReadingOrder";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
  makeEmptyWorkContext,
  makePage,
} from "./helpers/wholePagePipelineHarness";
import { makeChapter } from "./helpers/workspacePointerFixtures";
import { successTranslationResult } from "./helpers/wholePageTranslationResults";

type Plan = {
  blocks: { blockId: string; candidateIds: number[]; jp: string }[];
};
const fixed =
  require("../src/main/runtime/semantic-ocr/fixed-block-translation.cjs") as {
    buildFixedBlockPlan(options: unknown, variants: unknown[]): Plan;
    buildFixedBlockTranslationPrompt(plan: Plan, options: unknown): string;
    buildFixedBlockOverlayPayload(plan: Plan, result: unknown): unknown;
  };
const normalizer =
  require("../src/main/runtime/ocr/hint-normalization.cjs") as {
    normalizeOcrBboxHintPayload(payload: unknown, options: unknown): unknown[];
  };
const sources = ["帰ろう。", "今何時？", "もう夜だ。"];
const targets = ["돌아가자.", "지금 몇 시야?", "벌써 밤이야."];
const order = [2, 3, 1];
const boxes = [
  [100, 100, 220, 270],
  [650, 180, 750, 380],
  [540, 420, 650, 600],
];

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupPipelineTempDirs();
});

function ocr() {
  return {
    hints: boxes.map(([x1, y1, x2, y2], i) => ({
      id: i + 1,
      label: "text",
      x1,
      y1,
      x2,
      y2,
      ocrText: sources[i],
      score: 0.99,
      reviewFragmentId: `B000${i + 1}`,
      reviewStatus: "confirmed",
      reviewOrder: 1,
      geometryLocked: true,
    })),
    panelOrder: [...order],
    textEvidenceCount: 3,
    diagnostics: [],
    effectReviewRegions: [
      {
        id: "FX001",
        bbox: { x: 110, y: 800, w: 66, h: 70 },
        detectorConfidence: 0.93,
        sourceDetectionIds: ["K09"],
      },
    ],
  } satisfies OcrBboxResult;
}

function response(options: TranslationOptions) {
  const ocrBboxHints = normalizer.normalizeOcrBboxHintPayload(
    options.ocrBboxResult?.hints,
    options,
  );
  const request = { ...options, ocrBboxHints };
  const plan = fixed.buildFixedBlockPlan(request, [
    {
      role: "original",
      width: 1000,
      height: 1400,
      originalWidth: 1000,
      originalHeight: 1400,
    },
  ]);
  const prompt = fixed.buildFixedBlockTranslationPrompt(plan, request);
  const slots = JSON.parse(prompt.split("fixedBlocks=")[1]) as {
    jp: string;
    speaker?: string;
  }[];
  const items = plan.blocks.map(({ blockId, jp }) => ({
    blockId,
    ko: targets[sources.indexOf(jp)],
    textRole: "ordinary",
  }));
  return {
    plan,
    slots,
    result: {
      outputText: JSON.stringify(
        fixed.buildFixedBlockOverlayPayload(plan, { items: items.reverse() }),
      ),
      rawResponse: {},
      requestBody: {
        ocrBboxHints,
        fixedBlockTranslationVersion: 6,
        fixedBlockIds: plan.blocks.map((b) => b.blockId),
        fixedBlockCandidateIds: plan.blocks.map((b) => b.candidateIds),
        fixedBlockDirectionVoterCandidateIds: plan.blocks.map(
          (b) => b.candidateIds,
        ),
      },
    },
  };
}

async function setup(ocrPipeline: "hayai" | "hunyuan" = "hayai") {
  const calls: TranslationOptions[] = [];
  const requestTranslation = vi.fn<
    TranslationRuntimePort["requestTranslation"]
  >(async (_, options) => {
    calls.push(options);
    if (options.pageId === "next") return successTranslationResult();
    return response(options).result;
  });
  const harness = await loadPipeline({ requestTranslation });
  const settings = await harness.dependencies.settings.getAppSettings();
  settings.ocr.pipeline = ocrPipeline;
  harness.dependencies.settings.getAppSettings.mockResolvedValue(settings);
  const page = makePage("page", "page.png");
  const run = basePipelineOptions([page], []);
  const base = buildBaseOptions(
    run.jobId,
    run.runPaths.runDir,
    settings,
    harness.dependencies.paths,
  );
  const options = buildPageOptions(base, page, 0, 1);
  return {
    ...harness,
    calls,
    page,
    run,
    requestTranslation,
    settings,
    options,
  };
}

describe("Japanese dialogue request and result bindings", () => {
  it.each(["hayai", "hunyuan"] as const)(
    "uses the same %s order for retry, actual fixed slots, next-page context and restored result",
    async (pipeline) => {
      vi.stubEnv("MANGA_TRANSLATOR_PAGE_RETRIES", "2");
      const f = await setup(pipeline);
      const next = makePage("next", "next.png");
      const pages = [f.page, next];
      const input = ocr();
      const checkpoints = new Map<string, PreparedTranslationCheckpoint>();
      f.requestTranslation.mockRejectedValueOnce(
        new Error("temporary transport failure"),
      );
      const first = await f.runWholePagePipeline({
        ...f.run,
        pages,
        workContext: { ...makeEmptyWorkContext(), dialoguePages: pages },
        preparedOcrHints: new Map([[f.page.id, input]]),
        onPagePrepared: async (checkpoint) => {
          checkpoints.set(checkpoint.pageId, structuredClone(checkpoint));
        },
      });
      expect(f.requestTranslation).toHaveBeenCalledTimes(3);
      for (const [, options] of f.requestTranslation.mock.calls.slice(0, 2)) {
        const { slots, plan } = response(options);
        expect(plan.blocks.map((b) => b.candidateIds)).toEqual([[2], [3], [1]]);
        expect(slots.map((b) => b.jp)).toEqual(
          order.map((id) => sources[id - 1]),
        );
      }
      expect(input).toEqual(ocr());
      const page = first.pages[0];
      expect(page.analysisStatus).toBe("completed");
      expect(page.blocks.map((b) => b.sourceText)).toEqual(sources);
      expect(page.blockOrder).toEqual(
        order.map((id) => page.blocks[id - 1].id),
      );
      expect(page.soundEffectReview?.regions).toEqual(
        input.effectReviewRegions,
      );
      expect(
        resolvePageBlocksForReading(page).map((b) => [
          b.sourceText,
          b.translatedText,
          b.bbox.x,
        ]),
      ).toEqual(
        order.map((id) => [sources[id - 1], targets[id - 1], boxes[id - 1][0]]),
      );
      expect(
        f.calls.at(-1)?.workContext?.dialogue?.turns.map((t) => t.source),
      ).toEqual(order.map((id) => sources[id - 1]));
      const resumed = await f.runWholePagePipeline({
        ...f.run,
        translationCheckpoints: checkpoints,
      });
      expect(resumed.pages[0].blockOrder).toEqual(page.blockOrder);
      expect(resumed.pages[0].blocks).toEqual(page.blocks);
      const changed = await f.runWholePagePipeline({
        ...f.run,
        translationCheckpoints: checkpoints,
        workContext: { ...makeEmptyWorkContext(), readingDirection: "ltr" },
      });
      expect(changed.pages[0].blockOrder).toBeUndefined();
      expect(changed.pages[0].blocks).toEqual(page.blocks);
      expect(f.requestTranslation).toHaveBeenCalledTimes(3);
    },
  );

  it("preserves detector and editor identities after the workflow order is manually changed", async () => {
    const f = await setup();
    const plan = {
      ...createPageWorkflowPlan(["detect", "ocr", "translate"]),
      cumulative: false,
    };
    const manifest = buildHayaiRegionManifest({
      imageWidth: 1000,
      imageHeight: 1400,
      detections: [],
    });
    manifest.dialogueRegions = boxes.map(([x, y, r, b], i) => ({
      id: i + 1,
      regionId: `D00${i + 1}`,
      bbox: [x, y, r, b],
      kind: "dialogue",
      detectorConfidence: 0.98,
      sourceDetectionIds: [`T${i + 1}`],
    }));
    const detect = async () => ({
      manifest,
      manifestPath: "regions.json",
      panelOrder: order,
    });
    const page = await detectWorkflowBlocks(
      f.page,
      f.options,
      plan,
      detect,
      true,
    );
    const ids = page.blocks.map((b) => b.id);
    expect(page.blockOrder).toEqual(order.map((id) => ids[id - 1]));
    const ltr = await detectWorkflowBlocks(
      f.page,
      f.options,
      plan,
      detect,
      false,
    );
    expect(ltr.blockOrder).toEqual(ltr.blocks.map((b) => b.id));
    const manual = [ids[2], ids[0], ids[1]];
    page.blockOrder = manual;
    const read = await readWorkflowSource(page, f.options, plan, {
      ...f.dependencies.runtime,
      collectPreparedHayaiHints: async (options) => {
        const sent = JSON.parse(
          await readFile(String(options.ocrBboxRegionsPath), "utf8"),
        );
        expect(
          sent.dialogueRegions.map((r: { regionId: string }) => r.regionId),
        ).toEqual(ids);
        return { ...ocr(), hints: ocr().hints.reverse() };
      },
    });
    read.blocks[0].speakerId = "nari";
    read.blocks[0].fontSizePx = 34;
    const work = makeEmptyWorkContext();
    work.styleGuide.characters.push({
      id: "nari",
      displayName: "나리",
      targetName: "나리",
      sourceNames: [],
      note: "",
      enabled: true,
      speechStyle: "neutral",
      origin: "manual",
      createdAt: page.createdAt,
      updatedAt: page.updatedAt,
    });
    const result = await translateWorkflowPage(
      {
        plan,
        runId: f.run.jobId,
        settings: f.settings,
        paths: f.dependencies.paths,
        dependencies: f.dependencies,
        signal: f.run.signal,
        emit: f.run.emit,
        runPaths: async () => f.run.runPaths,
        decodeImage: async () => null,
        rules: {},
      },
      makeChapter(read),
      read,
      async () => ({ ...work, workTitle: "Fixture" }),
    );
    const sent = response(f.calls[0]);
    expect(sent.plan.blocks.map((b) => b.candidateIds)).toEqual([
      [3],
      [1],
      [2],
    ]);
    expect(sent.slots.map((b) => [b.jp, b.speaker])).toEqual([
      [sources[2], undefined],
      [sources[0], "나리"],
      [sources[1], undefined],
    ]);
    expect(result.blockOrder).toEqual(manual);
    expect(result.blocks.map((b) => b.id)).toEqual(ids);
    expect(result.blocks.map((b) => b.sourceText)).toEqual(sources);
    expect(result.blocks.map((b) => b.translatedText)).toEqual(targets);
    expect(result.blocks[0].fontSizePx).toBe(34);
  });

  it("never promotes incomplete, foreign, selected or manually assigned candidates", async () => {
    const { options, page } = await setup();
    for (const patch of [
      { sourceLanguage: "auto" },
      { sourceLanguage: "en" },
      { ocrPipeline: "paddle-legacy" },
      { regionCropMode: true },
      { ocrInputKind: "known-block-crop" },
      { soundEffectTranslationMode: true },
      { strictRefineMode: true },
      { keepBlocksMode: true },
    ] as Partial<TranslationOptions>[]) {
      const req = { ...options, ...patch, ocrBboxResult: ocr() };
      applyPageReadingOrder(req, page, order);
      expect(req.panelOrder).toBeUndefined();
    }
    const req = { ...options, ocrBboxResult: ocr() };
    applyPageReadingOrder(req, page, order, "ltr");
    applyPageReadingOrder(req, { ...page, blockOrder: ["saved"] }, order);
    for (const malformed of [[2, 1], [1, 1, 3], [2, 3, 4], []])
      applyPageReadingOrder(req, page, malformed);
    req.ocrBboxResult.hints[0].reviewOrder = 0;
    applyPageReadingOrder(req, page, order);
    expect(req.panelOrder).toBeUndefined();
    expect(req.ocrBboxResult.hints.map((h) => h.id)).toEqual([1, 2, 3]);
  });

  it("rejects stale or duplicate cache order and preserves the authoritative hints", async () => {
    const { run, page, options } = await setup();
    const path = join(run.runPaths.runDir, "cache.json");
    await writeCachedOcrHints(path, page, ocr(), options);
    const stored = JSON.parse(await readFile(path, "utf8"));
    const cached = await readCachedOcrHints(path, page, options);
    expect(cached?.result.panelOrder).toEqual(order);
    expect(cached?.result.hints).toEqual(ocr().hints);
    for (const patch of [
      { panelOrder: [1, 1, 3] },
      { panelOrder: [2, 3, 4] },
      { panelOrder: [3, 2] },
      { panelOrderRevision: "old" },
      { panelOrder: undefined, panelOrderRevision: undefined },
    ]) {
      await writeFile(path, JSON.stringify({ ...stored, ...patch }));
      expect(await readCachedOcrHints(path, page, options)).toBeNull();
    }
    const filtered = { ...ocr(), hints: ocr().hints.slice(1) };
    await writeCachedOcrHints(path, page, filtered, options);
    const partial = await readCachedOcrHints(path, page, options);
    expect(partial?.result.hints).toEqual(filtered.hints);
    expect(partial?.result.panelOrder).toBeUndefined();
  });
});
