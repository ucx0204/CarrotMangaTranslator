import { nativeImage } from "electron";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as gpu from "../src/main/gpuInfo";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";
import { InferenceUtilityProcess } from "../src/main/runtimeSupport/inferenceUtilityProcess";
import { withModelWorkload } from "../src/main/runtimeSupport/modelWorkload";
import * as crops from "../src/main/inpainting/fluxCropIO";
import * as runner from "../src/main/inpainting/fluxEngineRunner";
import type {
  InpaintingEngine,
  InpaintingRuntimeProgress,
} from "../src/main/inpainting/inpaintingEngine";
import { acquireInpaintingEngine } from "../src/main/inpainting/inpaintingEnginePool";
import * as runtime from "../src/main/inpainting/qwenControlRuntime";
import { qwenImageModelAssets } from "../src/main/inpainting/qwenImageAssets";
import {
  acquireQwenInpaintingEngine,
  disposeCachedQwenInpaintingEngine,
} from "../src/main/inpainting/qwenImageEngine";
import {
  prepareQwenAsset,
  reportQwenProgress,
  withQwenProgress,
} from "../src/main/inpainting/qwenImageProgress";
import * as workers from "../src/main/inpainting/qwenImageWorker";
import { QwenJacketVerifier } from "../src/main/inpainting/qwenJacketVerifier";
import { paths, temp } from "./fixtures/environmentBackup";

