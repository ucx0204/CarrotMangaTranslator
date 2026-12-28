import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { getMainLocale, setMainLocale, tMainCommon } from "../src/main/i18n";
import type { InpaintingRuntimeProgress } from "../src/main/inpainting/inpaintingEngine";
import { ideogramWaitProgress } from "../src/main/inpainting/inpaintingEnginePool";
import { createPageWorkflowProgress } from "../src/main/jobs/pageWorkflowProgress";
import { inpaintingAssetProgress } from "../src/main/jobs/inpaintingJobEngine";
import { inpaintCreatedSoundEffectBlocks } from "../src/main/jobs/soundEffectTargetedInpainting";
import { maybeInpaintTranslatedSoundEffectBlocks } from "../src/main/jobs/soundEffectTranslationInpainting";
import { completeRegionTranslation } from "../src/main/jobs/translationRegionCompletion";
import { confirmRegionTranslation } from "../src/main/jobs/regionTranslationReview";
import { CodexImageEditError } from "../src/main/codexImageEditing";
import { unchangedSoundSelection } from "../src/main/pipeline/ideogramLetteringFrame";
import { withIdeogramLettering } from "../src/shared/ideogramLettering";
import { createPageRevision } from "../src/shared/pageRevision";
import { createWorkflowImages } from "../src/main/pageWorkflow/pageWorkflowImages";
import type { PageWorkflowRuntimeContext } from "../src/main/pageWorkflow/pageWorkflowRuntimeTypes";
import type { JobEvent } from "../src/shared/jobTypes";
import { JobEventSchema } from "../src/shared/ipcJobSchemas";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { paths, temp } from "./fixtures/environmentBackup";
import {
  makeChapter,
  makeContext,
  makePage,
} from "./inpaintingSelectionJobFixtures";
import { cover, titleText, translated } from "./ideogramTitleBands.fixture";

