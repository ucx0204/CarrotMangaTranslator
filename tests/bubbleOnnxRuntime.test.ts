import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KOHARU_LAYOUT_INPUT_SIZE,
  KOHARU_LAYOUT_MASK_SIZE,
  KOHARU_LAYOUT_ONNX_BYTES,
  KOHARU_LAYOUT_ONNX_FILE,
  KOHARU_LAYOUT_ONNX_SHA256,
  KOHARU_LAYOUT_QUERY_COUNT,
} from "../src/main/bubbleLayout/constants";

const runtimeMocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  ensureRemoteFile: vi.fn(),
  execFile: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("../src/main/logger", () => ({
  logInfo: runtimeMocks.logInfo,
  logWarn: runtimeMocks.logWarn,
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: runtimeMocks.execFile,
}));

vi.mock("../src/main/runtimeSupport/modelDownloads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/main/runtimeSupport/modelDownloads")
    >();
  return { ...actual, ensureRemoteFile: runtimeMocks.ensureRemoteFile };
});

vi.mock("../src/main/runtimeSupport/nativeOnnxRuntime", () => ({
  onnxRuntimeNode: {
    InferenceSession: { create: runtimeMocks.createSession },
    Tensor: class {
      dispose = vi.fn();
      constructor(
        readonly type: string,
        readonly data: Float32Array,
        readonly dims: number[],
      ) {}
    },
  },
}));

beforeEach(() => {
  vi.resetModules();
  runtimeMocks.logInfo.mockReset();
  runtimeMocks.logWarn.mockReset();
  runtimeMocks.execFile.mockReset();
  runtimeMocks.execFile.mockImplementation(
    (_file, _args, _options, callback) => {
      callback(
        null,
        JSON.stringify({
          adapters: [
            {
              deviceId: 0,
              name: "Radeon iGPU",
              luid: "0000000000000001",
              highPerformanceRank: 1,
              dedicatedVideoMemory: 512,
            },
            {
              deviceId: 1,
              name: "NVIDIA dGPU",
              luid: "0000000000000002",
              highPerformanceRank: 0,
              dedicatedVideoMemory: 6144,
            },
          ],
          cudaLuid: "0000000000000002",
        }),
      );
    },
  );
  runtimeMocks.ensureRemoteFile.mockReset();
  runtimeMocks.ensureRemoteFile.mockImplementation(
    async (options: { fileName: string; modelDir: string }) =>
      `${options.modelDir}/${options.fileName}`,
  );
  runtimeMocks.createSession.mockReset();
  runtimeMocks.createSession.mockResolvedValue({
    inputNames: ["input"],
    outputNames: ["dets", "labels", "masks"],
    release: vi.fn(),
  });
});

