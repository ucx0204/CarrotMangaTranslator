import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cacheNativeLayoutResults } from "../src/main/bubbleLayout/nativeResultCache";
import { WorkflowLayoutDetections } from "../src/main/bubbleLayout/workflowLayoutDetections";
import { cleanupInterruptedLayouts } from "../src/main/bubbleLayout/layoutScratch";
import { LayoutDetectionFiles } from "../src/main/bubbleLayout/preparedLayoutDetections";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import type { TranslationOptions } from "../src/main/appSettings";
import type {
  ComicPageDetectionResult,
  NativeLayoutRequest,
} from "../src/main/bubbleLayout/contracts";
import { createWorkflowImages } from "../src/main/pageWorkflow/pageWorkflowImages";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { resolveDefaultAppSettings } from "../src/main/settings/appSettingsDefaults";
import type { PageWorkflowRuntimeContext } from "../src/main/pageWorkflow/pageWorkflowRuntimeTypes";

let dir: ReturnType<typeof mkdtempDisposableSync>;
let modelPath: string;
const jobs: WorkflowLayoutDetections[] = [];
beforeEach(() => {
  dir = mkdtempDisposableSync(join(tmpdir(), "workflow-layout-test-"));
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, dir.path);
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(dir.path, "test.log"));
  modelPath = join(dir.path, "fixture.onnx");
  writeFileSync(modelPath, "v1");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(jobs.splice(0).map((job) => job.dispose()));
  dir.remove();
});
function job(controller = new AbortController()) {
  const cache = new WorkflowLayoutDetections(controller.signal);
  jobs.push(cache);
  return cache;
}
function spills() {
  return readdirSync(dir.path, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".bin"))
    .map((f) => join(dir.path, f));
}
function request(seed: number): NativeLayoutRequest {
  return {
    modelPath,
    width: 2,
    height: 2,
    bitmap: Buffer.alloc(16, seed),
    directMl: { computeGpuBackend: "cuda", computeGpuIndex: 0 },
  };
}
function answer(
  seed: number,
  executionProvider: ComicPageDetectionResult["executionProvider"] = "cuda",
): ComicPageDetectionResult {
  return {
    imageWidth: 2,
    imageHeight: 2,
    executionProvider,
    letteringHints: [[0, 0, 1, 1]],
    detections: [
      {
        labelId: 0,
        label: "bubble",
        box: [0, 0, 2, 2],
        score: 0.73,
        mask: {
          width: 2,
          height: 2,
          logits: Float32Array.of(-1 / 3, seed, 1.002, Math.PI),
        },
      },
    ],
  };
}
function native(limit = 1024) {
  const infer = vi.fn(async (input: NativeLayoutRequest) =>
    answer(input.bitmap[0]),
  );
  const run = cacheNativeLayoutResults(infer, limit);
  const capture = (owner: WorkflowLayoutDetections, seed: number) =>
    run(request(seed), undefined, undefined, { capture: owner });
  const consume = (
    owner: WorkflowLayoutDetections,
    input: NativeLayoutRequest,
  ) => run(input, undefined, undefined, { consume: owner });
  return { infer, run, capture, consume };
}

it("uses fresh inference when optional scratch storage has no headroom", async () => {
  const owner = new WorkflowLayoutDetections(
    new AbortController().signal,
    async () => 32 * 1024 * 1024,
  );
  jobs.push(owner);
  const { infer, capture, consume } = native(64);
  await capture(owner, 1);
  expect(await consume(owner, request(1))).toEqual(answer(1));
  expect(infer).toHaveBeenCalledTimes(2);
  expect(readdirSync(dir.path)).toEqual(["fixture.onnx"]);
});

it("recovers after failing to open the private scratch directory", async () => {
  const store = new LayoutDetectionFiles();
  const signal = new AbortController().signal;
  const variables = ["TEMP", "TMP", "TMPDIR"];
  for (const name of variables) vi.stubEnv(name, join(dir.path, "missing"));
  await expect(store.write("page", Buffer.of(1), signal)).rejects.toThrow();
  for (const name of variables) vi.stubEnv(name, dir.path);
  try {
    await store.write("page", Buffer.of(2), signal);
    expect(await store.read("page")).toEqual(Buffer.of(2));
  } finally {
    await store.dispose();
  }
});