vi.mock("electron", async () => ({
  app: { isPackaged: false },
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const initialLocale = getMainLocale();
beforeEach(async () => {
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", paths(await temp()).logFile);
});
afterEach(() => {
  vi.unstubAllEnvs();
  setMainLocale(initialLocale);
});

const model = "ideogram-4.6-q4";
const page = makePage("page", "page.png");
const chapter = makeChapter("chapter", "work", [page]);
const settings = {
  ...resolveDefaultAppSettings({}),
  inpainting: { model, ideogramQ4LowMemory: true } as const,
};
const id = "job";
function jobContext() {
  const { jobs, decodeImage, appPaths } = makeContext(vi.fn());
  return { jobs, decodeImage, appPaths, getMainWindow: () => null };
}

function status(
  gpuStatus: InpaintingRuntimeProgress["gpuStatus"],
): InpaintingRuntimeProgress {
  return {
    progressText: "engine",
    detail: "internal log only",
    progressMode: "log-only",
    gpuStatus,
  };
}

it("ignores unrelated engines, install logs, immediate readiness and late updates after abort", () => {
  const report = vi.fn();
  const controller = new AbortController();
  const { signal } = controller;
  for (const other of ["flux-klein", "qwen-image-2.1", "lama-manga"] as const)
    expect(ideogramWaitProgress(other, signal, report)).toBeUndefined();
  expect(ideogramWaitProgress(model, signal)).toBeUndefined();
  const progress = ideogramWaitProgress("ideogram-4.6-q8", signal, report);
  progress?.({
    ...status("memory"),
    progressMode: "determinate",
    progressBytes: 300,
  });
  progress?.({ ...status(undefined), installLogLine: "memory" });
  progress?.(status("ready"));
  expect(report).not.toHaveBeenCalled();
  setMainLocale("en");
  progress?.(status("memory"));
  progress?.(status("memory"));
  controller.abort();
  progress?.(status("ready"));
  progress?.(status("inference"));
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "Waiting for GPU memory to become available.",
  );
});

const transfer = {
  progressText: "모델 다운로드 중",
  progressMode: "determinate",
  progressBytes: 47,
  progressTotalBytes: 100,
  progressPercent: 0.47,
  progressBytesPerSecond: 10,
} as const;

function simulateDownload(
  report?: (progress: InpaintingRuntimeProgress) => void,
) {
  // The raw downloader also carries non-IPC keys and diagnostics.
  const raw = {
    ...transfer,
    phase: "inpainting_downloading",
    detail: "model.bin",
  };
  report?.(raw);
  report?.({ ...status(undefined), installLogLine: "cache hit" });
  report?.({ ...status(undefined), assetsReady: true });
}

it.each([
  "ideogram-4.6-q4",
  "ideogram-4.6-q8",
  "qwen-image-2.1",
  "flux-klein",
  "lama-manga",
  "aot-inpainting",
] as const)(
  "passes %s transfers through the real workflow and resumes erasing",
  async (selected) => {
    const events: JobEvent[] = [];
    const progress = createPageWorkflowProgress(
      id,
      { pageCount: 44, stageCount: 7 },
      (event) => events.push(JobEventSchema.parse(event)),
    );
    for (let index = 0; index < 176; index++)
      progress.settled("translate", page, chapter);
    progress.begin("erase", page, chapter);
    const before = events.at(-1);
    const images = createWorkflowImages(
      {
        runId: id,
        paths: jobContext().appPaths,
        signal: new AbortController().signal,
        emit: progress.emit,
        plan: createPageWorkflowPlan(["erase"]),
        settings: { ...settings, inpainting: { model: selected } },
      } as PageWorkflowRuntimeContext,
      {
        createProductionBubbleLayoutRunner: () => ({ runPage: vi.fn() }),
        acquireCodexInpaintingEngine: vi.fn(),
        acquireInpaintingEngine: async ({ onProgress }) => {
          simulateDownload(onProgress);
          throw new Error("fixture stops");
        },
      },
    );
    await expect(images.erase(page)).rejects.toThrow("fixture stops");
    expect(events).toHaveLength(179);
    expect(events.at(-2)).toMatchObject({
      ...transfer,
      phase: "model_downloading",
      progressCurrent: 176,
      progressTotal: 308,
    });
    expect(events.at(-2)?.detail).toBeUndefined();
    expect(events.at(-1)).toEqual(before);
  },
);

it("resumes the actual standalone page and ignores late transfers after cancellation", () => {
  const context = jobContext();
  const abortController = new AbortController();
  const running = {
    id,
    kind: "inpainting",
    status: "running",
    phase: "inpainting_running",
    progressCurrent: 5,
    progressTotal: 44,
    pageTotal: 44,
    pageIndex: 6,
    progressText: "원문 지우는 중",
  } as const;
  context.jobs.start({
    id,
    kind: "inpainting",
    abortController,
    lastEvent: running,
  });
  const events: JobEvent[] = [];
  const progress = inpaintingAssetProgress({
    context,
    id,
    model,
    pageCount: 44,
    signal: abortController.signal,
    emit: (event) => {
      events.push(JobEventSchema.parse(event));
      context.jobs.updateLastEvent(id, event);
    },
  });
  simulateDownload(progress);
  progress?.(transfer);
  progress?.(undefined);
  abortController.abort();
  simulateDownload(progress);
  expect(events).toHaveLength(4);
  expect(events[0]).toMatchObject({
    ...transfer,
    phase: "model_downloading",
    pageIndex: 6,
  });
  expect(events[1]).toEqual(running);
  expect(events[3]).toEqual(running);
  context.jobs.clearIfCurrent(id);
});

it.each([false, true])(
  "keeps the outer workflow stage, page name and aggregate count (wait %s)",
  async (wait) => {
    const events: JobEvent[] = [];
    const context = jobContext();
    const progress = createPageWorkflowProgress(
      id,
      { pageCount: 3, stageCount: 2 },
      (event) => events.push(JobEventSchema.parse(event)),
    );
    progress.settled("translate", page, chapter);
    progress.begin("erase", page, chapter);
    const before = events[1];
    const images = createWorkflowImages(
      {
        runId: id,
        paths: context.appPaths,
        signal: new AbortController().signal,
        emit: progress.emit,
        plan: createPageWorkflowPlan(["erase"]),
        settings,
      } as PageWorkflowRuntimeContext,
      {
        createProductionBubbleLayoutRunner: () => ({ runPage: vi.fn() }),
        acquireCodexInpaintingEngine: vi.fn(),
        acquireInpaintingEngine: async ({ onProgress }) => {
          if (wait) onProgress?.(status("telemetry"));
          onProgress?.(status("ready"));
          throw new Error("fixture stops before native editing");
        },
      },
    );
    await expect(images.erase(page)).rejects.toThrow("fixture stops");
    expect(before).toMatchObject({
      id,
      progressCurrent: 1,
      progressTotal: 6,
      phase: "model_requesting",
      progressText: expect.stringContaining(page.name),
    });
    expect(events.slice(2)).toEqual(
      wait
        ? [
            { ...before, detail: tMainCommon("ideogram.waiting.telemetry") },
            before,
          ]
        : [],
    );
  },
);

it.each([false, true])(
  "keeps sound-effect counts and pending warnings through downloads (wait %s)",
  async (wait) => {
    const events: JobEvent[] = [];
    const context = jobContext();
    const state = {
      createdBlocksByPage: [{ pageId: page.id, blockIds: [page.blocks[0].id] }],
      warnings: ["prior warning"],
    };
    await maybeInpaintTranslatedSoundEffectBlocks({
      id,
      context,
      state,
      pageTotal: 3,
      abortController: new AbortController(),
      request: {
        chapterId: chapter.id,
        targets: [],
        inpaintAfterTranslation: true,
      },
      emit: (event) => events.push(JobEventSchema.parse(event)),
      inpaintCreatedBlocks: (chapterId, blocks, decode, signal, _, report) =>
        inpaintCreatedSoundEffectBlocks(
          chapterId,
          blocks,
          decode,
          signal,
          {
            getAppPaths: () => context.appPaths,
            getAppSettings: async () => settings,
            acquireEngine: async ({ onProgress }) => {
              simulateDownload(onProgress);
              if (wait) onProgress?.(status("inference"));
              onProgress?.(status("ready"));
              throw new Error("GPU unavailable");
            },
            openChapter: async () => chapter,
            inpaintPage: vi.fn(),
            updatePages: vi.fn(),
            createBubbleLayoutRunner: () => ({ runPage: vi.fn() }),
          },
          report,
        ),
    });
    const running = events[0];
    expect(running).toMatchObject({
      id,
      kind: "sound-effect-translation",
      progressCurrent: 3,
      progressTotal: 3,
      pageTotal: 3,
      phase: "inpainting_running",
    });
    expect(events[1]).toMatchObject({
      ...running,
      ...transfer,
      phase: "model_downloading",
    });
    expect(events[2]).toEqual(running);
    expect(events.slice(3)).toEqual(
      wait
        ? [
            { ...running, detail: tMainCommon("ideogram.waiting.inference") },
            running,
          ]
        : [],
    );
    expect(state.warnings).toEqual([
      "prior warning",
      expect.stringContaining("GPU unavailable"),
    ]);
  },
);

type RegionInput = Parameters<typeof completeRegionTranslation>[0];

// Keep production region preparation, masking, crop composition and commit
// ordering. Simulate the native model's GPU signals inside its edit call.
async function regionFixture(wait: boolean, download = false) {
  const directory = await temp();
  const cropRect = { x: 20, y: 20, w: 60, h: 60 };
  const source = new PNG({ width: page.width, height: page.height });
  source.data.fill(255);
  for (let y = 38; y < 62; y++)
    for (let x = 42; x < 58; x++)
      source.data.set([20, 20, 20, 255], (y * source.width + x) * 4);
  const crop = new PNG({ width: cropRect.w, height: cropRect.h });
  PNG.bitblt(
    source,
    crop,
    cropRect.x,
    cropRect.y,
    crop.width,
    crop.height,
    0,
    0,
  );
  const imagePath = join(directory, "page.png");
  const cropPage = {
    ...page,
    imagePath: join(directory, "crop.png"),
    width: crop.width,
    height: crop.height,
    blocks: [],
  };
  await writeFile(imagePath, PNG.sync.write(source));
  await writeFile(cropPage.imagePath, PNG.sync.write(crop));
  const block = { ...page.blocks[0], bbox: { x: 200, y: 200, w: 600, h: 600 } };
  const release = vi.fn(async () => {});
  const artworkDependencies: RegionInput["artworkDependencies"] = {
    getAppPaths: () => paths(directory),
    getAppSettings: async () => settings,
    createBubbleLayoutRunner: () => ({
      runPage: async () => ({ patches: [] }),
    }),
    acquireInpaintingEngine: async ({
      onProgress,
      signal,
      model: selected,
      ideogramQ4LowMemory,
    }) => {
      expect(selected).toBe(model);
      expect(ideogramQ4LowMemory).toBe(true);
      return {
        release,
        engine: {
          model,
          backend: "fixture",
          runtimePath: directory,
          runRootDir: directory,
          dispose: async () => {},
          async inpaint(bitmap, _width, _height, mask) {
            if (download) simulateDownload(onProgress);
            if (wait) onProgress?.(status("memory"));
            onProgress?.(status("ready"));
            signal?.throwIfAborted();
            for (let i = 0; i < mask.length; i++)
              if (mask[i]) bitmap.set([100, 60, 20, 255], i * 4);
          },
        },
      };
    },
  };
  const appendBlocks = vi.fn<RegionInput["appendBlocks"]>(async () => chapter);
  const input = {
    directory,
    artworkDependencies,
    appendBlocks,
    cropPage,
    cropRect,
    page: { ...page, imagePath },
    result: { pages: [{ ...cropPage, blocks: [block] }], warnings: [] },
    request: {
      chapterId: chapter.id,
      pageId: page.id,
      eraseOriginal: true,
      bbox: { x: 200, y: 200, w: 600, h: 600 },
    },
  };
  return { input, release };
}

const lettering = {
  variant: "ideogram-4.6-q8",
  seed: 42,
  guideStyle: "current",
} as const;

it.each([
  "plate",
  "ordinary",
  "stale-width",
  "stale-height",
  "narrow",
  "adjusted",
  "pixels",
] as const)(
  "offers a full detected title plate only before confirmation (%s)",
  async (mode) => {
    const { input, release } = await regionFixture(false);
    const crop = cover();
    if (mode === "ordinary") crop.data.fill(255);
    await writeFile(input.cropPage.imagePath, PNG.sync.write(crop));
    const width = crop.width + Number(mode === "stale-width");
    const height = crop.height + Number(mode === "stale-height");
    const before = { x: 20, y: 36, w: mode === "narrow" ? 687 : 931, h: 920 };
    const frame = { x: 0, y: 0, w: 1000, h: 1000 };
    const chosen = { x: 27, y: 28, w: 890, h: 900 };
    const full = mode === "plate" || mode === "adjusted";
    const textReviewSessionId = crypto.randomUUID();
    const result = await completeRegionTranslation({
      ...input,
      id,
      context: jobContext(),
      signal: new AbortController().signal,
      cropPage: { ...input.cropPage, width, height },
      cropRect: { x: 0, y: 0, w: width, h: height },
      page: { ...input.page, width, height },
      result: {
        ...input.result,
        pages: [
          {
            ...input.result.pages[0],
            width,
            height,
            blocks: [
              {
                ...input.result.pages[0].blocks[0],
                sourceText: titleText,
                translatedText: translated,
                bbox: before,
                bboxSpace: mode === "pixels" ? "pixels" : "normalized_1000",
                sourceDirection: "horizontal",
              },
            ],
          },
        ],
      },
      request: {
        ...input.request,
        bbox: frame,
        eraseOriginal: false,
        ideogramLettering: lettering,
        textReviewSessionId,
      },
      emit({ regionTextReview }) {
        if (!regionTextReview) return;
        const r = regionTextReview.regions[0];
        expect(r.sourceBbox).toEqual(full ? frame : before);
        confirmRegionTranslation({
          jobId: id,
          sessionId: textReviewSessionId,
          translations: [
            {
              regionId: r.id,
              text: translated,
              sourceBbox: mode === "adjusted" ? chosen : r.sourceBbox,
            },
          ],
        });
      },
      letteringSession: (_signal, run) =>
        run(async ({ page }) => {
          expect(page.blocks[0].bbox).toEqual(
            mode === "adjusted" ? chosen : full ? frame : before,
          );
          return page;
        }),
    });
    expect(result.status).toBe("completed");
    expect(release).not.toHaveBeenCalled();
    expect(input.appendBlocks).toHaveBeenCalledOnce();
  },
);

it("uses reviewed region masks for local erasure and commits one generated layer at the source revision", async () => {
  const { input, release } = await regionFixture(false);
  const events: JobEvent[] = [];
  const textReviewSessionId = crypto.randomUUID();
  const mask = new PNG({ width: 100, height: 100 });
  mask.data.fill(255);
  mask.data.set([0, 0, 0, 255], (50 * 100 + 50) * 4);
  const maskDataUrl =
    "data:image/png;base64," + PNG.sync.write(mask).toString("base64");
  const result = await completeRegionTranslation({
    ...input,
    id,
    context: jobContext(),
    signal: new AbortController().signal,
    request: {
      ...input.request,
      textReviewSessionId,
      ideogramLettering: lettering,
    },
    emit(event) {
      events.push(event);
      if (!event.regionTextReview) return;
      expect(release).not.toHaveBeenCalled();
      confirmRegionTranslation({
        jobId: id,
        sessionId: textReviewSessionId,
        translations: [
          {
            regionId: event.regionTextReview.regions[0].id,
            text: "째릿",
            styleGroupId: "sample",
          },
        ],
        protection: { strokes: [], maskDataUrl },
      });
    },
    letteringSession: (_signal, run) =>
      run(async (edit) => {
        expect(release).toHaveBeenCalledOnce();
        expect(events[1]).toMatchObject({
          phase: "inpainting_running",
          status: "running",
        });
        expect(events[1].regionTextReview).toBeUndefined();
        expect(input.appendBlocks).not.toHaveBeenCalled();
        expect(edit.ideogramLettering).toEqual(lettering);
        expect(edit.reviewedReading?.editProtection?.maskDataUrl).toBe(
          maskDataUrl,
        );
        expect(edit.reviewedReading?.regions[0].styleGroupId).toBe("sample");
        expect(edit.page.imagePath).toBe(input.page.imagePath);
        const clean = PNG.sync.read(
          await readFile(edit.page.inpaintedImagePath ?? ""),
        );
        expect([clean.width, clean.height]).toEqual([100, 100]);
        const block = edit.page.blocks[0];
        expect(block).toMatchObject({
          textRole: "sound",
          translatedText: "째릿",
          autoFitText: true,
        });
        expect(unchangedSoundSelection(edit.fullPage, block)).toBe(true);
        edit.onGpuWait?.("waiting");
        edit.onPreparation?.({
          phase: "downloading",
          progressBytes: 50,
          progressTotalBytes: 100,
          progressPercent: 0.5,
        });
        edit.progress({ stage: "images", step: "sfx", part: 1, parts: 1 });
        return {
          ...edit.page,
          blocks: [withIdeogramLettering(block, maskDataUrl)],
        };
      }),
  });
  expect(result.status).toBe("completed");
  expect(input.appendBlocks).toHaveBeenCalledOnce();
  const [, , blocks, patch] = input.appendBlocks.mock.calls[0];
  expect(blocks[0]).toMatchObject({
    bbox: { x: 320, y: 320, w: 360, h: 360 },
    generatedLettering: { translatedText: "째릿", dataUrl: maskDataUrl },
  });
  expect(patch?.expectedRevision).toBe(createPageRevision(input.page));
  const image = PNG.sync.read(
    await readFile(patch?.image?.inpaintedImagePath ?? ""),
  );
  const pixel = (x: number) => [
    ...image.data.subarray((50 * 100 + x) * 4, (50 * 100 + x + 1) * 4),
  ];
  expect(pixel(50)).toEqual([20, 20, 20, 255]);
  expect(pixel(54)).toEqual([20, 60, 100, 255]);
  expect(events).toContainEqual(
    expect.objectContaining({
      kind: "gemma-analysis",
      phase: "model_downloading",
      progressBytes: 50,
      progressTotalBytes: 100,
    }),
  );
  expect(events.at(-1)?.status).toBe("completed");
});

it("reviews editable text before starting the ordinary eraser and maps added boxes once", async () => {
  const { input, release } = await regionFixture(false);
  const sessionId = crypto.randomUUID();
  const events: JobEvent[] = [];
  const result = await completeRegionTranslation({
    ...input,
    id,
    context: jobContext(),
    signal: new AbortController().signal,
    request: { ...input.request, textReviewSessionId: sessionId },
    emit(event) {
      events.push(event);
      if (!event.regionTextReview) return;
      expect(release).not.toHaveBeenCalled();
      expect(input.appendBlocks).not.toHaveBeenCalled();
      const original = event.regionTextReview.regions[0];
      expect(original.sourceBbox).toEqual({ x: 320, y: 320, w: 360, h: 360 });
      confirmRegionTranslation({
        jobId: id,
        sessionId,
        translations: [
          {
            regionId: original.id,
            text: "고친 번역",
            sourceBbox: { x: 320, y: 290, w: 360, h: 420 },
          },
          {
            regionId: crypto.randomUUID(),
            parentRegionId: original.id,
            text: "바깥에도 추가",
            sourceBbox: { x: 820, y: 30, w: 140, h: 130 },
          },
        ],
      });
    },
  });
  expect(events.filter((e) => e.regionTextReview)).toHaveLength(1);
  expect(events.map((event) => event.phase)).toEqual([
    "model_requesting",
    "inpainting_running",
    "done",
  ]);
  expect(release).toHaveBeenCalledOnce();
  expect(result.status).toBe("completed");
  const [, , written] = input.appendBlocks.mock.calls[0];
  expect(written).toMatchObject([
    { translatedText: "고친 번역", bbox: { x: 320, y: 290, w: 360, h: 420 } },
    {
      translatedText: "바깥에도 추가",
      bbox: { x: 820, y: 30, w: 140, h: 130 },
    },
  ]);
  expect(written[0].generatedLettering).toBeUndefined();
});

it("discards provisional text and never erases when a review is cancelled", async () => {
  const { input, release } = await regionFixture(false);
  const controller = new AbortController();
  await expect(
    completeRegionTranslation({
      ...input,
      id,
      context: jobContext(),
      signal: controller.signal,
      request: { ...input.request, textReviewSessionId: crypto.randomUUID() },
      emit(event) {
        if (event.regionTextReview) controller.abort();
      },
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(release).not.toHaveBeenCalled();
  expect(input.appendBlocks).not.toHaveBeenCalled();
});

it.each(["partial", "abort", "blocked", "unreviewed", "storage"] as const)(
  "keeps region approval and cancellation atomic on %s",
  async (mode) => {
    const { input, release } = await regionFixture(false);
    const controller = new AbortController();
    const textReviewSessionId = crypto.randomUUID();
    if (mode === "blocked")
      input.result.pages[0].blocks[0].imageGenerationBlocked = "sexual";
    const run = completeRegionTranslation({
      ...input,
      id,
      context: jobContext(),
      signal: controller.signal,
      request: {
        ...input.request,
        eraseOriginal: false,
        textReviewSessionId:
          mode === "unreviewed" ? undefined : textReviewSessionId,
        ideogramLettering: lettering,
      },
      emit({ regionTextReview }) {
        if (!regionTextReview) return;
        confirmRegionTranslation({
          jobId: id,
          sessionId: textReviewSessionId,
          translations: [
            { regionId: regionTextReview.regions[0].id, text: "쿵" },
          ],
        });
      },
      letteringSession: (_signal, generate) =>
        generate(async ({ page }) => {
          expect(page.inpaintedImagePath).toBeUndefined();
          if (mode === "abort") controller.abort();
          if (mode === "storage") throw new Error("storage");
          throw new CodexImageEditError(page, new Error("generation failed"));
        }),
    });
    if (mode === "partial") {
      expect(await run).toMatchObject({
        status: "partial",
        warnings: ["generation failed"],
      });
      expect(input.appendBlocks.mock.calls[0][2][0].translatedText).toBe("쿵");
    } else {
      if (mode === "abort")
        await expect(run).rejects.toMatchObject({ name: "AbortError" });
      else if (mode === "storage") await expect(run).rejects.toThrow("storage");
      else if (mode === "unreviewed") await expect(run).rejects.toThrow("확인");
      else await expect(run).rejects.toThrow("제외");
      expect(input.appendBlocks).not.toHaveBeenCalled();
    }
    expect(release).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "never replays a completed region checkpoint, review or timer (wait %s)",
  async (wait) => {
    const context = jobContext();
    const abortController = new AbortController();
    const counts = {
      id,
      regionRequestId: "66666666-6666-4666-8666-666666666666",
      progressCurrent: 2,
      progressTotal: 4,
      pageIndex: 1,
      pageTotal: 1,
      attempt: 2,
      attemptTotal: 3,
    };
    const lastEvent: JobEvent = {
      ...counts,
      kind: "gemma-analysis",
      status: "running",
      phase: "page_done",
      progressText: "done",
      detail: "old",
      pageElapsedMs: 75,
      notification: { variant: "info", message: "already sent" },
    };
    context.jobs.start({
      id,
      kind: lastEvent.kind,
      abortController,
      lastEvent,
    });
    const events: JobEvent[] = [];
    const { input, release } = await regionFixture(wait, true);
    await completeRegionTranslation({
      ...input,
      context,
      id,
      signal: abortController.signal,
      emit: (event) => {
        events.push(JobEventSchema.parse(event));
        context.jobs.updateLastEvent(id, event);
      },
    });
    expect(release).toHaveBeenCalledOnce();
    expect(input.appendBlocks).toHaveBeenCalledOnce();
    const path = input.appendBlocks.mock.calls[0][3]?.image?.inpaintedImagePath;
    if (!path) throw new Error("Missing committed region background");
    const result = PNG.sync.read(await readFile(path));
    const center = (50 * result.width + 50) * 4;
    expect([...result.data.subarray(center, center + 4)]).toEqual([
      20, 60, 100, 255,
    ]);
    expect([...result.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
    expect(events.at(-1)).toMatchObject({
      id,
      phase: "done",
      status: "completed",
    });
    expect(events[0]).toMatchObject({
      ...counts,
      ...transfer,
      phase: "model_downloading",
    });
    expect(events[0]).not.toHaveProperty("notification");
    expect(events[1]?.detail).toBeUndefined();
    expect(events.slice(2, -1).map((event) => event.detail)).toEqual(
      wait ? [tMainCommon("ideogram.waiting.memory"), undefined] : [],
    );
    for (const event of events.slice(1, -1)) {
      expect(event).toMatchObject({
        ...counts,
        kind: lastEvent.kind,
        phase: "inpainting_running",
        status: "running",
      });
      expect(event).not.toHaveProperty("notification");
      expect(event).not.toHaveProperty("pageElapsedMs");
    }
    context.jobs.clearIfCurrent(id);
  },
);

it("does not commit the region or resume progress after cancellation during a GPU wait", async () => {
  const controller = new AbortController();
  const { input, release } = await regionFixture(true);
  const emit = vi.fn(() => controller.abort());
  await expect(
    completeRegionTranslation({
      ...input,
      context: jobContext(),
      id,
      signal: controller.signal,
      emit,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(release).toHaveBeenCalledOnce();
  expect(input.appendBlocks).not.toHaveBeenCalled();
  expect(emit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      phase: "inpainting_running",
      detail: tMainCommon("ideogram.waiting.memory"),
      pageIndex: 1,
      pageTotal: 1,
    }),
  );
});
