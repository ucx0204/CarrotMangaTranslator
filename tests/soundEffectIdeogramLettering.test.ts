import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import {
  CodexImageEditError,
  CodexImageRedactionOverlapError,
  translatedPageReading,
} from "../src/main/codexImageEditing";
import { withApprovedImageRedactions } from "../src/main/imageRedactionContext";
import { runIdeogramLetteringPreview } from "../src/main/jobs/ideogramLetteringJob";
import {
  editTranslatedPageWithIdeogram,
  withSoundEffectIdeogramSession,
} from "../src/main/jobs/soundEffectIdeogramLettering";
import { editSoundEffectImages } from "../src/main/jobs/soundEffectImageEditing";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { ImageCheckpointError } from "../src/main/pipeline/imageJobFailure";
import { getActiveGeneratedLettering } from "../src/shared/generatedLettering";
import { withIdeogramLettering } from "../src/shared/ideogramLettering";
import type { MangaPage } from "../src/shared/libraryTypes";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { paths } from "./fixtures/environmentBackup";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  app: { isPackaged: false, getLocale: () => "ko" },
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));
vi.mock(import("../src/main/logger"), async (load) => ({
  ...(await load()),
  logError: vi.fn(),
}));

type Edit = Parameters<typeof editTranslatedPageWithIdeogram>[0];
type Runtime = NonNullable<
  Parameters<typeof editTranslatedPageWithIdeogram>[1]
>;
type Worker = NonNullable<Parameters<typeof runIdeogramLetteringPreview>[1]>;

function sample(transparent = false) {
  const bitmap = new PNG({ width: 288, height: 288 });
  if (!transparent) bitmap.data.fill(255);
  for (let y = 32; y < 255; y++) {
    if (y % 50 > 31) continue;
    for (let x = 34; x < 255; x++)
      bitmap.data.set([8, 8, 8, 255], (288 * y + x) * 4);
  }
  return bitmap;
}

function stubWorker() {
  const edit = vi.fn(async ({ refs }: IdeogramEdit) => refs[0]);
  const release = vi.fn(async () => {});
  const close = vi.fn();
  const render = vi.fn(
    async ({ translatedText }: MangaPage["blocks"][number]) => ({
      text: translatedText,
      template: PNG.sync.read(PNG.sync.write(sample(true))),
    }),
  );
  const openRenderer = vi.fn(async () => ({ close, render }));
  const readCrops = vi.fn(
    async (_page: MangaPage, blocks: MangaPage["blocks"]) =>
      blocks.map(() => Buffer.from(PNG.sync.write(sample()))),
  );
  const worker = {
    backend: vi.fn<Worker["backend"]>(async () => "cuda"),
    releaseIdle: vi.fn(async () => true),
    acquire: vi.fn<Worker["acquire"]>(async ({ onProgress }) => {
      onProgress?.({
        progressMode: "determinate",
        progressText: "private",
        progressBytes: 125,
        progressTotalBytes: 500,
        progressPercent: 0.25,
      });
      for (const gpuStatus of ["memory", "memory", "ready"] as const)
        onProgress?.({
          gpuStatus,
          progressMode: "log-only",
          progressText: "private",
        });
      return {
        engine: { modelPath: "", runtimePath: "", runRootDir: "", edit },
        release,
      };
    }),
    prepare: vi.fn<Worker["prepare"]>((page, request, signal, options) =>
      prepareIdeogramLetteringPreview(page, request, signal, {
        ...options,
        readCrops,
        openRenderer,
      }),
    ),
  };
  return { worker, edit, release, close, readCrops, render, openRenderer };
}