it("removes only interrupted same-host scratch folders and preserves live or unknown files", async () => {
  const active = job();
  await active.spill("in progress", Buffer.of(1));
  const makeOrphan = (host = hostname()) => {
    const path = mkdtempSync(join(dir.path, "mgt-layout-v2-2147483647-"));
    writeFileSync(
      join(path, ".layout-owner"),
      JSON.stringify({ host, name: basename(path), uid: process.getuid?.() }),
    );
    writeFileSync(join(path, "0.bin"), "self-owned detection");
    return path;
  };
  const expired = makeOrphan(),
    foreign = makeOrphan("remote-host"),
    wrongHost = makeOrphan("!".repeat(hostname().length)),
    unknown = makeOrphan();
  writeFileSync(join(unknown, "notes.txt"), "unrelated");
  const unmarked = mkdtempSync(join(dir.path, "mgt-layout-v2-2147483647-"));
  const legacy = join(dir.path, "mgt-layout-123456");
  mkdirSync(legacy);
  await cleanupInterruptedLayouts();
  expect(existsSync(expired)).toBe(false);
  for (const path of [unmarked, legacy, foreign, wrongHost, unknown])
    expect(existsSync(path)).toBe(true);
  expect(await active.take("in progress")).toEqual(Buffer.of(1));
});

it("writes once for a repeated page and ignores a cancelled capture before or during eviction", async () => {
  const abort = new AbortController();
  const owner = job(abort);
  const observing = new Set<WorkflowLayoutDetections>();
  const started = owner.spill("image", Buffer.of(11));
  expect(owner.spill("image", Buffer.of(12))).toBe(started);
  owner.watch("image", observing);
  expect(observing.size).toBe(0);
  await started;
  owner.watch("image", observing);
  expect(owner.spill("image", Buffer.of(13))).toBeUndefined();
  expect(await owner.take("image")).toEqual(Buffer.of(11));
  owner.watch("next", observing);
  abort.abort();
  expect(owner.spill("next", Buffer.of(14))).toBeUndefined();
  owner.watch("later", observing);
  expect(observing.size).toBe(0);
  expect(spills()).toEqual([]);
});

it("treats a disk probe error as a cache miss without losing an inference result", async () => {
  const owner = new WorkflowLayoutDetections(
    new AbortController().signal,
    async () => {
      throw new Error("optional scratch drive disconnected");
    },
  );
  jobs.push(owner);
  const { capture, consume, infer } = native(64);
  expect(await capture(owner, 1)).toEqual(answer(1));
  expect(await consume(owner, request(1))).toEqual(answer(1));
  expect(infer).toHaveBeenCalledTimes(2);
  expect(spills()).toEqual([]);
});

it("tracks both consumers when concurrent inference finishes on the same key", async () => {
  const a = job(),
    b = job();
  let ready = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const infer = vi.fn(async (input: NativeLayoutRequest) => {
    if (++ready === 2) release();
    await barrier;
    return answer(input.bitmap[0]);
  });
  const run = cacheNativeLayoutResults(infer, 1024 * 1024);
  await Promise.all(
    [a, b].map((capture) => run(request(0), undefined, undefined, { capture })),
  );
  for (let i = 1; i <= 96; i++) await run(request(i));
  expect(spills()).toHaveLength(2);
  for (const consume of [a, b]) {
    expect(await run(request(0), undefined, undefined, { consume })).toEqual(
      answer(0),
    );
  }
  expect(infer).toHaveBeenCalledTimes(98);
  expect(spills()).toEqual([]);
});

