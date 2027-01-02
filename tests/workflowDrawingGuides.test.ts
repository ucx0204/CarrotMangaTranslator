import { afterEach, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { createDrawingGuideCache } from "../src/main/soundEffectDrawingGuides";
import { confirmBalloonPrint } from "../src/main/pageWorkflow/workflowClippedReadings";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import {
  detectWorkflowBlocks,
  readWorkflowSource,
  saveWorkflowDrawingHints,
  workflowDrawingHints,
} from "../src/main/pageWorkflow/pageWorkflowOcr";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import {
  buildBaseOptions,
  buildPageOptions,
} from "../src/main/pipeline/options";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import {
  LibraryChapterFileSchema,
  ChapterSnapshotSchema,
} from "../src/shared/ipcLibrarySchemas";
import { makePage, makeChapter } from "./helpers/workspacePointerFixtures";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
} from "./helpers/wholePagePipelineHarness";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { BBox } from "../src/shared/textTypes";

afterEach(cleanupPipelineTempDirs);
const runId = randomUUID(),
  chapterId = randomUUID();
const plan = createPageWorkflowPlan(["detect", "ocr"]);
const hint = { x: 150, y: 600, w: 70, h: 200 };
async function sample(confirmPrint = false) {
  const { dependencies } = await loadPipeline();
  const settings = await dependencies.settings.getAppSettings();
  settings.ocr.pipeline = "hayai";
  const blank = { ...makePage(), id: randomUUID(), blocks: [] };
  const { runPaths } = basePipelineOptions([blank], []);
  const options = buildPageOptions(
    buildBaseOptions(runId, runPaths.runDir, settings, dependencies.paths),
    blank,
    0,
    1,
  );
  const manifest = buildHayaiRegionManifest({
    imageWidth: 1000,
    imageHeight: 1000,
    detections: [],
  });
  for (const n of [0, 1, 2])
    manifest.dialogueRegions.push({
      id: n + 1,
      regionId: String(n + 1),
      bbox: [450 + n * 180, 20, 530 + n * 180, 230],
      kind: "dialogue",
      detectorConfidence: 0.95,
      sourceDetectionIds: [],
    });
  const detect: typeof prepareHayaiRegions = async (
    _options,
    _detector,
    requested,
  ) => ({
    manifest,
    manifestPath: "",
    ...(confirmPrint && {
      printEvidence: new Map([
        [1, "pending" as const],
        [3, "pending" as const],
      ]),
    }),
    ...(requested ? { drawingHints: [[150, 600, 220, 800]] } : {}),
  });
  const pending = new Map<string, BBox[]>();
  const detected = await detectWorkflowBlocks(
    blank,
    options,
    plan,
    workflowDrawingHints(blank, plan, pending, detect),
  );
  const first = completeWorkflowReceipt(
    workflowReceipt({ runId, plan }, blank),
    blank,
    detected,
    "detect",
  );
  const read = await readWorkflowSource(
    first,
    options,
    plan,
    {
      ...dependencies.runtime,
      collectPreparedHayaiHints: async () => ({
        hints: [
          { id: 1, ocrText: "テスト" },
          { id: 2, ocrText: "あい" },
          { id: 3, ocrText: "…" },
        ],
        diagnostics: [],
      }),
    },
    runId,
  );
  const page = completeWorkflowReceipt(
    workflowReceipt({ runId, plan }, first),
    first,
    read,
    "ocr",
  );
  return { blank, options, detect, manifest, pending, first, page };
}
function record(page: MangaPage) {
  const chapter = makeChapter(page);
  const { dataUrl: _data, ...stored } = page;
  return { ...chapter, id: chapterId, workId: randomUUID(), pages: [stored] };
}
it("confirms missing dialogue at OCR and drops only unconfirmed proposals from reading order", async () => {
  const { first, page } = await sample(true);
  expect(first.blocks).toHaveLength(3);
  expect(page.blocks.map((b) => b.sourceText)).toEqual(["テスト", "あい"]);
  expect(page.blockOrder).toEqual(
    first.blockOrder?.filter((id) => id !== first.blocks[2].id),
  );
  expect(page.blocks.every((b) => !b.workflowOrigin?.printEvidence)).toBe(true);
  expect(page.soundEffectReview).toEqual(first.soundEffectReview);
});

it("never prunes a changed or unpaired block when confirming fresh OCR", async () => {
  const { first } = await sample(true);
  const next = structuredClone(first);
  next.blocks[0].bbox.x++;
  first.blocks[2].translatedText = "보존";
  next.blocks.push({ ...next.blocks[0], id: randomUUID() });
  expect(confirmBalloonPrint(first, next, true)).toEqual(next);
  expect(confirmBalloonPrint(first, next, false)).toBe(next);
});

it("requests dialogue review on replacement only when also running OCR", async () => {
  const { first, options, manifest } = await sample();
  const requests: unknown[] = [];
  const detect: typeof prepareHayaiRegions = async (_opts, _engine, review) => {
    requests.push(review);
    return { manifest, manifestPath: "" };
  };
  for (const workflow of [plan, createPageWorkflowPlan(["detect"])])
    await detectWorkflowBlocks(
      first,
      options,
      { ...workflow, overwrite: ["detect"] },
      detect,
    );
  expect(requests).toEqual(["dialogue", undefined]);
});