function fixture() {
  const controller = new AbortController();
  const blocks = ["쿵", "쾅"].map((translatedText, index) => ({
    ...makeBlock(),
    bbox: { x: index * 500, y: 0, w: 288, h: 288 },
    id: "sfx-" + index,
    textRole: "sound" as const,
    sourceText: "ドン",
    translatedText,
    fontFamily: "nanum-gothic",
  }));
  const page: MangaPage = {
    ...makePage(),
    height: 1000,
    inpaintedImagePath: "already-erased.png",
    inpaintMaskPath: "saved-mask.png",
    blocks,
  };
  const reading = translatedPageReading(page, "image");
  const protectedBlock = {
    ...makeBlock(),
    id: "other",
    imageGenerationBlocked: "sexual" as const,
  };
  const progress = vi.fn();
  const save = vi.fn(async (_page: MangaPage) => {});
  const input: Edit = {
    page,
    fullPage: { ...page, blocks: [...blocks, protectedBlock] },
    chapterId: "chapter",
    signal: controller.signal,
    reviewedReading: reading,
    ideogramLettering: {
      variant: "ideogram-4.6-q4",
      seed: 53,
      q4LowMemory: true,
      guideStyle: "current",
    },
    progress,
    onCheckpoint: save,
    decode: vi.fn(),
    directory: tmpdir(),
    output: "image",
    eraseOriginal: false,
  };
  const stubs = stubWorker();
  const settings = resolveDefaultAppSettings({}, null);
  settings.inpainting = { ...settings.inpainting, fluxBackend: "cuda-native" };
  const runtime = {
    paths: () => paths(tmpdir()),
    settings: vi.fn(async () => settings),
    generate: vi.fn<Runtime["generate"]>((job) =>
      runIdeogramLetteringPreview(job, stubs.worker),
    ),
  };
  const run = () => editTranslatedPageWithIdeogram(input, runtime);
  return {
    ...stubs,
    run,
    input,
    runtime,
    page,
    reading,
    save,
    controller,
    progress,
  };
}

it("validates approval, page identity, selection, and text before opening a model", async () => {
  const f = fixture();
  f.input.reviewedReading = undefined;
  await expect(f.run()).rejects.toThrow("검토");
  f.input.reviewedReading = f.reading;
  f.input.ideogramLettering.seed = -1;
  await expect(f.run()).rejects.toThrow("버전");
  f.input.ideogramLettering.seed = 53;
  f.input.fullPage.id = "wrong";
  await expect(f.run()).rejects.toThrow("페이지");
  f.input.fullPage.id = f.page.id;
  f.input.page = { ...f.page, blocks: [f.page.blocks[0]] };
  await expect(f.run()).rejects.toThrow("일치");
  f.input.page = f.page;
  f.reading.regions[0].translatedText = "바뀜";
  await expect(f.run()).rejects.toThrow("일치");
  expect(f.runtime.generate).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
});

it("honors redaction overlap without opening a renderer", async () => {
  const f = fixture();
  await expect(
    withApprovedImageRedactions(
      [
        {
          ...f.page,
          fingerprint: "fixture",
          strokes: [{ shape: "square", size: 5, points: [{ x: 10, y: 10 }] }],
        },
      ],
      f.run,
    ),
  ).rejects.toBeInstanceOf(CodexImageRedactionOverlapError);
  expect(f.runtime.generate).not.toHaveBeenCalled();
  expect(f.worker.prepare).not.toHaveBeenCalled();
  expect(f.runtime.settings).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
});