it("keeps a short chapter entirely in the existing RAM cache and detaches completed jobs", async () => {
  const cache = job(),
    { infer, run, capture, consume } = native(2048);
  const original = await capture(cache, 1);
  await capture(cache, 2);
  original.detections[0].score = 0;
  expect(await consume(cache, request(1))).toEqual(answer(1));
  expect(infer).toHaveBeenCalledTimes(2);
  expect(readdirSync(dir.path)).toEqual(["fixture.onnx"]);
  await cache.dispose();
  for (let i = 3; i < 18; i++) await run(request(i));
  expect(readdirSync(dir.path)).toEqual(["fixture.onnx"]);
});

it("restores pages in chapter order after eviction without touching a live inference session", async () => {
  const cache = job(),
    { infer, capture, consume } = native();
  const ids = Array.from({ length: 14 }, (_, i) => i + 1);
  for (const id of ids) await capture(cache, id);
  expect(spills().length).toBeGreaterThan(0);
  expect(spills().length).toBeLessThan(ids.length);
  for (const id of ids) {
    const current = await consume(cache, request(id));
    expect(current).toEqual(answer(id));
    expect(current.detections[0].mask?.logits).toBeInstanceOf(Float32Array);
  }
  expect(infer).toHaveBeenCalledTimes(ids.length);
  expect(spills()).toEqual([]);
  await cache.dispose();
  expect(readdirSync(dir.path)).toEqual(["fixture.onnx"]);
});

it("keeps independent consumers of one evicted page isolated across concurrent jobs", async () => {
  const a = job(),
    b = job(),
    { infer, capture, consume, run } = native();
  await capture(a, 1);
  await capture(b, 1);
  for (let i = 2; i < 12; i++) await run(request(i));
  expect(spills()).toHaveLength(2);
  expect(infer).toHaveBeenCalledTimes(11);
  await a.dispose();
  expect(spills()).toHaveLength(1);
  expect(await consume(b, request(1))).toEqual(answer(1));
  expect(infer).toHaveBeenCalledTimes(11);
  await consume(a, request(1));
  expect(infer).toHaveBeenCalledTimes(12);
});

it("never transfers stale adapter, model or bitmap results, including CPU-only requests", async () => {
  const owner = job(),
    { infer, capture, consume } = native(64);
  await capture(owner, 1);
  await consume(owner, {
    ...request(1),
    directMl: { computeGpuBackend: "cuda", computeGpuIndex: 1 },
  });
  await consume(owner, { ...request(1), providerPreference: ["cpu"] });
  await consume(owner, request(2));
  await consume(owner, { ...request(1), width: 4, height: 1 });
  writeFileSync(modelPath, "replacement model");
  await consume(owner, request(1));
  expect(infer).toHaveBeenCalledTimes(6);
});

it("redetects safely when the scratch file changed", async () => {
  const owner = job(),
    { infer, capture, consume } = native(64);
  await capture(owner, 1);
  const [file] = spills();
  const modified = readFileSync(file);
  modified[0] ^= 1;
  writeFileSync(file, modified);
  expect(await consume(owner, request(1))).toEqual(answer(1));
  expect(infer).toHaveBeenCalledTimes(2);
  expect(spills()).toEqual([]);
});

it("closes pending writes on cancellation without affecting other owners", async () => {
  const abort = new AbortController();
  const owner = job(abort),
    other = job();
  const interrupted = owner.spill("a", Buffer.alloc(4096, 1));
  const saved = other.spill("a", Buffer.from("active"));
  abort.abort();
  await Promise.all([interrupted, saved, owner.dispose()]);
  await expect(owner.take("a")).rejects.toThrow();
  expect(spills()).toHaveLength(1);
  expect(await other.take("a")).toEqual(Buffer.from("active"));
  await other.dispose();
  expect(readdirSync(dir.path)).toEqual(["fixture.onnx"]);
});