vi.mock("electron", async () => ({
  app: { isPackaged: false },
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const releases: Array<() => void> = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await disposeCachedQwenInpaintingEngine("fixture");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function sampleTransfer(progressTotalBytes: number) {
  return {
    progressMode: "determinate",
    progressText: "download",
    progressBytes: 12,
    progressTotalBytes,
    progressPercent: 12 / progressTotalBytes,
    progressBytesPerSecond: 4,
  } as const;
}
const transfer = sampleTransfer(qwenImageModelAssets.turbo.bytes);
const ready = { progressMode: "log-only", assetsReady: true };
type Report = (event: InpaintingRuntimeProgress) => void;

async function fixture() {
  const root = await temp();
  const options = {
    appPaths: paths(root),
    fluxBackend: "cuda-native" as const,
  };
  await writeFile(join(root, "qwen-image-control-worker.py"), "");
  vi.stubGlobal("process", { ...process, platform: "win32", arch: "x64" });
  vi.spyOn(gpu, "queryNvidiaGpuInfo").mockResolvedValue({
    name: "fixture",
    memoryMb: 0,
    rtxGeneration: null,
    computeCapability: 8,
    nvidiaUuid: "GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  });
  vi.spyOn(runtime, "supportsQwenControlRuntime").mockResolvedValue(true);
  vi.spyOn(runtime, "ensureQwenControlRuntime").mockResolvedValue({
    executable: "unused",
    comfy: root,
    nodeDirectory: root,
    packageDirectory: root,
  });
  vi.spyOn(runtime, "qwenKoffiPath").mockReturnValue("unused");
  const remote = vi
    .spyOn(downloads, "ensureRemoteFile")
    .mockImplementation(async ({ fileName, onProgress }) => {
      onProgress?.({ progressMode: "log-only", progressText: "cached" });
      return join(root, fileName);
    });
  const worker = vi.spyOn(workers, "QwenImageWorker");
  const launch = () => worker.mock.calls[0][0];
  const run = vi
    .spyOn(runner, "runFluxInpaint")
    .mockImplementation(async ({ runOptions }) => {
      await launch().control?.getTurbo?.(runOptions.signal);
    });
  async function borrow(onProgress?: Report, signal?: AbortSignal) {
    const lease = await acquireQwenInpaintingEngine({
      ...options,
      onProgress,
      signal,
    });
    releases.push(lease.release);
    return lease.engine;
  }
  return { worker, launch, run, remote, borrow, options };
}

function crop(engine: InpaintingEngine, signal?: AbortSignal) {
  return engine.inpaint(Buffer.alloc(4), 1, 1, new Uint8Array([1]), [], {
    signal,
  });
}

it("limits a reviewed sound check to its own use of a shared worker", async () => {
  const f = await fixture();
  const engine = await f.borrow();
  const routes: unknown[] = [];
  f.run.mockImplementation(async ({ getWorker }) => {
    routes.push(getWorker());
  });
  await crop(engine);
  await engine.inpaint(Buffer.alloc(4), 1, 1, new Uint8Array([1]), [], {
    verifySoundLettering: true,
  });
  await crop(engine);
  const worker = routes[0] as workers.QwenImageWorker;
  expect(routes[1]).toBe(worker.reviewedSound);
  expect(routes[2]).toBe(worker);
  expect(f.worker).toHaveBeenCalledOnce();
});

it("routes lazy Turbo to the borrower of a warm worker, releasing the bar after transfer", async () => {
  const f = await fixture();
  const initial = vi.fn(),
    current = vi.fn();
  await f.borrow(initial);
  expect(initial).toHaveBeenLastCalledWith(expect.objectContaining(ready));
  initial.mockClear();
  const next = await f.borrow(current);
  expect(f.worker).toHaveBeenCalledOnce();
  let late: Report | undefined;
  f.remote.mockClear().mockImplementationOnce(async ({ onProgress }) => {
    late = onProgress;
    onProgress?.(transfer);
    return "turbo";
  });
  await crop(next);
  expect(current.mock.calls.map(([event]) => event)).toMatchObject([
    { ...transfer, progressText: expect.any(String) },
    ready,
  ]);
  late?.(transfer);
  await crop(next);
  expect(f.remote).toHaveBeenCalledOnce();
  expect(current).toHaveBeenCalledTimes(2);
  expect(initial).not.toHaveBeenCalled();
});

it("returns from a failed optional transfer to Q8 on the current page", async () => {
  const f = await fixture();
  const report = vi.fn();
  const engine = await f.borrow(report);
  report.mockClear();
  f.remote.mockImplementationOnce(async ({ onProgress }) => {
    onProgress?.(transfer);
    throw new Error("offline");
  });
  await crop(engine);
  expect(report.mock.calls.map(([event]) => event)).toMatchObject([
    { progressBytes: 12 },
    ready,
    { progressMode: "log-only", detail: expect.stringContaining("Q8") },
  ]);
});

it("does not replace cancellation with a late update and lets a later lease retry from cache", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const first = vi.fn(),
    next = vi.fn();
  const engine = await f.borrow(first);
  first.mockClear();
  f.remote.mockImplementationOnce(async ({ onProgress, signal }) => {
    onProgress?.(transfer);
    controller.abort();
    onProgress?.(transfer);
    signal?.throwIfAborted();
    return "unreachable";
  });
  await expect(crop(engine, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(first).toHaveBeenCalledOnce();
  await crop(await f.borrow(next));
  expect(next.mock.calls.map(([event]) => event)).toEqual([
    { progressMode: "log-only", progressText: "cached" },
  ]);
  expect(first).toHaveBeenCalledOnce();
});

it("keeps queued GPU notices with their own lease and ignores a cancelled waiter", async () => {
  const f = await fixture();
  const a = vi.fn(),
    b = vi.fn(),
    cancelled = vi.fn();
  const first = await f.borrow(a);
  const second = await f.borrow(b);
  const controller = new AbortController();
  const waiting = await f.borrow(cancelled, controller.signal);
  a.mockClear();
  const stopped = new Error("stop after queued input, before native work");
  const read = vi
    .spyOn(crops, "readNativeCropInputs")
    .mockImplementation(async (path) => {
      await Promise.resolve();
      f.launch().status?.(path === "1" ? "memory" : "inference");
      throw stopped;
    });
  let index = 0;
  f.run.mockImplementation(async ({ getWorker, runOptions }) => {
    const input = String(++index);
    await expect(
      getWorker().inpaint(
        {
          input,
          mask: "mask",
          output: "out",
          steps: 1,
          strength: 1,
          maxPixels: 1,
          maskPadding: 0,
        },
        runOptions.signal,
      ),
    ).rejects.toBe(stopped);
  });
  const tasks = [crop(first), crop(second), crop(waiting)];
  controller.abort();
  await Promise.all(tasks);
  expect(read).toHaveBeenCalledTimes(3);
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledOnce();
  expect(a.mock.calls[0][0].detail).not.toBe(b.mock.calls[0][0].detail);
  expect(cancelled).not.toHaveBeenCalled();
});

it("rebinds a grouped workload for verifier download and for a child with no reporter", async () => {
  const f = await fixture();
  const initial = vi.fn(),
    current = vi.fn();
  const signal = new AbortController().signal;
  const verifier = new QwenJacketVerifier(f.options.appPaths.dataRoot);
  const verification = sampleTransfer(qwenImageModelAssets.verifier.bytes);
  const image = nativeImage.createFromBitmap(Buffer.alloc(960 * 32 * 4), {
    width: 960,
    height: 32,
  });
  vi.spyOn(InferenceUtilityProcess.prototype, "run").mockResolvedValue({
    dims: [1, 1, 1, 1],
    data: new Float32Array(1),
  });
  f.run.mockImplementation(async () => {
    await verifier.lines(image, signal);
    f.launch().status?.("memory");
  });
  const acquire = vi.fn(acquireQwenInpaintingEngine);
  const borrow = (onProgress?: Report) =>
    acquireInpaintingEngine(
      { ...f.options, model: "qwen-image-2.1", signal, onProgress },
      {
        qwen: { acquire, dispose: disposeCachedQwenInpaintingEngine },
        acquireFlux: vi.fn(),
        acquireKoharu: vi.fn(),
        totalMemoryBytes: vi.fn(),
        disposeFlux: vi.fn(),
        disposeKoharu: vi.fn(),
      },
    );
  try {
    await withModelWorkload("inpainting", signal, async () => {
      await (await borrow(initial)).release();
      initial.mockClear();
      f.remote.mockClear().mockImplementationOnce(async ({ onProgress }) => {
        onProgress?.(verification);
        return "verifier";
      });
      for (const report of [current, undefined]) {
        const child = await borrow(report);
        try {
          await crop(child.engine);
        } finally {
          await child.release();
        }
      }
    });
    expect(acquire).toHaveBeenCalledOnce();
    expect(f.remote).toHaveBeenCalledOnce();
    expect(initial).not.toHaveBeenCalled();
    expect(current.mock.calls.map(([event]) => event)).toMatchObject([
      { ...verification, progressText: expect.any(String) },
      ready,
      { progressMode: "log-only", detail: expect.any(String) },
    ]);
  } finally {
    await verifier.dispose();
  }
});

it("ignores events without a live crop and drops work retained by a persistent process", async () => {
  const report = vi.fn();
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let completion: Promise<void> | undefined;
  await withQwenProgress(report, async () => {
    completion = pending.then(() => reportQwenProgress(transfer));
  });
  resume();
  await completion;
  await prepareQwenAsset(async ({ onProgress }) => {
    onProgress(transfer);
    return "warmup";
  }, "fixture");
  expect(report).not.toHaveBeenCalled();
});