it("runs the editor pipeline once for the whole page and checkpoints only successful layers in order", async () => {
  const f = fixture();
  const onGpuWait = vi.fn();
  const preparation = vi.fn();
  f.input.onGpuWait = onGpuWait;
  f.input.onPreparation = preparation;
  const polygons = [
    [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 50 },
    ],
  ];
  f.reading.regions[0].occlusionPolygons = polygons;
  const original = structuredClone(f.input.fullPage);
  const edited = await f.run();
  const [job] = f.runtime.generate.mock.calls[0];
  expect(job.request).toMatchObject({
    ...f.input.ideogramLettering,
    target: createPageJobTargetSnapshot("chapter", original),
    blockIds: ["sfx-0", "sfx-1"],
  });
  expect(job.signal).toBe(f.controller.signal);
  expect(f.readCrops).toHaveBeenCalledWith(original, f.page.blocks, f.reading);
  expect(f.worker.acquire).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ variant: "q4", ideogramQ4LowMemory: true }),
  );
  expect(onGpuWait.mock.calls).toEqual([[expect.any(String)], [undefined]]);
  expect(preparation.mock.calls).toEqual([
    [{ phase: "preparing" }],
    [
      {
        phase: "downloading",
        progressBytes: 125,
        progressTotalBytes: 500,
        progressPercent: 0.25,
      },
    ],
  ]);
  expect(f.edit.mock.calls.map(([call]) => call.seed)).toEqual([53, 53]);
  expect(f.save).toHaveBeenCalledTimes(2);
  const first = f.save.mock.calls[0][0];
  expect(first.blocks[0].generatedLettering?.occlusionPolygons).toEqual(
    polygons,
  );
  expect(first.blocks[1].generatedLettering).toBeUndefined();
  expect(f.save.mock.invocationCallOrder[0]).toBeLessThan(
    f.edit.mock.invocationCallOrder[1],
  );
  expect(f.save.mock.calls[1][0]).toBe(edited);
  expect(edited.blocks.every(getActiveGeneratedLettering)).toBe(true);
  expect(edited.inpaintedImagePath).toBe(f.page.inpaintedImagePath);
  expect(edited.inpaintMaskPath).toBe(f.page.inpaintMaskPath);
  expect(f.input.fullPage).toEqual(original);
  expect(f.progress).toHaveBeenCalledWith({
    stage: "images",
    step: "sfx",
    part: 2,
    parts: 2,
  });
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it("keeps the approved text after a bad raster and retries only unfinished artwork", async () => {
  const f = fixture();
  f.edit.mockResolvedValueOnce(Buffer.from("not a bitmap"));
  await expect(f.run()).rejects.toBeInstanceOf(CodexImageEditError);
  expect(f.save).toHaveBeenCalledOnce();
  const partial = f.save.mock.calls[0][0];
  expect(partial.blocks[0]).toBe(f.page.blocks[0]);
  expect(partial.blocks[1].generatedLettering).toBeDefined();
  f.input.page = partial;
  f.input.fullPage = partial;
  f.input.ideogramLettering = { variant: "ideogram-4.6-q8", seed: 55 };
  const complete = await f.run();
  expect(f.runtime.generate.mock.calls[1][0].request.blockIds).toEqual([
    "sfx-0",
  ]);
  expect(f.worker.acquire.mock.calls[1][0].variant).toBe("q8");
  expect(complete.blocks[1]).toBe(partial.blocks[1]);
  f.input.page = f.input.fullPage = complete;
  await expect(f.run()).resolves.toBe(complete);
  expect(f.runtime.generate).toHaveBeenCalledTimes(2);
});

function runLetteringStage(f: ReturnType<typeof fixture>) {
  return editSoundEffectImages({
    ...f.input,
    localStage: {
      kind: "letter",
      ideogram: (input) => editTranslatedPageWithIdeogram(input, f.runtime),
    },
    onGpuWait: vi.fn(),
    onPreparation: vi.fn(),
    onCheckpoint: f.save,
  });
}

it("uses the completed style reference again when only the other effect needs a retry", async () => {
  const f = fixture();
  for (const region of f.reading.regions) region.styleGroupId = "sfx-1";
  f.edit.mockResolvedValueOnce(Buffer.from("not a bitmap"));
  await expect(runLetteringStage(f)).rejects.toBeInstanceOf(
    CodexImageEditError,
  );
  const partial = f.save.mock.calls[0][0];
  const [pending, reference] = partial.blocks;
  expect(getActiveGeneratedLettering(reference)).toBeTruthy();
  f.input.page = f.input.fullPage = partial;
  f.readCrops.mockClear();
  const edited = await runLetteringStage(f);
  expect(f.runtime.generate.mock.calls[1][0].request.blockIds).toEqual([
    pending.id,
  ]);
  expect(f.readCrops.mock.calls[0][1].map(({ id }) => id)).toEqual([
    pending.id,
    reference.id,
  ]);
  expect(edited.blocks.map((block) => block.id)).toEqual([pending.id]);
  expect(getActiveGeneratedLettering(edited.blocks[0])).toBeTruthy();
  expect(f.save).toHaveBeenCalledTimes(2);
  expect(f.edit).toHaveBeenCalledTimes(3);
});

