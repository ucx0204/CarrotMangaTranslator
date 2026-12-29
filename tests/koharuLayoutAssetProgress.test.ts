import { afterEach, expect, it, vi } from "vitest";
import type { TranslationOptions } from "../src/main/appSettings";
import { ensureKoharuLayoutAssets } from "../src/main/bubbleLayout/assets";
import * as detector from "../src/main/bubbleLayout/detector";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";
import * as runtime from "../src/main/simplePageRuntime";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
import type { WorkflowLayoutDetections } from "../src/main/bubbleLayout/workflowLayoutDetections";
import { createWorkflowImages } from "../src/main/pageWorkflow/pageWorkflowImages";
import type { PageWorkflowRuntimeContext } from "../src/main/pageWorkflow/pageWorkflowRuntimeTypes";
import { resolveDefaultAppSettings } from "../src/main/settings/appSettingsDefaults";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
} from "./helpers/wholePagePipelineHarness";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupPipelineTempDirs();
});

const transfer = {
  progressText: "KoharuLayout",
  progressMode: "determinate",
  progressBytes: 25,
  progressTotalBytes: 100,
  progressPercent: 0.25,
  progressBytesPerSecond: 10,
} as const;

it("carries the Hayai page cache through the detector adapter and prepares that page only once for erase and layout", async () => {
  const page = { ...makePage(), inpaintedImagePath: "clean.png" };
  const chapter = makeChapter(page);
  const dataRoot = basePipelineOptions([page], []).runPaths.runDir;
  const signal = new AbortController().signal;
  const plan = createPageWorkflowPlan(["detect", "erase", "layout"]);
  plan.erasureEngine = "local";
  plan.bubbleLayout = true;
  const settings = resolveDefaultAppSettings();
  settings.inpainting = { ...settings.inpainting, model: "ideogram-4.6-q4" };
  const context = { plan, settings, signal, paths: { dataRoot } };
  vi.spyOn(downloads, "ensureRemoteFile").mockResolvedValue("fixture.onnx");
  const infer = vi.spyOn(detector, "detectKoharuPageLayout").mockResolvedValue({
    imageWidth: page.width,
    imageHeight: page.height,
    detections: [],
  });
  let consumer: WorkflowLayoutDetections | undefined;
  const preparePages = vi.fn(async () => {});
  const runPage = vi.fn(async () => ({ patches: [] }));
  const images = createWorkflowImages(context as PageWorkflowRuntimeContext, {
    acquireInpaintingEngine: vi.fn(),
    acquireCodexInpaintingEngine: vi.fn(),
    createProductionBubbleLayoutRunner: ({ layoutPass }) => {
      consumer = layoutPass?.consume;
      return { preparePages, runPage };
    },
  });
  try {
    await images.prepareStage("detect", chapter, [page.id]);
    await images.prepareRegions?.({
      workingDir: dataRoot,
      outputDir: dataRoot,
      ocrPipeline: "hayai",
      sourceLanguage: "ja",
      imagePath: page.imagePath,
      abortSignal: signal,
    } as TranslationOptions);
    expect(consumer).toBeDefined();
    const original = infer.mock.calls[0][0];
    expect(original.imagePath).toBe(page.imagePath);
    expect(original.layoutPass?.capture).toBe(consumer);
    await images.prepareStage("erase", chapter, [page.id]);
    await images.prepareStage("layout", chapter, [page.id]);
    await images.layout(page);
    expect(infer).toHaveBeenCalledOnce();
    expect(preparePages).toHaveBeenCalledExactlyOnceWith(
      [page],
      signal,
      expect.any(Function),
    );
    expect(runPage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        imagePath: page.inpaintedImagePath,
        targetBlockIds: [page.blocks[0].id],
      }),
    );
  } finally {
    await images.dispose();
  }
});

