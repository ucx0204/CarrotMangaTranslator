import { useRuntime as stubRaster } from "./nativeRasterCompare.fixture";
import { randomUUID } from "node:crypto";
import { IdeogramLetteringRetry } from "../src/main/application/ideogramLetteringRetry";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  encodeInpaintMaskPng,
  loadMaskArtifact,
} from "../src/main/inpainting/inpaintMaskArtifact";
import {
  attachErasedLettering,
  previewErasedLettering,
  saveErasedLettering,
} from "../src/main/jobs/ideogramEditorBackground";
import { prepareIdeogramEditorPreview } from "../src/main/jobs/ideogramEditorPreview";
import { unchangedSoundSelection } from "../src/main/pipeline/ideogramLetteringFrame";
import { soundSpecimenWork } from "../src/main/pipeline/ideogramLetteringComposition";
import { selectedLetteringBlocks } from "../src/main/pipeline/ideogramLetteringTemplate";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { editorLetteringFrame } from "../src/shared/ideogramEditorFrame";
import { letteringPointToPage } from "../src/shared/generatedLetteringPartMove";
import { createWarpPreset } from "../src/shared/warpTransformMath";
import {
  editorFrameProtection,
  fitEditorLayers,
} from "../src/main/jobs/ideogramEditorProjection";
import { paths, temp } from "./fixtures/environmentBackup";
import { makeChapter } from "./fixtures/linkedWorkspace";

