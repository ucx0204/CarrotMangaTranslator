import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { prepareIdeogramAssets } from "../src/main/inpainting/ideogramAssets";
import { resolveIdeogramBackend } from "../src/main/inpainting/ideogramBackend";
import type { IdeogramAssetRequest } from "../src/main/inpainting/ideogramEngine";
import {
  runIdeogramLetteringPreview,
  withIdeogramLetteringSession,
} from "../src/main/jobs/ideogramLetteringJob";
import { withLocalInferenceOwner } from "../src/main/runtimeSupport/localInferenceSection";
import { assertIdeogramPlatform } from "../src/main/runtimeSupport/ideogramRuntime";
import {
  ideogramVariant,
  type IdeogramModel,
} from "../src/shared/ideogramModels";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { clipboardChapter } from "./fixtures/blockClipboard";
import { paths } from "./fixtures/environmentBackup";

vi.mock("electron", () => ({
  app: { isPackaged: false, getLocale: () => "ko" },
  BrowserWindow: class {},
  nativeImage: {},
}));

type Probe = NonNullable<Parameters<typeof resolveIdeogramBackend>[4]>;
function hardware(memory = 16): Probe {
  return {
    checkPlatform: (backend) => assertIdeogramPlatform(backend, "win32", "x64"),
    detect: async () => ({
      name: "AMD Radeon",
      vendor: "amd",
      supportsVulkan: true,
      memoryMb: 4096,
      computeCapability: null,
      rtxGeneration: null,
    }),
    memoryAdapters: async (name) => [
      {
        name,
        dedicatedVideoMemory: memory * 1024 ** 3,
        deviceId: 2,
        highPerformanceRank: 0,
        luid: "0000000000000123",
      },
    ],
  };
}