it.each(["hayai", "hunyuan"] as const)(
  "restores %s preparation between real asset transfers and detection",
  async (ocrPipeline) => {
    const outputDir = basePipelineOptions([], []).runPaths.runDir;
    const onProgress = vi.fn();
    const abortSignal = new AbortController().signal;
    const decode = vi
      .spyOn(runtime, "decodeOriginalThroughRuntime")
      .mockResolvedValue(null);
    const input = {
      workingDir: outputDir,
      outputDir,
      ocrPipeline,
      imagePath: "fixture.png",
      imageWidth: 110,
      imageHeight: 140,
    } as TranslationOptions;
    vi.spyOn(downloads, "ensureRemoteFile").mockImplementation(
      async (options) => {
        expect(options.signal).toBe(abortSignal);
        options.onProgress?.(transfer);
        return "fixture.onnx";
      },
    );
    vi.spyOn(detector, "detectKoharuPageLayout").mockImplementation(
      async (options) => {
        expect(onProgress.mock.calls.at(-1)).toEqual(onProgress.mock.calls[0]);
        await options.decodeFallback?.("fixture.png");
        expect(decode).toHaveBeenCalledWith("fixture.png", abortSignal);
        options.onAssetProgress?.({ ...transfer, progressText: "CUDA" });
        options.onAssetProgress?.(undefined);
        return { imageWidth: 110, imageHeight: 140, detections: [] };
      },
    );
    await prepareHayaiRegions({ ...input, abortSignal, onProgress });
    const events = onProgress.mock.calls.map(([e]) => e);
    expect(events.map((e) => e.phase)).toEqual([
      "ocr_preparing",
      "ocr_downloading",
      "ocr_preparing",
      "ocr_downloading",
      "ocr_preparing",
      "ocr_running",
    ]);
    expect(events[1]).toMatchObject(transfer);
    expect(events[3]).toMatchObject({ ...transfer, progressText: "CUDA" });
    expect(events[4]).toEqual(events[0]);
    expect(events[4].progressBytes).toBeUndefined();
  },
);

it("does not take the page progress bar for cache hits and preserves direct download callbacks", async () => {
  const onAssetProgress = vi.fn();
  const onProgress = vi.fn();
  const cached = {
    progressText: "KoharuLayout",
    progressMode: "log-only",
  } as const;
  vi.spyOn(downloads, "ensureRemoteFile").mockImplementation(
    async (options) => {
      options.onProgress?.(cached);
      return "fixture.onnx";
    },
  );
  await ensureKoharuLayoutAssets({ dataRoot: "fixture", onAssetProgress });
  expect(onAssetProgress).not.toHaveBeenCalled();
  await ensureKoharuLayoutAssets({ dataRoot: "fixture", onProgress });
  expect(onProgress).toHaveBeenCalledWith(cached);
});

it("releases progress on installation failure while preserving the cause", async () => {
  const onAssetProgress = vi.fn();
  const error = new Error("installation failed");
  vi.spyOn(downloads, "ensureRemoteFile").mockImplementation(
    async (options) => {
      options.onProgress?.(transfer);
      throw error;
    },
  );
  await expect(
    ensureKoharuLayoutAssets({ dataRoot: "fixture", onAssetProgress }),
  ).rejects.toBe(error);
  expect(onAssetProgress.mock.calls).toEqual([[transfer], [undefined]]);
});

it("does not overwrite cancellation with a late transfer or a preparing event", async () => {
  const onAssetProgress = vi.fn();
  const controller = new AbortController();
  const options = {
    dataRoot: "fixture",
    onAssetProgress,
    signal: controller.signal,
  };
  const load = vi
    .spyOn(downloads, "ensureRemoteFile")
    .mockImplementation(async (request) => {
      request.onProgress?.(transfer);
      controller.abort();
      request.onProgress?.(transfer);
      return "fixture.onnx";
    });
  await expect(ensureKoharuLayoutAssets(options)).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(ensureKoharuLayoutAssets(options)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(load).toHaveBeenCalledOnce();
  expect(onAssetProgress.mock.calls).toEqual([[transfer]]);
});
