import { afterEach, expect, it, vi } from "vitest";
import type { TranslationOptions } from "../src/main/appSettings";
import { ensureKoharuLayoutAssets } from "../src/main/bubbleLayout/assets";
import * as detector from "../src/main/bubbleLayout/detector";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";
import * as runtime from "../src/main/simplePageRuntime";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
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