it.each([
  "approved",
  "kept",
  "other group",
  "not selected",
  "missing",
  "blocked",
  "source changed",
  "translation changed",
  "hidden",
])(
  "uses only an approved style reference after partial erasure (%s)",
  async (state) => {
    const f = fixture();
    const [pending, reference] = f.page.blocks;
    for (const region of f.reading.regions) region.styleGroupId = reference.id;
    const original = f.reading.regions[1];
    if (state === "kept") original.action = "keep";
    if (state === "other group") original.styleGroupId = "elsewhere";
    if (state === "not selected") f.input.page.blocks = [pending];
    if (state === "missing") f.input.fullPage.blocks = [pending];
    if (state === "blocked") reference.imageGenerationBlocked = "sexual";
    if (state === "source changed") original.sourceText = "バン";
    if (state === "translation changed") original.translatedText = "탕";
    f.input.eraseOriginal = true;
    f.input.erasedBlockIds = [pending.id];
    const run = () => runLetteringStage(f);
    if (state === "hidden")
      await withApprovedImageRedactions(
        [
          {
            ...f.page,
            fingerprint: "fixture",
            strokes: [
              { shape: "square", size: 5, points: [{ x: 550, y: 10 }] },
            ],
          },
        ],
        run,
      );
    else await run();
    const [job] = f.runtime.generate.mock.calls[0];
    expect(job.request.blockIds).toEqual([pending.id]);
    expect(f.readCrops.mock.calls[0][1].map(({ id }) => id)).toEqual(
      state === "approved" ? [pending.id, reference.id] : [pending.id],
    );
    expect(job.reviewedReading?.regions[1].action).toBe(
      state === "approved" ? "image" : "keep",
    );
    expect(f.edit).toHaveBeenCalledOnce();
    expect(f.save).toHaveBeenCalledOnce();
  },
);

function anotherPage(input: Edit): Edit {
  const page = { ...input.page, id: "page-two", imagePath: "two.png" };
  return {
    ...input,
    page,
    fullPage: { ...page, blocks: input.fullPage.blocks },
    reviewedReading: translatedPageReading(page, "image"),
    onGpuWait: vi.fn(),
    onPreparation: vi.fn(),
    progress: vi.fn(),
  };
}

it("shares the worker and template renderer across pages with independent waits and checkpoints", async () => {
  const f = fixture();
  const firstWait = vi.fn();
  const other = anotherPage(f.input);
  const report = (gpuStatus: "inference" | "ready") =>
    f.worker.acquire.mock.calls[0][0].onProgress?.({
      progressText: "private",
      progressMode: "log-only",
      gpuStatus,
    });
  await withSoundEffectIdeogramSession(
    f.input.signal,
    async (editPage) => {
      const first = await editPage(
        { ...f.input, onGpuWait: firstWait },
        f.runtime,
      );
      expect(f.close).not.toHaveBeenCalled();
      expect(f.release).not.toHaveBeenCalled();
      const resume = { ...f.input, page: first, fullPage: first };
      await expect(editPage(resume, f.runtime)).resolves.toBe(first);
      report("inference");
      f.edit.mockImplementationOnce(async ({ refs }) => {
        report("inference");
        report("ready");
        return refs[0];
      });
      const second = await editPage(other, f.runtime);
      expect(second.blocks.every(getActiveGeneratedLettering)).toBe(true);
      expect(f.release).not.toHaveBeenCalled();
    },
    f.worker,
  );
  report("inference");
  expect(firstWait.mock.calls).toEqual([[expect.any(String)], [undefined]]);
  expect(other.onGpuWait).toHaveBeenCalledTimes(2);
  expect(other.onGpuWait).toHaveBeenLastCalledWith(undefined);
  expect(other.onPreparation).not.toHaveBeenCalled();
  expect(f.runtime.settings).toHaveBeenCalledOnce();
  expect(f.worker.backend).toHaveBeenCalledOnce();
  expect(f.worker.releaseIdle).toHaveBeenCalledOnce();
  expect(f.worker.acquire).toHaveBeenCalledOnce();
  expect(f.edit).toHaveBeenCalledTimes(4);
  expect(f.save.mock.calls.map(([page]) => page.id)).toEqual([
    f.page.id,
    f.page.id,
    other.page.id,
    other.page.id,
  ]);
  expect(f.openRenderer).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledExactlyOnceWith();
  expect(f.close).toHaveBeenCalledBefore(f.release);
});