describe("Ideogram saved GPU selection with simulated hardware", () => {
  it("maps the CUDA profiles and forwards physical device checks to engine admission", async () => {
    const probe = hardware();
    for (const backend of [
      undefined,
      "cuda-native",
      "cuda-sm75-experimental",
    ] as const)
      await expect(
        resolveIdeogramBackend(backend, 2, undefined, "q8", probe),
      ).resolves.toBe("cuda");
    for (const unsupported of [
      "rocm-native",
      "zluda-native",
      "cpu-native",
      "metal-native",
    ] as const)
      await expect(
        resolveIdeogramBackend(unsupported, undefined, undefined, "q4", probe),
      ).rejects.toThrow();
    for (const index of [-1, 16, 0.5, Number.NaN])
      await expect(
        resolveIdeogramBackend("cuda-native", index, undefined, "q4", probe),
      ).rejects.toThrow(/번호/);
  });

  it("requires Apple Silicon, macOS 26 and a valid ordinal for Metal", async () => {
    const probe = hardware();
    probe.checkPlatform = (backend) =>
      assertIdeogramPlatform(backend, "darwin", "arm64", "25.1");
    await expect(
      resolveIdeogramBackend("metal-native", 0, undefined, "q8", probe),
    ).resolves.toBe("metal");
    await expect(
      resolveIdeogramBackend("metal-native", 1, undefined, "q4", probe),
    ).rejects.toThrow();
    probe.checkPlatform = (backend) =>
      assertIdeogramPlatform(backend, "darwin", "arm64", "24.4");
    await expect(
      resolveIdeogramBackend("metal-native", undefined, undefined, "q4", probe),
    ).rejects.toThrow(/26/);
  });

  it("uses DXGI capacity for Radeon, rejects unsupported GPUs and honors cancellation between queries", async () => {
    await expect(
      resolveIdeogramBackend("vulkan-native", 0, undefined, "q8", hardware(16)),
    ).resolves.toBe("vulkan");
    await expect(
      resolveIdeogramBackend("vulkan-native", 0, undefined, "q8", hardware(12)),
    ).rejects.toThrow(/메모리/);
    await expect(
      resolveIdeogramBackend("vulkan-native", 0, undefined, "q4", hardware(12)),
    ).resolves.toBe("vulkan");
    const controller = new AbortController();
    const probe = hardware();
    probe.detect = async () => null;
    await expect(
      resolveIdeogramBackend(
        "vulkan-native",
        0,
        controller.signal,
        "q4",
        probe,
      ),
    ).rejects.toThrow(/Radeon/);
    probe.detect = async () => {
      controller.abort();
      return hardware().detect();
    };
    const memory = vi.fn(probe.memoryAdapters);
    await expect(
      resolveIdeogramBackend("vulkan-native", 0, controller.signal, "q4", {
        ...probe,
        memoryAdapters: memory,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(memory).not.toHaveBeenCalled();
  });
});

type Job = Parameters<typeof runIdeogramLetteringPreview>[0];
type Runtime = NonNullable<Parameters<typeof runIdeogramLetteringPreview>[1]>;
function fixture(model: IdeogramModel | "guide" = "ideogram-4.6-q4") {
  const controller = new AbortController();
  const chapter = clipboardChapter();
  const page = chapter.pages[0];
  const job: Job = {
    appPaths: paths(tmpdir()),
    readSettings: vi.fn(async () => ({
      hardware: { computeGpuIndex: 2 },
      inpainting: {
        model: "qwen-image-2.1" as const,
        fluxBackend: "cuda-native" as const,
      },
    })),
    page,
    request: {
      requestId: randomUUID(),
      target: createPageJobTargetSnapshot(chapter.id, page),
      blockIds: [page.blocks[0].id],
      seed: 42,
      variant: model,
    },
    signal: controller.signal,
    progress: vi.fn(),
  };
  const release = vi.fn(async () => {});
  const lease = {
    engine: { modelPath: "", runtimePath: "", runRootDir: "", edit: vi.fn() },
    release,
  };
  const runtime = {
    backend: vi.fn<Runtime["backend"]>(async () => "cuda"),
    releaseIdle: vi.fn(async () => true),
    acquire: vi.fn<Runtime["acquire"]>(async (request) => {
      sendDownloadProgress(request);
      return lease;
    }),
    prepare: vi.fn<Runtime["prepare"]>(
      async (_page, request, signal, options) => {
        options.onProgress?.(0, 1);
        if (request.variant !== "guide") {
          const active = await options.acquire(
            ideogramVariant(request.variant),
            signal,
          );
          try {
            signal.throwIfAborted();
          } finally {
            await active.release();
          }
        }
        options.onProgress?.(1, 1);
        return [];
      },
    ),
  };
  return { controller, job, runtime, lease };
}

function sendDownloadProgress({ onProgress }: IdeogramAssetRequest) {
  onProgress?.({
    progressText: "private",
    detail: "private",
    installLogLine: "private",
    progressMode: "log-only",
  });
  onProgress?.({
    progressText: "private",
    detail: "private",
    progressMode: "indeterminate",
  });
  onProgress?.({
    progressText: "private",
    progressMode: "determinate",
    progressBytes: 3,
    progressTotalBytes: 4,
    progressPercent: 0.75,
  });
}

describe("Ideogram lettering adapter", () => {
  it("loads the production guide on demand and rejects blank lettering before model acquisition", async () => {
    const { job } = fixture("guide");
    const [block] = job.page.blocks;
    job.page = {
      ...job.page,
      blocks: [{ ...block, translatedText: "" }],
    };
    expect(await runIdeogramLetteringPreview(job)).toMatchObject([
      { blockId: block.id, issue: "empty" },
    ]);
    expect(job.readSettings).not.toHaveBeenCalled();
  });

  it("keeps guides offline without reading settings or touching another model", async () => {
    const { job, runtime } = fixture("guide");
    await runIdeogramLetteringPreview(job, runtime);
    expect(job.readSettings).not.toHaveBeenCalled();
    expect(runtime.backend).not.toHaveBeenCalled();
    expect(runtime.releaseIdle).not.toHaveBeenCalled();
    expect(runtime.acquire).not.toHaveBeenCalled();
    const options = runtime.prepare.mock.calls[0][3];
    await expect(options.acquire("q8", job.signal)).rejects.toThrow(/가이드/);
  });

  it("cancels before rendering, reading settings or installing", async () => {
    const { job, runtime, controller } = fixture();
    controller.abort();
    await expect(
      runIdeogramLetteringPreview(job, runtime),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(runtime.prepare).not.toHaveBeenCalled();
    expect(job.readSettings).not.toHaveBeenCalled();
    expect(runtime.acquire).not.toHaveBeenCalled();
  });

  it("rejects an unselected model or a detached cancellation signal before installation", async () => {
    const { job, runtime } = fixture();
    runtime.prepare.mockImplementationOnce(
      async (_page, _request, signal, options) => {
        await expect(options.acquire("q8", signal)).rejects.toThrow(/일치/);
        await expect(
          options.acquire("q4", new AbortController().signal),
        ).rejects.toThrow(/일치/);
        return [];
      },
    );
    await runIdeogramLetteringPreview(job, runtime);
    expect(job.readSettings).not.toHaveBeenCalled();
    expect(runtime.acquire).not.toHaveBeenCalled();
  });

  it("releases a newly acquired engine if reporting progress prevents handoff", async () => {
    const { job, runtime, lease } = fixture();
    job.progress = ({ phase }) => {
      if (phase === "rendering" && runtime.acquire.mock.calls.length)
        throw new Error("progress");
    };
    await expect(runIdeogramLetteringPreview(job, runtime)).rejects.toThrow(
      "progress",
    );
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
    "uses only the chosen %s variant with fixed assets, trusted backend, progress and release",
    async (model) => {
      const { job, runtime, lease } = fixture(model);
      const variant = ideogramVariant(model);
      await runIdeogramLetteringPreview(job, runtime);
      expect(runtime.backend).toHaveBeenCalledExactlyOnceWith(
        "cuda-native",
        2,
        job.signal,
        variant,
      );
      expect(runtime.releaseIdle).toHaveBeenCalledBefore(runtime.acquire);
      expect(runtime.acquire).toHaveBeenCalledExactlyOnceWith({
        variant,
        appPaths: job.appPaths,
        computeGpuIndex: 2,
        backend: "cuda",
        ideogramQ4LowMemory: variant === "q4" ? false : undefined,
        signal: job.signal,
        prepare: prepareIdeogramAssets,
        onProgress: expect.any(Function),
      });
      expect(job.progress).toHaveBeenCalledWith({
        phase: "downloading",
        progressBytes: 3,
        progressTotalBytes: 4,
        progressPercent: 0.75,
      });
      expect(job.progress).toHaveBeenLastCalledWith({
        phase: "rendering",
        completed: 1,
        total: 1,
      });
      expect(JSON.stringify(vi.mocked(job.progress).mock.calls)).not.toContain(
        "private",
      );
      expect(lease.release).toHaveBeenCalledOnce();
    },
  );

  it("reads the lettering preference on each preview independently of erasure", async () => {
    const { job, runtime, lease } = fixture();
    for (const ideogramQ4LowMemory of [true, false]) {
      job.readSettings = async () => ({
        inpainting: {
          model: "qwen-image-2.1",
          fluxBackend: "cuda-sm75-experimental",
          ideogramQ4LowMemory: !ideogramQ4LowMemory,
        },
        ideogramLettering: {
          model: "ideogram-4.6-q4",
          q4LowMemory: ideogramQ4LowMemory,
        },
      });
      await runIdeogramLetteringPreview(job, runtime);
      expect(runtime.acquire).toHaveBeenLastCalledWith(
        expect.objectContaining({
          variant: "q4",
          backend: "cuda",
          ideogramQ4LowMemory,
          prepare: prepareIdeogramAssets,
        }),
      );
    }
    expect(lease.release).toHaveBeenCalledTimes(2);
  });

  it("uses Q4 12 GB for legacy settings even when erasure uses Q4 8 GB", async () => {
    const { job, runtime } = fixture();
    job.readSettings = async () => ({
      inpainting: {
        model: "ideogram-4.6-q4",
        fluxBackend: "cuda-native",
        ideogramQ4LowMemory: true,
      },
    });
    await runIdeogramLetteringPreview(job, runtime);
    expect(runtime.acquire.mock.calls[0][0].ideogramQ4LowMemory).toBe(false);
  });

  it.each([false, true])(
    "honors a one-preview Q4 choice over saved low-memory %s without modifying later previews",
    async (saved) => {
      const { job, runtime, lease } = fixture();
      const inpainting = Object.freeze({
        model: "ideogram-4.6-q8" as const,
        fluxBackend: "cuda-native" as const,
        ideogramQ4LowMemory: saved,
      });
      job.readSettings = async () => ({
        inpainting,
        ideogramLettering: { model: "ideogram-4.6-q4", q4LowMemory: saved },
      });
      const request = { ...job.request, q4LowMemory: !saved };
      await runIdeogramLetteringPreview({ ...job, request }, runtime);
      await runIdeogramLetteringPreview(job, runtime);
      expect(
        runtime.acquire.mock.calls.map(
          ([options]) => options.ideogramQ4LowMemory,
        ),
      ).toEqual([!saved, saved]);
      for (const [options] of runtime.acquire.mock.calls)
        expect(options).toMatchObject({
          variant: "q4",
          backend: "cuda",
          prepare: prepareIdeogramAssets,
        });
      expect(lease.release).toHaveBeenCalledTimes(2);
      expect(inpainting.ideogramQ4LowMemory).toBe(saved);
    },
  );

  it("rejects a low-memory request if the resolved device differs from the saved choice", async () => {
    const { job, runtime } = fixture();
    job.request.q4LowMemory = true;
    runtime.backend.mockResolvedValueOnce("metal");
    await expect(runIdeogramLetteringPreview(job, runtime)).rejects.toThrow(
      "이 기기에서는 Q4(8GB)를 사용할 수 없습니다.",
    );
    expect(runtime.releaseIdle).not.toHaveBeenCalled();
    expect(runtime.acquire).not.toHaveBeenCalled();
  });

  it.each(["metal", "vulkan"] as const)(
    "rejects explicit low memory on %s without starting another engine, leaving legacy requests alone",
    async (backend) => {
      const { job, runtime } = fixture();
      job.readSettings = async () => ({
        inpainting: {
          fluxBackend: backend === "metal" ? "metal-native" : "vulkan-native",
          ideogramQ4LowMemory: true,
        },
      });
      runtime.backend.mockResolvedValue(backend);
      const request = { ...job.request, q4LowMemory: true };
      await expect(
        runIdeogramLetteringPreview({ ...job, request }, runtime),
      ).rejects.toThrow("이 기기에서는 Q4(8GB)를 사용할 수 없습니다.");
      expect(runtime.backend).not.toHaveBeenCalled();
      expect(runtime.releaseIdle).not.toHaveBeenCalled();
      expect(runtime.acquire).not.toHaveBeenCalled();
      await runIdeogramLetteringPreview(job, runtime);
      expect(runtime.acquire).toHaveBeenCalledOnce();
      expect(runtime.acquire.mock.calls[0][0]).toMatchObject({
        variant: "q4",
        backend,
        ideogramQ4LowMemory: undefined,
      });
    },
  );

  it.each(["guide", "ideogram-4.6-q8"] as const)(
    "rejects a misplaced Q4 preference for %s before preparing any assets",
    async (variant) => {
      const { job, runtime } = fixture(variant);
      job.request.q4LowMemory = false;
      await expect(runIdeogramLetteringPreview(job, runtime)).rejects.toThrow(
        /버전/,
      );
      expect(runtime.prepare).not.toHaveBeenCalled();
      expect(job.readSettings).not.toHaveBeenCalled();
      expect(runtime.acquire).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "reports GPU waits with current block counts and suppresses stale readiness after cancellation (%s)",
    async (cancel) => {
      const { job, runtime, controller, lease } = fixture();
      const counts = { completed: 2, total: 5 };
      const waits = ["memory", "inference", "telemetry"] as const;
      runtime.prepare.mockImplementationOnce(
        async (_page, _request, signal, options) => {
          options.onProgress?.(counts.completed, counts.total);
          const active = await options.acquire("q4", signal);
          try {
            const { onProgress } = runtime.acquire.mock.calls[0][0];
            const log = {
              progressText: "private",
              detail: "private",
              progressMode: "log-only" as const,
            };
            for (const gpuStatus of waits) onProgress?.({ ...log, gpuStatus });
            onProgress?.(log);
            if (cancel) controller.abort();
            onProgress?.({ ...log, gpuStatus: "ready" });
            signal.throwIfAborted();
            return [];
          } finally {
            await active.release();
          }
        },
      );
      const result = runIdeogramLetteringPreview(job, runtime);
      if (cancel)
        await expect(result).rejects.toMatchObject({ name: "AbortError" });
      else await result;
      const events = vi.mocked(job.progress).mock.calls.map(([event]) => event);
      expect(
        events.slice(events.findIndex((event) => event.phase === "waiting")),
      ).toEqual([
        ...waits.map((gpuWaitReason) => ({
          phase: "waiting",
          gpuWaitReason,
          ...counts,
        })),
        ...(cancel ? [] : [{ phase: "rendering", ...counts }]),
      ]);
      expect(lease.release).toHaveBeenCalledOnce();
    },
  );

  it("skips installation entirely when there are no eligible blocks", async () => {
    const { job, runtime } = fixture();
    runtime.prepare.mockImplementationOnce(
      async (_page, _request, _signal, options) => {
        options.onProgress?.(0, 0);
        return [];
      },
    );
    await runIdeogramLetteringPreview(job, runtime);
    expect(runtime.acquire).not.toHaveBeenCalled();
    expect(job.readSettings).not.toHaveBeenCalled();
  });

  it("rechecks cancellation before acquisition and releases a late lease", async () => {
    const first = fixture();
    first.runtime.releaseIdle.mockImplementationOnce(async () => {
      first.controller.abort();
      return true;
    });
    await expect(
      runIdeogramLetteringPreview(first.job, first.runtime),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(first.runtime.acquire).not.toHaveBeenCalled();
    const late = fixture();
    late.runtime.acquire.mockImplementationOnce(async (request) => {
      late.controller.abort();
      sendDownloadProgress(request);
      return late.lease;
    });
    await expect(
      runIdeogramLetteringPreview(late.job, late.runtime),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(late.lease.release).toHaveBeenCalledOnce();
    expect(late.job.progress).toHaveBeenLastCalledWith({ phase: "preparing" });
  });
});

describe("Ideogram lettering session", () => {
  it("rejects a delayed SFX model request between pages and after releasing the worker", async () => {
    const { job, runtime, lease } = fixture();
    runtime.prepare.mockResolvedValueOnce([]);
    await withIdeogramLetteringSession(
      job.signal,
      async (render) => {
        await render(job);
        const skipped = runtime.prepare.mock.calls[0][3];
        await expect(skipped.acquire("q4", job.signal)).rejects.toThrow(
          /작업이 끝났습니다/,
        );
        expect(job.readSettings).not.toHaveBeenCalled();
        expect(runtime.acquire).not.toHaveBeenCalled();
        await render(job);
      },
      runtime,
      "sfx",
    );
    const finished = runtime.prepare.mock.calls[1][3];
    await expect(finished.acquire("q4", job.signal)).rejects.toThrow(
      /작업이 끝났습니다/,
    );
    expect(job.readSettings).toHaveBeenCalledOnce();
    expect(runtime.acquire).toHaveBeenCalledOnce();
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it("does not acquire an idle worker and rejects detached, concurrent or incompatible pages", async () => {
    const { job, runtime, lease } = fixture();
    let detached: (() => Promise<unknown>) | undefined;
    await withIdeogramLetteringSession(
      job.signal,
      async (render) => {
        detached = () => render(job);
      },
      runtime,
    );
    await expect(detached?.()).rejects.toThrow(/상태/);
    expect(runtime.acquire).not.toHaveBeenCalled();
    await withIdeogramLetteringSession(
      job.signal,
      async (render) => {
        const first = render(job);
        await expect(render(job)).rejects.toThrow(/상태/);
        await first;
        await expect(
          render({ ...job, signal: new AbortController().signal }),
        ).rejects.toThrow(/상태/);
        for (const patch of [
          { request: { ...job.request, variant: "ideogram-4.6-q8" } },
          { request: { ...job.request, variant: "guide" } },
          { request: { ...job.request, q4LowMemory: true } },
          { appPaths: { ...job.appPaths, dataRoot: "another" } },
        ] as const)
          await expect(render({ ...job, ...patch })).rejects.toThrow(/일치/);
        await render(job);
      },
      runtime,
    );
    expect(runtime.prepare).toHaveBeenCalledTimes(2);
    expect(runtime.acquire).toHaveBeenCalledOnce();
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it("blocks another inference owner until final native release has finished", async () => {
    const f = fixture();
    const other = fixture("ideogram-4.6-q8");
    let next: ReturnType<typeof runIdeogramLetteringPreview> | undefined;
    const events: string[] = [];
    f.lease.release.mockImplementationOnce(async () => {
      await Promise.resolve();
      events.push("released");
    });
    other.runtime.releaseIdle.mockImplementationOnce(async () => {
      events.push("other owner");
      return true;
    });
    await withLocalInferenceOwner("sfx", () =>
      withIdeogramLetteringSession(
        f.job.signal,
        async (render) => {
          await render(f.job);
          next = withLocalInferenceOwner("new", () =>
            runIdeogramLetteringPreview(other.job, other.runtime),
          );
          await render(f.job);
          expect(other.runtime.acquire).not.toHaveBeenCalled();
        },
        f.runtime,
      ),
    );
    await next;
    expect(events).toEqual(["released", "other owner"]);
    expect(f.runtime.releaseIdle).toHaveBeenCalledOnce();
  });

  it("stops and releases the worker if a chapter is cancelled between pages", async () => {
    const { job, runtime, lease, controller } = fixture();
    await expect(
      withIdeogramLetteringSession(
        job.signal,
        async (render) => {
          await render(job);
          controller.abort();
          await render(job);
        },
        runtime,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(runtime.prepare).toHaveBeenCalledOnce();
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it("does not repeatedly load a failed model for the following pages", async () => {
    const { job, runtime, lease } = fixture();
    runtime.acquire.mockRejectedValueOnce(new Error("native start failed"));
    await withIdeogramLetteringSession(
      job.signal,
      async (render) => {
        await expect(render(job)).rejects.toThrow("native start failed");
        await expect(render(job)).rejects.toThrow("native start failed");
      },
      runtime,
    );
    expect(runtime.acquire).toHaveBeenCalledOnce();
    expect(lease.release).not.toHaveBeenCalled();
    await runIdeogramLetteringPreview(job, runtime);
    expect(runtime.acquire).toHaveBeenCalledTimes(2);
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it("reports cancellation during shutdown and propagates cleanup failures", async () => {
    const first = fixture();
    first.lease.release.mockImplementationOnce(async () => {
      first.controller.abort();
    });
    await expect(
      runIdeogramLetteringPreview(first.job, first.runtime),
    ).rejects.toMatchObject({ name: "AbortError" });
    const second = fixture();
    second.lease.release.mockRejectedValueOnce(new Error("cleanup failed"));
    await expect(
      runIdeogramLetteringPreview(second.job, second.runtime),
    ).rejects.toThrow("cleanup failed");
    expect(second.lease.release).toHaveBeenCalledOnce();
  });
});