describe("session-only SFX drawing guides", () => {
  it("publishes each pending guide only after the OCR result has been saved", async () => {
    const { pending, first, page } = await sample();
    const cache = createDrawingGuideCache();
    saveWorkflowDrawingHints(chapterId, first, pending, cache);
    expect(cache.snapshot(chapterId, [page])).toEqual({});
    expect(pending.has(page.id)).toBe(true);
    saveWorkflowDrawingHints(chapterId, page, pending, cache);
    expect(pending.size).toBe(0);
    expect(cache.snapshot(chapterId, [page]).drawingGuides).toEqual([
      { pageId: page.id, runId, boxes: [hint] },
    ]);
    const fresh = createDrawingGuideCache();
    saveWorkflowDrawingHints(chapterId, page, pending, fresh);
    expect(fresh.snapshot(chapterId, [page])).toEqual({});
  });

  it("keeps the guide out of both the normal ledger and all disk data across navigation and backups", async () => {
    const { pending, first, page } = await sample();
    const cache = createDrawingGuideCache(1);
    const boxes = pending.get(page.id);
    expect(boxes).toEqual([hint]);
    expect(first.soundEffectReview).toStrictEqual(page.soundEffectReview);
    const raw = record(page);
    const bytes = JSON.stringify(LibraryChapterFileSchema.parse(raw));
    cache.remember(chapterId, first, [hint]);
    expect(cache.snapshot(chapterId, [page])).toEqual({});
    cache.remember(chapterId, page, boxes ?? []);
    const snapshot = cache.snapshot(chapterId, [page]);
    expect(snapshot.drawingGuides).toEqual([
      { pageId: page.id, runId, boxes: [hint] },
    ]);
    expect(
      ChapterSnapshotSchema.parse({ ...raw, pages: [page], ...snapshot })
        .drawingGuides,
    ).toEqual(snapshot.drawingGuides);
    expect(cache.snapshot("another", [page])).toEqual({});
    expect(cache.snapshot(chapterId, [page])).toEqual(snapshot);
    expect(JSON.stringify(LibraryChapterFileSchema.parse(raw))).toBe(bytes);
    expect(JSON.parse(bytes).pages[0].soundEffectReview).not.toHaveProperty(
      "drawingHints",
    );
    expect(createDrawingGuideCache().snapshot(chapterId, [page])).toEqual({});
    const source = page.pageWorkflow;
    if (!source) throw new Error("missing workflow");
    for (const changed of [
      { width: 50 },
      { height: 70 },
      { imagePath: "changed.png" },
      { soundEffectReview: undefined },
      { pageWorkflow: undefined },
      { pageWorkflow: { ...source, runId: randomUUID() } },
      { pageWorkflow: { ...source, steps: { detect: source.steps.detect } } },
      { pageWorkflow: { ...source, steps: {} } },
    ]) {
      expect(cache.snapshot(chapterId, [{ ...page, ...changed }])).toEqual({});
    }
    cache.remember(chapterId, { ...page, id: "next" }, [hint]);
    expect(cache.snapshot(chapterId, [page])).toEqual({});
  });
  it("requires a new full-page detection and matching dimensions", async () => {
    const { page, first, blank, options, detect, manifest } = await sample();
    const pending = new Map<string, BBox[]>();
    for (const changed of [
      first,
      { ...blank, soundEffectReview: page.soundEffectReview },
      { ...blank, inpaintedImagePath: "old" },
      { ...blank, inpaintMaskPath: "masked" },
      { ...blank, pageWorkflow: page.pageWorkflow },
    ])
      expect(workflowDrawingHints(changed, plan, pending, detect)).toBe(detect);
    expect(
      workflowDrawingHints(
        blank,
        createPageWorkflowPlan(["detect"]),
        pending,
        detect,
      ),
    ).toBe(detect);
    expect(
      workflowDrawingHints(
        blank,
        { ...plan, overwrite: ["detect"] },
        pending,
        detect,
      ),
    ).toBe(detect);
    for (const changed of [{ width: 10 }, { height: 20 }]) {
      await workflowDrawingHints(
        { ...blank, ...changed },
        plan,
        pending,
        detect,
      )(options);
      expect(pending.size).toBe(0);
    }
    await workflowDrawingHints(blank, plan, pending, async () => ({
      manifest,
      manifestPath: "",
    }))(options);
    manifest.dialogueRegions = [];
    await workflowDrawingHints(blank, plan, pending, detect)(options);
    expect(pending.size).toBe(0);
  });
  it("rejects unconfirmed script, non-ordinary blocks, existing decisions and invalid dimensions", async () => {
    const { page } = await sample();
    const cache = createDrawingGuideCache();
    const review = page.soundEffectReview;
    if (!review) throw new Error("missing review");
    const skip = (other: MangaPage, boxes = [hint]) => {
      cache.remember(chapterId, other, boxes);
      expect(cache.snapshot(chapterId, [other])).toEqual({});
    };
    skip(page, []);
    skip(page, Array(5).fill(hint));
    skip({ ...page, pageWorkflow: undefined });
    skip({ ...page, soundEffectReview: undefined });
    for (const patch of [
      { textRole: "sound" as const },
      { workflowOrigin: undefined },
      { translatedText: "편집" },
      { sourceText: "abc" },
      { sourceText: "한국어" },
      { sourceText: "文字" },
    ])
      skip({ ...page, blocks: page.blocks.map((b) => ({ ...b, ...patch })) });
    for (const patch of [
      { producer: "hunyuan-regions-v1" as const },
      {
        manualRegions: [
          {
            id: "user",
            bbox: hint,
            createdAt: "",
            detectorConfidence: 1 as const,
          },
        ],
      },
      { dismissedRegionIds: ["no"] },
      { resolvedRegions: [{ regionId: "yes", blockId: "b", resolvedAt: "" }] },
      { regionOverrides: [{ regionId: "user", bbox: hint, updatedAt: "" }] },
    ])
      skip({ ...page, soundEffectReview: { ...review, ...patch } });
  });
});