it.each(["abort", "checkpoint"] as const)(
  "releases a shared worker when the second page stops at %s",
  async (reason) => {
    const f = fixture();
    const operation = withSoundEffectIdeogramSession(
      f.input.signal,
      async (editPage) => {
        await editPage(f.input, f.runtime);
        if (reason === "checkpoint")
          f.save.mockRejectedValueOnce(new Error("write failed"));
        else
          f.edit.mockImplementationOnce(async ({ refs }) => {
            f.controller.abort();
            return refs[0];
          });
        await editPage(anotherPage(f.input), f.runtime);
      },
      f.worker,
    );
    if (reason === "checkpoint")
      await expect(operation).rejects.toBeInstanceOf(ImageCheckpointError);
    else await expect(operation).rejects.toMatchObject({ name: "AbortError" });
    expect(f.worker.acquire).toHaveBeenCalledOnce();
    expect(f.edit).toHaveBeenCalledTimes(3);
    expect(f.save).toHaveBeenCalledTimes(reason === "checkpoint" ? 3 : 2);
    expect(f.openRenderer).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledOnce();
  },
);

it("rotates after exactly eight rendered guides across pages, even mid-page, without changing the rendered inputs", async () => {
  const f = fixture();
  const single = fixture();
  await single.run();
  await withSoundEffectIdeogramSession(
    f.input.signal,
    async (editPage) => {
      const start = anotherPage(f.input);
      if (start.reviewedReading)
        start.reviewedReading.regions[0].action = "keep";
      await editPage(start, f.runtime);
      for (let i = 0; i < 4; i++) {
        const target = anotherPage(f.input);
        const id = "page-" + (i + 3);
        target.page.id = target.fullPage.id = id;
        await editPage(target, f.runtime);
      }
      expect(f.openRenderer).toHaveBeenCalledTimes(2);
      expect(f.close).toHaveBeenCalledOnce();
    },
    f.worker,
  );
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.render).toHaveBeenCalledTimes(9);
  const before = f.render.mock.invocationCallOrder[7];
  const next = f.openRenderer.mock.invocationCallOrder[1];
  expect(f.close.mock.invocationCallOrder[0]).toBeGreaterThan(before);
  expect(f.close.mock.invocationCallOrder[0]).toBeLessThan(next);
  expect(next).toBeLessThan(f.render.mock.invocationCallOrder[8]);
  expect(f.worker.acquire).toHaveBeenCalledOnce();
  for (const [i, [request]] of f.edit.mock.calls.entries()) {
    const [expected] = single.edit.mock.calls[(i + 1) % 2];
    expect(request.prompt).toEqual(expected.prompt);
    expect(request.refs[0].equals(expected.refs[0])).toBe(true);
    expect(request.refs[1].equals(expected.refs[1])).toBe(true);
  }
});

it("closes a failed guide renderer before the next block and reuses only the healthy replacement", async () => {
  const f = fixture();
  f.render.mockRejectedValueOnce(new Error("bad guide"));
  await withSoundEffectIdeogramSession(
    f.input.signal,
    async (editPage) => {
      await expect(editPage(f.input, f.runtime)).rejects.toBeInstanceOf(
        CodexImageEditError,
      );
      await editPage(anotherPage(f.input), f.runtime);
    },
    f.worker,
  );
  expect(f.openRenderer).toHaveBeenCalledTimes(2);
  expect(f.close.mock.invocationCallOrder[0]).toBeLessThan(
    f.openRenderer.mock.invocationCallOrder[1],
  );
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.edit).toHaveBeenCalledTimes(3);
});

it("closes a cancelled template and skips native acquisition", async () => {
  const f = fixture();
  f.render.mockImplementationOnce(async () => {
    f.controller.abort();
    throw f.controller.signal.reason;
  });
  await expect(
    withSoundEffectIdeogramSession(
      f.input.signal,
      (editPage) => editPage(f.input, f.runtime),
      f.worker,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(f.render).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.worker.acquire).not.toHaveBeenCalled();
});

it("discards the template after a failed source read without discarding the worker", async () => {
  const f = fixture();
  await withSoundEffectIdeogramSession(
    f.input.signal,
    async (editPage) => {
      await editPage(f.input, f.runtime);
      f.readCrops.mockRejectedValueOnce(new Error("missing crop"));
      const target = anotherPage(f.input);
      await expect(editPage(target, f.runtime)).rejects.toThrow("missing crop");
      expect(f.close).toHaveBeenCalledOnce();
      await editPage(target, f.runtime);
    },
    f.worker,
  );
  expect(f.openRenderer).toHaveBeenCalledTimes(2);
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.worker.acquire).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
});