vi.mock("electron", async () => ({
  app: { isPackaged: false },
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

type Job = Parameters<typeof prepareIdeogramEditorPreview>[0];
type Runtime = NonNullable<Parameters<typeof prepareIdeogramEditorPreview>[1]>;
const guide = "data:image/png;base64,Zw==";

it("reuses native background pixels once across a seed retry only for the remaining chosen frames", async () => {
  const { job, runtime } = await fixture();
  job.retry = new IdeogramLetteringRetry();
  const settings = resolveDefaultAppSettings({});
  job.readSettings = async () => settings;
  const first = await prepareIdeogramEditorPreview(job, runtime);
  const requestId = randomUUID();
  job.retry.release(job.request.requestId, requestId);
  const next = {
    ...job,
    request: { ...job.request, seed: 43, requestId, blockIds: ["manual"] },
  };
  let scratch: string | undefined;
  runtime.generate.mockImplementationOnce(async ({ page }) => {
    scratch = page.inpaintedImagePath;
    if (!scratch) throw new Error("Missing replay background");
    const raster = PNG.sync.read(await readFile(scratch));
    expect(raster.data[4 * (40 * 100 + 30)]).toBe(15);
    expect(raster.data[4 * (20 * 100 + 65)]).toBe(234);
    const block = page.blocks[1];
    return [
      {
        blockId: block.id,
        sourceText: block.sourceText,
        translatedText: block.translatedText,
        guide,
      },
    ];
  });
  const result = await prepareIdeogramEditorPreview(next, runtime);
  expect(result).toHaveLength(1);
  expect(result[0].erased).toEqual(first[1].erased);
  expect(runtime.erase).toHaveBeenCalledOnce();
  if (!scratch) throw new Error("Replay did not run");
  expect(existsSync(scratch)).toBe(false);
  // A model change invalidates the activation, even on the same page.
  const changed = randomUUID();
  job.retry.release(requestId, changed);
  next.readSettings = async () => ({
    ...settings,
    inpainting: { ...settings.inpainting, model: "ideogram-4.6-q8" },
  });
  await prepareIdeogramEditorPreview(
    { ...next, request: { ...next.request, requestId: changed } },
    runtime,
  );
  expect(runtime.erase).toHaveBeenCalledTimes(2);
});

it("consumes replay pixels on failure and cannot leak them into a new session", async () => {
  const { job, runtime } = await fixture();
  const retry = new IdeogramLetteringRetry();
  job.retry = retry;
  job.readSettings = async () => resolveDefaultAppSettings({});
  await prepareIdeogramEditorPreview(job, runtime);
  const next = randomUUID();
  retry.release(job.request.requestId, next);
  runtime.generate.mockRejectedValueOnce(new Error("retry failed"));
  job.request = { ...job.request, requestId: next };
  await expect(prepareIdeogramEditorPreview(job, runtime)).rejects.toThrow(
    "retry failed",
  );
  expect(runtime.erase).toHaveBeenCalledOnce();
  const path = runtime.generate.mock.lastCall?.[0].page.inpaintedImagePath;
  if (!path) throw new Error("Missing replay path");
  expect(existsSync(path)).toBe(false);
  await prepareIdeogramEditorPreview(job, runtime);
  expect(runtime.erase).toHaveBeenCalledTimes(2);
});

it("drops unclaimed native backgrounds on close, wrong activation, stale page, missing selection and timeout", async () => {
  const { job } = await fixture();
  const retry = new IdeogramLetteringRetry();
  const { requestId, target } = job.request,
    next = randomUUID();
  const id = job.page.blocks[0].id;
  const stage = () => {
    retry.remember(requestId, target, "qwen", [
      { blockId: id, sourceText: "", translatedText: "쿵", guide },
    ]);
    retry.release(requestId, next);
  };
  stage();
  retry.release(next);
  expect(retry.take(next, target, "qwen", [id])).toBeUndefined();
  stage();
  expect(retry.take(randomUUID(), target, "qwen", [id])).toBeUndefined();
  stage();
  expect(
    retry.take(next, { ...target, pageId: randomUUID() }, "qwen", [id]),
  ).toBeUndefined();
  stage();
  expect(retry.take(next, target, "qwen", ["unknown"])).toBeUndefined();
  stage();
  retry.clear();
  expect(retry.take(next, target, "qwen", [id])).toBeUndefined();
  vi.useFakeTimers();
  try {
    stage();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(retry.take(next, target, "qwen", [id])).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("fits both generated and guide artwork in the visible part of a warped and rotated block without changing authored transforms", async () => {
  const { job } = await fixture();
  const page = job.page;
  page.width = 1115;
  page.height = 1600;
  const block = page.blocks[0];
  block.renderBboxSpace = "normalized_1000";
  block.renderBbox = { x: 810, y: 670, w: 423, h: 200 };
  block.rotationDeg = -12;
  block.warpTransform = createWarpPreset("wave");
  block.perspectiveTransform = {
    version: 1,
    corners: [
      { x: 0, y: 0.05 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0.04, y: 0.94 },
    ],
  };
  const before = structuredClone(block);
  const frame = editorLetteringFrame(block, page);
  if (!frame?.placement) throw new Error("Expected partial frame");
  expect(frame.bbox.x + frame.bbox.w).toBeCloseTo(1000);
  const frames = new Map([[block.id, frame]]);
  const layer = "data:image/png;base64," + surface(13).toString("base64");
  const [fitted] = fitEditorLayers(
    [
      {
        blockId: block.id,
        sourceText: block.sourceText,
        translatedText: block.translatedText,
        guide: layer,
        generated: layer,
      },
    ],
    frames,
  );
  expect(fitted.guide).toBe(fitted.generated);
  if (!fitted.generated) throw new Error("Missing fitted artwork");
  const image = PNG.sync.read(
    Buffer.from(fitted.generated.split(",")[1], "base64"),
  );
  let area = 0,
    clipped = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!image.data[(y * image.width + x) * 4 + 3]) continue;
      area++;
      const pixel = letteringPointToPage(
        {
          x: (1000 * (x + 0.5)) / image.width,
          y: (1000 * (y + 0.5)) / image.height,
        },
        block,
        page,
      );
      if (pixel.x < 0 || pixel.y < 0 || pixel.x > 1000 || pixel.y > 1000)
        clipped++;
    }
  }
  expect(area).toBe(10_000);
  expect(clipped).toBe(0);
  expect(block).toEqual(before);
});

it("protects warped block corners and user-occluded foreground, without blocking an adjacent rectangular selection", async () => {
  const { job } = await fixture();
  const { page } = job;
  const [block, adjacent] = page.blocks;
  block.rotationDeg = 42;
  block.generatedLettering = {
    version: 1,
    sourceText: block.sourceText,
    translatedText: block.translatedText,
    dataUrl: guide,
    occlusionPolygons: [
      [
        { x: 310, y: 520 },
        { x: 350, y: 520 },
        { x: 350, y: 560 },
        { x: 310, y: 560 },
      ],
    ],
  };
  const frame = editorLetteringFrame(block, page),
    other = editorLetteringFrame(adjacent, page);
  if (!frame || !other) throw new Error("Missing editor frame");
  const mask = editorFrameProtection(
    page,
    new Map([
      [block.id, frame],
      [adjacent.id, other],
    ]),
  );
  if (!mask) throw new Error("Expected protection");
  expect(
    mask[100 * Math.ceil(frame.bbox.y / 10) + Math.ceil(frame.bbox.x / 10)],
  ).toBe(1);
  expect(mask[54 * 100 + 32]).toBe(1);
  expect(mask[54 * 100 + 36]).toBe(0);
  expect(mask[15 * 100 + 63]).toBe(0);
  expect(mask[0]).toBe(1);
});

function surface(shade: number) {
  const image = new PNG({ width: 100, height: 100 });
  image.data.fill(shade);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  return PNG.sync.write(image);
}

async function fixture() {
  const directory = await temp();
  await mkdir(join(directory, "pages"));
  const chapter = makeChapter();
  const page = chapter.pages[0];
  page.width = page.height = 100;
  page.imagePath = join(directory, "pages", "original.png");
  await writeFile(page.imagePath, surface(15));
  const first = {
    ...page.blocks[0],
    textRole: "ordinary" as const,
    autoFitText: false,
    fontSizeIntent: "manual" as const,
    fontFamily: "Example",
    bbox: { x: 1, y: 1, w: 3, h: 2 },
    bboxSpace: "pixels" as const,
    renderBbox: { x: 20, y: 30, w: 25, h: 48 },
    renderBboxSpace: "pixels" as const,
    sourceDirection: "vertical" as const,
    sourceText: "ザザッ",
    translatedText: "쏴아!",
  };
  page.blocks = [
    first,
    {
      ...first,
      id: "manual",
      sourceText: "",
      translatedText: "쾅!",
      renderBbox: { x: 60, y: 10, w: 20, h: 30 },
    },
    { ...first, id: "protected", imageGenerationBlocked: "sexual" },
    { ...first, id: "empty", translatedText: "  " },
    { ...first, id: "adjacent", translatedText: "옆 칸" },
  ];
  page.blockOrder = page.blocks.map(({ id }) => id);
  const controller = new AbortController();
  const job: Job = {
    appPaths: paths(directory),
    signal: controller.signal,
    readSettings: vi.fn(async () => {
      throw new Error("No models in this test");
    }),
    page,
    progress: vi.fn(),
    request: {
      target: createPageJobTargetSnapshot(chapter.id, page),
      requestId: randomUUID(),
      blockIds: page.blockOrder.slice(0, 4),
      variant: "ideogram-4.6-q4",
      seed: 42,
    },
  };
  const erase = vi.fn<Runtime["erase"]>(async ({ directory, onGpuWait }) => {
    onGpuWait?.(undefined, {
      phase: "model_downloading",
      progressText: "3 / 11",
      progressBytes: 3,
      progressTotalBytes: 11,
    });
    const inpaintedImagePath = join(directory, "clean.png");
    const inpaintMaskPath = join(directory, "mask.png");
    const mask = new Uint8Array(10_000).fill(1);
    mask[32 * 100 + 23] = 0;
    await writeFile(inpaintedImagePath, surface(234));
    await writeFile(inpaintMaskPath, encodeInpaintMaskPng(mask, 100, 100));
    return {
      inpaintedImagePath,
      inpaintMaskPath,
      maskProvenance: "actual-mask" as const,
    };
  });
  const generate = vi.fn<Runtime["generate"]>(async ({ page, request }) =>
    page.blocks
      .filter((b) => request.blockIds.includes(b.id))
      .map((b) => ({
        blockId: b.id,
        sourceText: b.sourceText,
        translatedText: b.translatedText,
        guide:
          !b.imageGenerationBlocked && b.translatedText.trim()
            ? guide
            : undefined,
      })),
  );
  return {
    job,
    controller,
    runtime: { erase, generate, preview: previewErasedLettering },
  };
}

it("runs the reviewed SFX layout in moved ordinary and manually drawn editor frames without changing the stored blocks", async () => {
  const { job, runtime } = await fixture();
  const before = structuredClone(job.page);
  const items = await prepareIdeogramEditorPreview(job, runtime);
  const [erase] = runtime.erase.mock.calls[0];
  expect(erase.blockIds).toEqual(["block-1", "manual"]);
  expect(erase.originalPage).toBe(job.page);
  expect(existsSync(erase.directory)).toBe(false);
  expect(job.progress).toHaveBeenCalledWith(
    expect.objectContaining({
      phase: "downloading",
      progressBytes: 3,
      progressTotalBytes: 11,
    }),
  );
  const [{ page, reviewedReading }] = runtime.generate.mock.calls[0];
  expect(page.inpaintedImagePath).toContain("clean.png");
  expect(reviewedReading?.regions.map((r) => r.id)).toEqual(erase.blockIds);
  expect(page.blocks[0]).toMatchObject({
    textRole: "sound",
    sourceDirection: "vertical",
    translatedText: "쏴아!",
    autoFitText: true,
    bbox: { x: 200, y: 300, w: 250, h: 480 },
    renderBbox: { x: 200, y: 300, w: 250, h: 480 },
  });
  expect(page.blocks.slice(2)).toEqual(before.blocks.slice(2));
  for (const work of selectedLetteringBlocks(
    page,
    [...erase.blockIds],
    !!reviewedReading,
  )) {
    expect(work.reviewed).toBe(true);
    expect(unchangedSoundSelection(page, work.block)).toBe(true);
    const specimen = soundSpecimenWork(work, "current");
    expect(specimen.block.renderBbox).toBeUndefined();
    expect(specimen.block.fontFamily).toBeUndefined();
  }
  expect(items[0].erased?.rect).toEqual({ x: 20, y: 30, w: 25, h: 48 });
  expect(items[1].erased?.rect).toEqual({ x: 60, y: 10, w: 20, h: 30 });
  expect(items.slice(2).every((item) => !item.erased)).toBe(true);
  expect(job.page).toEqual(before);
});

it("writes only accepted pixels, respecting mask holes, the selected rectangle and prior retouches", async () => {
  const { job, runtime } = await fixture();
  const oldMask = new Uint8Array(10_000);
  oldMask[1] = 1;
  job.page.inpaintMaskPath = join(job.appPaths.dataRoot, "previous-mask.png");
  job.page.inpaintedImagePath = join(job.appPaths.dataRoot, "previous.png");
  await writeFile(
    job.page.inpaintMaskPath,
    encodeInpaintMaskPng(oldMask, 100, 100),
  );
  await writeFile(job.page.inpaintedImagePath, surface(94));
  const [pick] = await prepareIdeogramEditorPreview(job, runtime);
  if (!pick.erased) throw new Error("Missing erased layer");
  const next = await saveErasedLettering(job.page, [pick.erased]);
  if (!next.inpaintedImagePath || !next.inpaintMaskPath)
    throw new Error("Missing saved image");
  const result = PNG.sync.read(await readFile(next.inpaintedImagePath));
  const mask = await loadMaskArtifact(next.inpaintMaskPath, 100, 100);
  const expected = PNG.sync.read(surface(94));
  for (let y = 30; y < 78; y++)
    for (let x = 20; x < 45; x++) {
      if (x === 23 && y === 32) continue;
      const i = y * 100 + x;
      expected.data.fill(234, 4 * i, 4 * i + 3);
      oldMask[i] = 1;
    }
  expect(result.data.equals(expected.data)).toBe(true);
  expect(mask).toEqual(oldMask);
  expect(await readFile(job.page.imagePath)).toEqual(surface(15));
  expect(await readFile(job.page.inpaintedImagePath)).toEqual(surface(94));
});

it.each([1, 2])(
  "merges picked native crops %i px apart without restoring context over an earlier choice",
  async (distance) => {
    const { job } = await fixture();
    function pick(x: number, index: number) {
      const crop = new PNG({ width: 2, height: 1 });
      crop.data.set([15, 15, 15, 255, 15, 15, 15, 255]);
      crop.data.fill(229, index * 4, index * 4 + 3);
      return {
        rect: { x, y: 3, w: 2, h: 1 },
        dataUrl:
          "data:image/png;base64," + PNG.sync.write(crop).toString("base64"),
      };
    }
    const next = await saveErasedLettering(job.page, [
      pick(3, 1),
      pick(3 + distance, 1),
    ]);
    if (!next.inpaintedImagePath || !next.inpaintMaskPath)
      throw new Error("Missing combined image");
    const image = PNG.sync.read(await readFile(next.inpaintedImagePath));
    const mask = await loadMaskArtifact(next.inpaintMaskPath, 100, 100);
    const expected = PNG.sync.read(surface(15));
    const changed = new Uint8Array(10000);
    for (const i of [304, 304 + distance]) {
      expected.data.fill(229, i * 4, i * 4 + 3);
      changed[i] = 1;
    }
    expect(mask).toEqual(changed);
    expect(image.data).toEqual(expected.data);
  },
);

it("respects explicit current formatting, an explicit face, guide-only and erase opt-out", async () => {
  const { job, runtime } = await fixture();
  const request = {
    ...job.request,
    matchOriginal: false,
    eraseOriginal: false,
  };
  await prepareIdeogramEditorPreview({ ...job, request }, runtime);
  await prepareIdeogramEditorPreview(
    {
      ...job,
      request: { ...request, matchOriginal: true, guideStyle: "myeongjo-bold" },
    },
    runtime,
  );
  for (const [input] of runtime.generate.mock.calls) {
    expect(input.reviewedReading).toBeUndefined();
    expect(input.page.blocks[0]).toMatchObject({
      autoFitText: false,
      fontFamily: "Example",
      fontSizeIntent: "manual",
      bbox: { x: 200, y: 300, w: 250, h: 480 },
      renderBbox: job.page.blocks[0].renderBbox,
    });
  }
  await prepareIdeogramEditorPreview(
    { ...job, request: { ...job.request, variant: "guide" } },
    runtime,
  );
  expect(runtime.generate.mock.lastCall?.[0].page).toBe(job.page);
  expect(runtime.erase).not.toHaveBeenCalled();
});

it("uses the saved clean background without a second erasure if SFX reports all frames done", async () => {
  const { job, runtime } = await fixture();
  job.page.inpaintedImagePath = "clean.png";
  runtime.erase.mockResolvedValueOnce(undefined);
  const items = await prepareIdeogramEditorPreview(job, runtime);
  expect(items.every((item) => !item.erased)).toBe(true);
  expect(runtime.generate.mock.calls[0][0].page.inpaintedImagePath).toBe(
    "clean.png",
  );
});

it("does not start generation after cancellation and removes scratch files on cancellation or a native failure", async () => {
  const { job, runtime, controller } = await fixture();
  runtime.generate.mockRejectedValueOnce(new Error("generation failed"));
  await expect(prepareIdeogramEditorPreview(job, runtime)).rejects.toThrow(
    "generation failed",
  );
  runtime.erase.mockImplementationOnce(async () => {
    controller.abort();
    return undefined;
  });
  await expect(
    prepareIdeogramEditorPreview(job, runtime),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(runtime.generate).toHaveBeenCalledOnce();
  for (const [input] of runtime.erase.mock.calls)
    expect(existsSync(input.directory)).toBe(false);
});

it("uses an isolated editor frame even if decoding only its colour rows requires a fallback", async () => {
  const { job, runtime } = await fixture();
  job.request.blockIds = ["block-1"];
  const normal = await prepareIdeogramEditorPreview(job, runtime);
  const editorPreview = vi.fn(() => undefined);
  const stub = stubRaster({ editorPreview });
  try {
    const retry = await prepareIdeogramEditorPreview(job, runtime);
    expect(retry).toEqual(normal);
    expect(retry[0].erased?.rect).toEqual({ x: 20, y: 30, w: 25, h: 48 });
    expect(editorPreview).toHaveBeenCalledOnce();
  } finally {
    stub.mockRestore();
  }
});

it("drops only an oversized lettering background and preserves space for the next block", () => {
  const item = {
    blockId: "letter",
    sourceText: "ド",
    translatedText: "쿵",
    guide,
    generated: guide,
  };
  const erased = { dataUrl: guide, rect: { x: 4, y: 5, w: 30, h: 46 } };
  const result = attachErasedLettering(
    [item, { ...item, blockId: "missing" }, { ...item, blockId: "small" }],
    (id) =>
      id === "letter"
        ? { ...erased, dataUrl: "A".repeat(8_000_001) }
        : id === "small"
          ? erased
          : undefined,
  );
  expect(result[0]).toEqual({
    blockId: "letter",
    sourceText: "ド",
    translatedText: "쿵",
    issue: "storage",
  });
  expect(result[1]).toEqual({ ...item, blockId: "missing" });
  expect(result[2].erased).toBe(erased);
});