describe("Text Detector DirectML device-loss recovery (#103)", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  if (!platform) throw new Error("Missing process.platform descriptor");
  const deviceLost = new Error(
    "Non-zero status code returned while running DmlFusedNode_0_0 node. " +
      "DirectML execution failed because of a device-lost / removal-class error. " +
      "ExecuteCommandList HRESULT=0x887A0006",
  );

  beforeEach(() =>
    Object.defineProperty(process, "platform", { value: "win32" }),
  );
  afterEach(() => Object.defineProperty(process, "platform", platform));

  async function setupDetector(failure: Error = deviceLost) {
    type Feeds = { input: { dispose: ReturnType<typeof vi.fn> } };
    const events: string[] = [];
    const gpu = {
      inputNames: ["input"],
      outputNames: ["dets", "labels", "masks"],
      run: vi.fn(async (_feeds: Feeds): Promise<typeof outputs> => {
        throw failure;
      }),
      release: vi.fn(async () => {
        events.push("gpu-released");
      }),
    };
    const outputs = {
      dets: {
        data: new Float32Array(300 * 4),
        dims: [1, 300, 4],
        dispose: vi.fn(),
      },
      labels: {
        data: new Float32Array(300 * 5).fill(-20),
        dims: [1, 300, 5],
        dispose: vi.fn(),
      },
      masks: {
        data: new Proxy({ length: 300 * 480 ** 2 } as ArrayLike<number>, {
          get: (target, key) => (key === "length" ? target.length : 1),
        }),
        dims: [1, 300, 480, 480],
        dispose: vi.fn(),
      },
    };
    outputs.dets.data.set([0.5, 0.5, 0.25, 0.25]);
    outputs.labels.data[0] = 5;
    const cpu = {
      inputNames: ["input"],
      outputNames: ["dets", "labels", "masks"],
      run: vi.fn(async (_feeds: Feeds) => outputs),
      release: vi.fn(async () => undefined),
    };
    runtimeMocks.createSession.mockImplementation(async (_path, options) => {
      if (options.executionProviders[0] === "cpu") {
        events.push("cpu-created");
        return cpu;
      }
      return gpu;
    });
    const { inferNativeLayout } =
      await import("../src/main/bubbleLayout/nativeDetector");
    const sessions = await import("../src/main/bubbleLayout/session");
    const detect = (signal?: AbortSignal) =>
      inferNativeLayout(
        { imageWidth: 240, imageHeight: 360, rgbChw: new Float32Array(3) },
        {
          modelPath: "device-lost.onnx",
          providerPreference: ["dml", "cpu"],
          signal,
        },
      );
    return {
      detect,
      inferNativeLayout,
      gpu,
      cpu,
      outputs,
      events,
      ...sessions,
    };
  }

  describe("DirectML returns the previous page before reporting device loss", () => {
    // Reuse sparse native-sized buffers. Only the first query has a mask.
    const plane = KOHARU_LAYOUT_INPUT_SIZE ** 2;
    const maskPlane = KOHARU_LAYOUT_MASK_SIZE ** 2;
    const masks = new Float32Array(KOHARU_LAYOUT_QUERY_COUNT * maskPlane);
    const a = new Float32Array(3 * plane);
    const b = new Float32Array(3 * plane);
    a.fill(-2, 0, plane / 2);
    b.fill(2, plane / 2, plane);

    async function setupReadback() {
      const runtime = await setupDetector();
      const { outputs, gpu, inferNativeLayout } = runtime;
      masks.fill(1, 0, maskPlane);
      const readback = {
        dets: {
          ...outputs.dets,
          data: outputs.dets.data.slice(),
          dispose: vi.fn(),
        },
        labels: {
          ...outputs.labels,
          data: outputs.labels.data.slice(),
          dispose: vi.fn(),
        },
        masks: { ...outputs.masks, data: masks, dispose: vi.fn() },
      };
      readback.dets.data[0] = 0.375;
      gpu.run.mockResolvedValue(readback);
      const page = (rgbChw: Float32Array, height = 360, signal?: AbortSignal) =>
        inferNativeLayout(
          { imageWidth: 240, imageHeight: height, rgbChw },
          {
            modelPath: "readback.onnx",
            providerPreference: ["dml", "cpu"],
            signal,
          },
        );
      return { ...runtime, readback, page };
    }

    it("retries the first stale page and queued requests on CPU before publishing any stale boxes", async () => {
      const {
        page,
        gpu,
        cpu,
        readback,
        events,
        disposeCachedKoharuLayoutSessions,
      } = await setupReadback();
      const first = await page(a);
      expect(first.executionProvider).toBe("dml");
      expect(first.detections[0].box).toEqual([90, 135, 180, 225]);
      const [affected, queued] = await Promise.all([page(b, 480), page(a)]);
      expect(affected.executionProvider).toBe("cpu");
      expect(affected.detections[0].box).toEqual([180, 180, 240, 300]);
      expect(queued.executionProvider).toBe("cpu");
      expect((await page(b)).executionProvider).toBe("cpu");
      expect(events).toEqual(["gpu-released", "cpu-created"]);
      expect(gpu.run).toHaveBeenCalledTimes(2);
      expect(cpu.run).toHaveBeenCalledTimes(3);
      const staleInput = gpu.run.mock.calls[1][0].input;
      expect(
        cpu.run.mock.calls.some(([feeds]) => feeds.input === staleInput),
      ).toBe(true);
      expect(staleInput.dispose).toHaveBeenCalledOnce();
      for (const output of Object.values(readback))
        expect(output.dispose).toHaveBeenCalledTimes(2);
      await disposeCachedKoharuLayoutSessions();
      expect(gpu.release).toHaveBeenCalledOnce();
      expect(cpu.release).toHaveBeenCalledOnce();
    });

    it("accepts repeated pixels at different source sizes and small changes in each output", async () => {
      const { page, readback, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      const run = async (data: Float32Array, height?: number) =>
        expect((await page(data, height)).executionProvider).toBe("dml");
      await run(a);
      await run(a, 720);
      readback.labels.data[0] += 2 ** -21;
      await run(b);
      readback.dets.data[0] += 2 ** -25;
      await run(a);
      masks[maskPlane - 1] += 2 ** -23;
      await run(b);
      expect(cpu.run).not.toHaveBeenCalled();
      await disposeCachedKoharuLayoutSessions();
    });

    it("does not use empty detections or incomplete input as evidence", async () => {
      const { page, readback, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      readback.labels.data.fill(-20);
      expect((await page(a)).detections).toHaveLength(0);
      expect((await page(b)).detections).toHaveLength(0);
      readback.labels.data[0] = 5;
      readback.dets.data[2] = 0;
      expect((await page(a)).detections).toHaveLength(0);
      expect((await page(b)).detections).toHaveLength(0);
      readback.dets.data[2] = 0.25;
      await page(a);
      await page(new Float32Array(3));
      await page(b);
      expect(cpu.run).not.toHaveBeenCalled();
      await disposeCachedKoharuLayoutSessions();
    });

    it("accepts a blank page followed by an almost identical page", async () => {
      const { page, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      const white = new Float32Array(3 * plane);
      white.fill((1 - 0.485) / 0.229, 0, plane);
      white.fill((1 - 0.456) / 0.224, plane, 2 * plane);
      white.fill((1 - 0.406) / 0.225, 2 * plane);
      await page(white);
      await page(white);
      white.fill(-2, 0, plane / 16);
      expect((await page(white)).executionProvider).toBe("dml");
      expect(cpu.run).not.toHaveBeenCalled();
      await disposeCachedKoharuLayoutSessions();
    });

    it("lets the parser reject incomplete tensors without falling back", async () => {
      const { page, gpu, cpu, readback, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      await page(a);
      gpu.run.mockResolvedValueOnce({
        ...readback,
        masks: { ...readback.masks, data: masks.subarray(0, maskPlane) },
      });
      await expect(page(b)).rejects.toThrow("KoharuLayout masks");
      expect((await page(b)).executionProvider).toBe("dml");
      expect(cpu.run).not.toHaveBeenCalled();
      await disposeCachedKoharuLayoutSessions();
    });

    it("forgets comparisons across session boundaries", async () => {
      const { page, gpu, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      await page(a);
      await disposeCachedKoharuLayoutSessions();
      const fresh = { ...gpu, release: vi.fn(async () => undefined) };
      runtimeMocks.createSession.mockResolvedValueOnce(fresh);
      expect((await page(b)).executionProvider).toBe("dml");
      await disposeCachedKoharuLayoutSessions();
      expect(gpu.release).toHaveBeenCalledOnce();
      expect(fresh.release).toHaveBeenCalledOnce();
      expect(cpu.run).not.toHaveBeenCalled();
    });

    it("disposes a cancelled readback without retiring the session or replaying it", async () => {
      const { page, gpu, cpu, readback, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      const controller = new AbortController();
      await page(a);
      gpu.run.mockImplementationOnce(async () => {
        controller.abort();
        return readback;
      });
      await expect(page(b, 360, controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(gpu.release).not.toHaveBeenCalled();
      for (const output of Object.values(readback))
        expect(output.dispose).toHaveBeenCalledTimes(2);
      expect((await page(b)).executionProvider).toBe("dml");
      expect(cpu.run).not.toHaveBeenCalled();
      await disposeCachedKoharuLayoutSessions();
    });

    it("preserves the stale result and fallback failure as separate causes", async () => {
      const { page, gpu, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      const failure = new Error("CPU inference failed");
      cpu.run.mockRejectedValueOnce(failure);
      await page(a);
      await expect(page(b)).rejects.toMatchObject({
        errors: [{ name: "StaleDirectMlReadbackError" }, failure],
        cause: failure,
      });
      await disposeCachedKoharuLayoutSessions();
      expect(gpu.release).toHaveBeenCalledOnce();
    });

    it("does not start CPU inference if releasing the stale session fails", async () => {
      const { page, gpu, cpu, disposeCachedKoharuLayoutSessions } =
        await setupReadback();
      await page(a);
      const failure = new Error("release failed");
      gpu.release.mockRejectedValueOnce(failure);
      await expect(page(b)).rejects.toMatchObject({
        errors: [{ name: "StaleDirectMlReadbackError" }, failure],
        cause: failure,
      });
      expect(cpu.run).not.toHaveBeenCalled();
      await expect(disposeCachedKoharuLayoutSessions()).rejects.toBeInstanceOf(
        AggregateError,
      );
      expect(gpu.release).toHaveBeenCalledOnce();
    });
  });

  it("replays the same input on CPU and keeps later pages away from the lost device", async () => {
    const {
      detect,
      gpu,
      cpu,
      outputs,
      events,
      disposeCachedKoharuLayoutSessions,
    } = await setupDetector();
    const first = await detect();
    const second = await detect();
    expect(first.executionProvider).toBe("cpu");
    expect(first.detections[0]).toMatchObject({
      label: "text",
      box: [135, 135, 225, 225],
    });
    expect(second).toEqual(first);
    expect(gpu.run).toHaveBeenCalledOnce();
    expect(cpu.run).toHaveBeenCalledTimes(2);
    expect(runtimeMocks.createSession).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["gpu-released", "cpu-created"]);
    const gpuInput = gpu.run.mock.calls[0][0].input;
    expect(cpu.run.mock.calls[0][0].input).toBe(gpuInput);
    expect(gpuInput.dispose).toHaveBeenCalledOnce();
    for (const output of Object.values(outputs))
      expect(output.dispose).toHaveBeenCalledTimes(2);
    await disposeCachedKoharuLayoutSessions();
    expect(gpu.release).toHaveBeenCalledOnce();
    expect(cpu.release).toHaveBeenCalledOnce();
  });

  it("does not run a queued page on a retired GPU session or release it twice", async () => {
    const { detect, gpu, cpu, disposeCachedKoharuLayoutSessions } =
      await setupDetector();
    // High-resolution preprocessing can outlast a polling timeout under coverage.
    // Synchronize on the first inference entering the held GPU session.
    const started = new Promise<(error: Error) => void>((entered) => {
      gpu.run.mockImplementationOnce(
        () => new Promise<never>((_resolve, reject) => entered(reject)),
      );
    });
    const first = detect();
    const failGpu = await started;
    const second = detect();
    await vi.waitFor(() =>
      expect(runtimeMocks.createSession).toHaveBeenCalledOnce(),
    );
    failGpu(deviceLost);
    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.executionProvider)).toEqual([
      "cpu",
      "cpu",
    ]);
    expect(gpu.run).toHaveBeenCalledOnce();
    expect(cpu.run).toHaveBeenCalledTimes(2);
    await disposeCachedKoharuLayoutSessions();
    expect(gpu.release).toHaveBeenCalledOnce();
  });

  it.each([
    new Error("invalid input dimensions"),
    new DOMException("887A0006", "AbortError"),
    new AggregateError([deviceLost], "887A0006"),
  ])(
    "does not turn an unrelated failure or cancellation into CPU processing: %s",
    async (failure) => {
      const { detect, cpu, disposeCachedKoharuLayoutSessions } =
        await setupDetector(failure);
      await expect(detect()).rejects.toBe(failure);
      expect(cpu.run).not.toHaveBeenCalled();
      expect(runtimeMocks.createSession).toHaveBeenCalledOnce();
      await disposeCachedKoharuLayoutSessions();
    },
  );

  it("honors cancellation during a device-lost run", async () => {
    const { detect, gpu, cpu, disposeCachedKoharuLayoutSessions } =
      await setupDetector();
    const controller = new AbortController();
    gpu.run.mockImplementationOnce(async () => {
      controller.abort();
      throw deviceLost;
    });
    await expect(detect(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(cpu.run).not.toHaveBeenCalled();
    expect(runtimeMocks.createSession).toHaveBeenCalledOnce();
    await disposeCachedKoharuLayoutSessions();
    expect(gpu.release).toHaveBeenCalledOnce();
  });

  it("rejects an already queued lease before it can run the retired session", async () => {
    const {
      getKoharuLayoutSession,
      withKoharuSessionLease,
      gpu,
      disposeCachedKoharuLayoutSessions,
    } = await setupDetector();
    const { session } = await getKoharuLayoutSession({
      modelPath: "device-lost.onnx",
      providerPreference: ["dml", "cpu"],
    });
    const queuedRun = vi.fn(async () => undefined);
    const first = withKoharuSessionLease(session, undefined, async () => {
      throw deviceLost;
    });
    const second = withKoharuSessionLease(session, undefined, queuedRun);
    const results = await Promise.allSettled([first, second]);
    expect(results).toEqual([
      { status: "rejected", reason: deviceLost },
      { status: "rejected", reason: deviceLost },
    ]);
    expect(queuedRun).not.toHaveBeenCalled();
    await disposeCachedKoharuLayoutSessions();
    expect(gpu.release).toHaveBeenCalledOnce();
  });

  it("propagates CPU inference failure without retrying the GPU", async () => {
    const { detect, gpu, cpu, disposeCachedKoharuLayoutSessions } =
      await setupDetector();
    const cpuFailure = new Error("CPU allocation failed");
    cpu.run.mockRejectedValueOnce(cpuFailure);
    await expect(detect()).rejects.toMatchObject({
      errors: [deviceLost, cpuFailure],
    });
    expect(gpu.run).toHaveBeenCalledOnce();
    expect(cpu.run).toHaveBeenCalledOnce();
    await disposeCachedKoharuLayoutSessions();
  });

  it("releases CPU outputs if cancellation arrives as fallback inference completes", async () => {
    const { detect, cpu, outputs, disposeCachedKoharuLayoutSessions } =
      await setupDetector();
    const controller = new AbortController();
    cpu.run.mockImplementationOnce(async () => {
      controller.abort();
      return outputs;
    });
    await expect(detect(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    for (const output of Object.values(outputs))
      expect(output.dispose).toHaveBeenCalledOnce();
    await disposeCachedKoharuLayoutSessions();
  });

  it("preserves both device and cleanup failures without starting another provider", async () => {
    const { detect, gpu, cpu, disposeCachedKoharuLayoutSessions } =
      await setupDetector();
    const releaseFailure = new Error("release failed");
    gpu.release.mockRejectedValueOnce(releaseFailure);
    await expect(detect()).rejects.toMatchObject({
      errors: [deviceLost, releaseFailure],
    });
    expect(cpu.run).not.toHaveBeenCalled();
    await expect(disposeCachedKoharuLayoutSessions()).rejects.toBeInstanceOf(
      AggregateError,
    );
    expect(gpu.release).toHaveBeenCalledOnce();
  });

  it.each([
    "0x887A0005",
    "887A0006",
    "0x887a0007",
    "0x887A0020",
    "DXGI_ERROR_DEVICE_REMOVED",
  ])("recognizes the native device-loss code %s", async (code) => {
    const { isKoharuDeviceLostError } =
      await import("../src/main/bubbleLayout/session");
    expect(isKoharuDeviceLostError(new Error(code))).toBe(true);
    expect(isKoharuDeviceLostError({ message: code })).toBe(false);
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("KoharuLayout native ONNX runtime", () => {
  it("downloads only the pinned Koharu model", async () => {
    const dataRoot = resolve("test-data");
    const { ensureKoharuLayoutAssets } =
      await import("../src/main/bubbleLayout/assets");
    const assets = await ensureKoharuLayoutAssets({ dataRoot });
    expect(runtimeMocks.ensureRemoteFile).toHaveBeenCalledTimes(1);
    expect(runtimeMocks.ensureRemoteFile).toHaveBeenCalledWith(
      expect.objectContaining({
        modelDir: resolve(
          dataRoot,
          "models",
          "bubble-layout",
          "koharu-layout-rfdetr-highres-1920",
        ),
        fileName: KOHARU_LAYOUT_ONNX_FILE,
        expectedSha256: KOHARU_LAYOUT_ONNX_SHA256,
        minimumBytes: KOHARU_LAYOUT_ONNX_BYTES,
        maximumBytes: KOHARU_LAYOUT_ONNX_BYTES,
      }),
    );
    expect(assets).toEqual({
      modelPath: `${resolve(
        dataRoot,
        "models",
        "bubble-layout",
        "koharu-layout-rfdetr-highres-1920",
      )}/${KOHARU_LAYOUT_ONNX_FILE}`,
    });
  });

  it("uses DirectML for AMD/NVIDIA/Intel Windows GPUs and falls back only to Koharu CPU", async () => {
    runtimeMocks.createSession
      .mockRejectedValueOnce(new Error("DML unavailable"))
      .mockResolvedValueOnce({
        inputNames: ["input"],
        outputNames: ["dets", "labels", "masks"],
        release: vi.fn(),
      });
    const { getKoharuLayoutSession, resolveKoharuCpuThreadCount } =
      await import("../src/main/bubbleLayout/session");
    const modelPath = resolve("models", "koharu.onnx");
    const first = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["dml", "cpu"],
    });
    const second = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["dml", "cpu"],
    });
    expect(first.provider).toBe("cpu");
    expect(second.session).toBe(first.session);
    expect(runtimeMocks.createSession).toHaveBeenNthCalledWith(
      1,
      modelPath,
      expect.objectContaining({
        executionProviders: [{ name: "dml", deviceId: 0 }],
      }),
    );
    expect(runtimeMocks.createSession).toHaveBeenNthCalledWith(2, modelPath, {
      executionProviders: ["cpu"],
      executionMode: "sequential",
      graphOptimizationLevel: "all",
      intraOpNumThreads: resolveKoharuCpuThreadCount(),
      interOpNumThreads: 1,
      enableMemPattern: true,
    });
    expect(runtimeMocks.createSession).toHaveBeenCalledTimes(2);
  });

  it("retries a transiently unavailable GPU provider after the job releases its sessions", async () => {
    const cpuRelease = vi.fn(async () => undefined);
    const dmlRelease = vi.fn(async () => undefined);
    runtimeMocks.createSession
      .mockRejectedValueOnce(new Error("temporary DML allocation failure"))
      .mockResolvedValueOnce({
        inputNames: ["input"],
        outputNames: ["dets", "labels", "masks"],
        release: cpuRelease,
      })
      .mockResolvedValueOnce({
        inputNames: ["input"],
        outputNames: ["dets", "labels", "masks"],
        release: dmlRelease,
      });
    const { disposeCachedKoharuLayoutSessions, getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    const modelPath = resolve("models", "transient-dml-koharu.onnx");

    const first = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["dml", "cpu"],
    });
    expect(first.provider).toBe("cpu");
    await disposeCachedKoharuLayoutSessions();

    const second = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["dml", "cpu"],
    });
    expect(second.provider).toBe("dml");
    expect(runtimeMocks.createSession).toHaveBeenCalledTimes(3);
    await disposeCachedKoharuLayoutSessions();
    expect(cpuRelease).toHaveBeenCalledOnce();
    expect(dmlRelease).toHaveBeenCalledOnce();
  });

  it("does not turn cancellation into a CPU fallback", async () => {
    let releaseSession: ((value: unknown) => void) | undefined;
    runtimeMocks.createSession.mockImplementationOnce(
      () =>
        new Promise((resolvePromise) => {
          releaseSession = resolvePromise;
        }),
    );
    const controller = new AbortController();
    const { getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    const pending = getKoharuLayoutSession({
      modelPath: resolve("models", "cancelled-koharu.onnx"),
      providerPreference: ["dml", "cpu"],
      signal: controller.signal,
    });

    await vi.waitFor(() => expect(releaseSession).toBeTypeOf("function"));
    controller.abort();
    releaseSession?.({
      inputNames: ["input"],
      outputNames: ["dets", "labels", "masks"],
      release: vi.fn(),
    });

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(runtimeMocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("serializes runs that share a DirectML session", async () => {
    const { withKoharuSessionLease } =
      await import("../src/main/bubbleLayout/session");
    const session = {} as never;
    const events: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const first = withKoharuSessionLease(session, undefined, async () => {
      events.push("first:start");
      await new Promise<void>((resolvePromise) => {
        releaseFirst = resolvePromise;
      });
      events.push("first:end");
    });
    await vi.waitFor(() => expect(events).toEqual(["first:start"]));

    const second = withKoharuSessionLease(session, undefined, async () => {
      events.push("second:start");
      events.push("second:end");
    });
    await Promise.resolve();
    expect(events).toEqual(["first:start"]);

    releaseFirst();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
  });

  it("releases the cached model session and creates a fresh one afterwards", async () => {
    const firstRelease = vi.fn(async () => undefined);
    const secondRelease = vi.fn(async () => undefined);
    runtimeMocks.createSession
      .mockResolvedValueOnce({
        inputNames: ["input"],
        outputNames: ["dets", "labels", "masks"],
        release: firstRelease,
      })
      .mockResolvedValueOnce({
        inputNames: ["input"],
        outputNames: ["dets", "labels", "masks"],
        release: secondRelease,
      });
    const { disposeCachedKoharuLayoutSessions, getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    const modelPath = resolve("models", "disposable-koharu.onnx");

    const first = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["cpu"],
    });
    await expect(disposeCachedKoharuLayoutSessions()).resolves.toBe(true);
    expect(firstRelease).toHaveBeenCalledTimes(1);

    const second = await getKoharuLayoutSession({
      modelPath,
      providerPreference: ["cpu"],
    });
    expect(second.session).not.toBe(first.session);
    expect(runtimeMocks.createSession).toHaveBeenCalledTimes(2);
    await expect(disposeCachedKoharuLayoutSessions()).resolves.toBe(true);
    expect(secondRelease).toHaveBeenCalledTimes(1);
    await expect(disposeCachedKoharuLayoutSessions()).resolves.toBe(false);
  });

  it.each(["cpu", "rocm-transformers", "auto"])(
    "honours the HighRes device preference %s",
    async (computeGpuBackend) => {
      const { disposeCachedKoharuLayoutSessions, getKoharuLayoutSession } =
        await import("../src/main/bubbleLayout/session");
      const useDml =
        process.platform === "win32" && computeGpuBackend !== "cpu";
      const result = await getKoharuLayoutSession({
        modelPath: resolve("models", "default-provider-koharu.onnx"),
        directMl: { computeGpuBackend },
      });
      expect(result.provider).toBe(useDml ? "dml" : "cpu");
      expect(runtimeMocks.createSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining(
          useDml
            ? {
                executionProviders: [{ name: "dml", deviceId: 0 }],
                extra: { ep: { dml: { disable_graph_fusion: "1" } } },
              }
            : { executionProviders: ["cpu"] },
        ),
      );
      await expect(disposeCachedKoharuLayoutSessions()).resolves.toBe(true);
    },
  );
});

describe("KoharuLayout DirectML adapter routing", () => {
  it("maps the high-performance LUID to DXGI's ordinal and caches the selection", async () => {
    const { getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    const options = {
      modelPath: "hybrid.onnx",
      providerPreference: ["dml", "cpu"] as const,
      directMl: { graphicsGpuPreference: "high-performance" as const },
    };
    await getKoharuLayoutSession(options);
    await getKoharuLayoutSession(options);
    expect(runtimeMocks.createSession).toHaveBeenCalledOnce();
    expect(runtimeMocks.execFile).toHaveBeenCalledOnce();
    expect(runtimeMocks.logInfo).toHaveBeenCalledWith(
      "KoharuLayout execution provider ready",
      expect.objectContaining({
        adapter: expect.objectContaining({
          deviceId: 1,
          name: "NVIDIA dGPU",
          luid: "0000000000000002",
        }),
      }),
    );
    expect(runtimeMocks.createSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        executionProviders: [{ name: "dml", deviceId: 1 }],
      }),
    );
  });

  it("maps CUDA 0 to DXGI 1 by LUID, independently of graphics preference", async () => {
    vi.stubEnv("CUDA_DEVICE_ORDER", "PCI_BUS_ID");
    vi.stubEnv("CUDA_VISIBLE_DEVICES", "7");
    const { getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    await getKoharuLayoutSession({
      modelPath: "cuda.onnx",
      providerPreference: ["dml", "cpu"],
      directMl: { computeGpuBackend: "cuda", computeGpuIndex: 0 },
    });
    expect(runtimeMocks.execFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        windowsHide: true,
        timeout: 15_000,
        env: expect.objectContaining({ CUDA_VISIBLE_DEVICES: "0" }),
      }),
      expect.any(Function),
    );
    expect(runtimeMocks.createSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        executionProviders: [{ name: "dml", deviceId: 1 }],
      }),
    );
    expect(runtimeMocks.execFile.mock.calls[0][2].env).not.toHaveProperty(
      "CUDA_DEVICE_ORDER",
    );
  });

  it("creates a separate session after the GPU preference changes", async () => {
    const { getKoharuLayoutSession } =
      await import("../src/main/bubbleLayout/session");
    const options = {
      modelPath: "settings.onnx",
      providerPreference: ["dml", "cpu"] as const,
    };
    await getKoharuLayoutSession({
      ...options,
      directMl: { graphicsGpuPreference: "auto" },
    });
    await getKoharuLayoutSession({
      ...options,
      directMl: { graphicsGpuPreference: "high-performance" },
    });
    expect(
      runtimeMocks.createSession.mock.calls.map(
        (call) => call[1].executionProviders,
      ),
    ).toEqual([[{ name: "dml", deviceId: 0 }], [{ name: "dml", deviceId: 1 }]]);
  });

  it("falls back to CPU once when adapter mapping fails, then retries after disposal", async () => {
    runtimeMocks.execFile.mockImplementation(
      (_file, _args, _options, callback) =>
        callback(new Error("DXGI probe failed")),
    );
    const { getKoharuLayoutSession, disposeCachedKoharuLayoutSessions } =
      await import("../src/main/bubbleLayout/session");
    const options = {
      modelPath: "failure.onnx",
      providerPreference: ["dml", "cpu"] as const,
    };
    expect((await getKoharuLayoutSession(options)).provider).toBe("cpu");
    await getKoharuLayoutSession(options);
    expect(runtimeMocks.execFile).toHaveBeenCalledOnce();
    expect(
      runtimeMocks.createSession.mock.calls[0][1].executionProviders,
    ).toEqual(["cpu"]);
    await disposeCachedKoharuLayoutSessions();
    await getKoharuLayoutSession(options);
    expect(runtimeMocks.execFile).toHaveBeenCalledTimes(2);
  });
});