it.each(["native", "wasm-worker"] as const)(
  "reuses only the original %s inference and exposes review hints per caller",
  async (backend) => {
    const cache = job();
    const pixels = Buffer.alloc(16, 255);
    const image = {
      getSize: () => ({ width: 2, height: 2 }),
      toBitmap: () => pixels,
    } as Electron.NativeImage;
    const infer = vi.fn(async () =>
      answer(7, backend === "native" ? "cuda" : "wasm"),
    );
    const deps = {
      loadImage: async () => image,
      prepareImage: () => ({
        imageWidth: 2,
        imageHeight: 2,
        isOpaque: true,
        rgbChw: Float32Array.of(pixels[0], 1, 2),
      }),
      resolveBackend: () => backend,
      runNativeInference: cacheNativeLayoutResults(infer, 64),
      runWasmInference: infer,
    };
    const source = { modelPath, imagePath: "original.png" };
    const recognized = await detectKoharuPageLayout(
      { ...source, reviewLettering: true, layoutPass: { capture: cache } },
      deps,
    );
    expect(recognized.letteringHints).toEqual([[0, 0, 1, 1]]);
    expect(spills()).toHaveLength(1);
    await detectKoharuPageLayout(
      { ...source, originalCrop: image, layoutPass: { consume: cache } },
      deps,
    );
    expect(infer).toHaveBeenCalledTimes(2);
    const erased = await detectKoharuPageLayout(
      { ...source, layoutPass: { consume: cache } },
      deps,
    );
    expect(erased.letteringHints).toBeUndefined();
    expect(erased.detections).toEqual(recognized.detections);
    expect(infer).toHaveBeenCalledTimes(2);
    expect(spills()).toEqual([]);
    await detectKoharuPageLayout(
      { ...source, layoutPass: { capture: cache } },
      deps,
    );
    pixels[0] = 45;
    await detectKoharuPageLayout(
      { ...source, layoutPass: { consume: cache } },
      deps,
    );
    expect(infer).toHaveBeenCalledTimes(4);
  },
);

it.each(["success", "cancel", "preparation failure"] as const)(
  "cleans up skipped pages on workflow %s",
  async (phase) => {
    const controller = new AbortController();
    const plan = createPageWorkflowPlan(["detect", "erase", "layout"]);
    plan.erasureEngine = "local";
    const settings = resolveDefaultAppSettings();
    settings.inpainting = { ...settings.inpainting, model: "ideogram-4.6-q4" };
    const context: Partial<PageWorkflowRuntimeContext> = {
      plan,
      settings,
      signal: controller.signal,
      paths: { dataRoot: dir.path } as PageWorkflowRuntimeContext["paths"],
    };
    const images = createWorkflowImages(context as PageWorkflowRuntimeContext, {
      acquireInpaintingEngine: vi.fn(),
      acquireCodexInpaintingEngine: vi.fn(),
      createProductionBubbleLayoutRunner: (options) => ({
        runPage: vi.fn(),
        preparePages: async () => {
          expect(await options.layoutPass?.consume?.take("page-1")).toEqual(
            Buffer.from("current"),
          );
          if (phase === "preparation failure")
            throw new Error("preparation failed");
        },
      }),
    });
    try {
      const detected = await images.prepareRegions?.(
        {
          ocrPipeline: "hayai",
          sourceLanguage: "ja",
          imagePath: "page.png",
          workingDir: dir.path,
          outputDir: dir.path,
          abortSignal: controller.signal,
        } as TranslationOptions,
        async (input) => {
          const capture = input.layoutPass?.capture;
          expect(capture).toBeDefined();
          await capture?.spill("page-1", Buffer.from("current"));
          await capture?.spill("page-2", Buffer.from("skipped"));
          return answer(3);
        },
        true,
      );
      expect(detected?.drawingHints).toEqual([[0, 0, 1, 1]]);
      expect(spills()).toHaveLength(2);
      if (phase === "cancel") controller.abort();
      else if (phase === "preparation failure")
        await expect(images.prepare([])).rejects.toThrow("preparation failed");
      else await images.prepare([]);
      if (phase !== "cancel") expect(spills()).toEqual([]);
    } finally {
      await images.dispose();
    }
    expect(spills()).toEqual([]);
  },
);