it("still releases the worker if the last template window fails to close", async () => {
  const f = fixture();
  f.close.mockImplementationOnce(() => {
    throw new Error("close failed");
  });
  await expect(
    withSoundEffectIdeogramSession(
      f.input.signal,
      (editPage) => editPage(f.input, f.runtime),
      f.worker,
    ),
  ).rejects.toThrow("close failed");
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
});

it("continues after a recoverable raster issue without another model load", async () => {
  const f = fixture();
  f.edit.mockResolvedValueOnce(Buffer.from("invalid png"));
  await withSoundEffectIdeogramSession(
    f.input.signal,
    async (editPage) => {
      await expect(editPage(f.input, f.runtime)).rejects.toBeInstanceOf(
        CodexImageEditError,
      );
      await editPage(anotherPage(f.input), f.runtime);
    },
    f.worker,
  );
  expect(f.save).toHaveBeenCalledTimes(3);
  expect(f.worker.acquire).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
});

it("never accepts a hollow model result or an unrequested callback and regenerates stale wording", async () => {
  const f = fixture();
  const block = f.page.blocks[0];
  const dataUrl = "data:image/png;base64,YQ==";
  const old = withIdeogramLettering(
    { ...block, translatedText: "옛말" },
    dataUrl,
  );
  block.generatedLettering = old.generatedLettering;
  const item = {
    sourceText: block.sourceText,
    translatedText: block.translatedText,
    blockId: block.id,
    guide: dataUrl,
    generated: dataUrl,
  };
  f.reading.regions[1].action = "keep";
  f.runtime.generate.mockImplementationOnce(async (job) => {
    expect(job.request.blockIds).toEqual([block.id]);
    await job.onCandidate?.({ ...item, hollow: true });
    return [];
  });
  await expect(f.run()).rejects.toThrow("1개");
  f.runtime.generate.mockImplementationOnce(async (job) => {
    await job.onCandidate?.({ ...item, blockId: "other" });
    return [];
  });
  await expect(f.run()).rejects.toThrow("요청한");
  expect(f.save).not.toHaveBeenCalled();
});

it("stops native processing at the first failed checkpoint and releases the model", async () => {
  const f = fixture();
  f.save.mockRejectedValueOnce(new Error("write failed"));
  await expect(f.run()).rejects.toBeInstanceOf(ImageCheckpointError);
  expect(f.save).toHaveBeenCalledOnce();
  expect(f.edit).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it("reports the first rendering part without a count and ignores late progress after cancellation", async () => {
  const f = fixture();
  const error = new DOMException("cancelled", "AbortError");
  f.runtime.generate.mockImplementationOnce(async (job) => {
    job.progress({ phase: "rendering", total: 2 });
    f.controller.abort(error);
    job.progress({ phase: "rendering", total: 2, completed: 1 });
    return [];
  });
  await expect(f.run()).rejects.toBe(error);
  expect(f.progress.mock.calls).toEqual([
    [{ stage: "images", step: "sfx", part: 1, parts: 2 }],
  ]);
  expect(f.save).not.toHaveBeenCalled();
});

it("propagates native and job cancellation without reclassifying or saving late results", async () => {
  const f = fixture();
  const error = new DOMException("cancelled", "AbortError");
  f.edit.mockRejectedValueOnce(error);
  await expect(f.run()).rejects.toBe(error);
  f.edit.mockImplementationOnce(async ({ refs }) => {
    f.controller.abort(error);
    return refs[0];
  });
  await expect(f.run()).rejects.toBe(error);
  expect(f.save).not.toHaveBeenCalled();
  expect(f.release).toHaveBeenCalledTimes(2);
  expect(f.close).toHaveBeenCalledTimes(2);
});
