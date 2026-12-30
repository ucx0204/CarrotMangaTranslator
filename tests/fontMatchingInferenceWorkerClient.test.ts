import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import type { AutoMatchActiveCandidateSelection } from "../src/main/pipeline/autoMatchActiveCatalogTypes";
import type {
  FontMatchingPageInferencePort,
  FontMatchingPageInferenceRequest,
} from "../src/main/pipeline/fontMatchingPagePixelInferenceTypes";
import { USER_PAGE_FONT_MATCHING_BOUNDARY } from "../src/main/pipeline/fontMatchingPagePixelInferenceTypes";
import type { FontMatchingRasterPage } from "../src/main/pipeline/fontMatchingPagePixelPreprocessing";
import type { FontMatchingRuntimeArtifactStatus } from "../src/main/pipeline/fontMatchingRuntimeArtifactStatus";
import type { FontMatchingWorkerInboundMessage } from "../src/main/pipeline/fontMatchingInferenceWorker";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { AutomaticFontCandidate } from "../src/shared/fontMatchingTypes";
import type { OverlayItem } from "../src/main/pipeline/types";
import { makeAutomaticFontCandidate } from "./helpers/automaticFontCandidate";
import * as pageImage from "../src/main/fontMatchingPageImage";

/**
 * node:worker_threads 를 in-process EventEmitter 기반 FakeWorker 로 치환해
 * 워커 클라이언트의 init/infer/cancel 프로토콜과 폴백/abort 동작을 검증한다.
 * FakeWorker 는 실제 워커 스레드를 띄우지 않고 postMessage/emit("message") 로
 * 클라이언트의 메시지 핸드셰이크를 시뮬레이션한다. 정적 플래그로 스폰/init/infer
 * 실패 시나리오를 제어한다.
 */
const { FakeWorker } = vi.hoisted(() => {
  type Listener = (payload: unknown) => void;
  class FakeWorker {
    static instances: FakeWorker[] = [];
    /** 다음 생성자 호출이 throw 하도록(스폰 실패 폴백 검증). */
    static failSpawn = false;
    /** 다음 init 을 init-error 로 응답(init 실패 폴백 검증). */
    static failNextInit = false;
    /**
     * 다음 init에서 ready/init-error 대신 error 또는 exit 이벤트로 워커가
     * 죽는다(runInit error/exit 미처리 시 Promise 영원히 pending → 90초 타임아웃
     * 조용히 삼켜짐 회귀 검증).
     */
    static crashBeforeInit: "error" | "exit" | null = null;
    /** ready 응답 직후 같은 tick에 종료되는 초기화 경합 회귀 검증. */
    static exitAfterReady = false;
    /** infer 에 자동 응답하지 않음(abort 검증용 대기). */
    static holdInfer = false;
    public posted: FontMatchingWorkerInboundMessage[] = [];
    public inferTransfer: ArrayBuffer[] = [];
    public terminateCount = 0;
    public readonly scriptPath: string;
    private stopped = false;
    private listeners = new Map<string, Set<Listener>>();
    constructor(scriptPath: string) {
      this.scriptPath = scriptPath;
      if (FakeWorker.failSpawn) {
        FakeWorker.failSpawn = false;
        throw new Error("FakeWorker spawn failure.");
      }
      FakeWorker.instances.push(this);
    }
    on(event: string, listener: Listener): this {
      let set = this.listeners.get(event);
      if (!set) {
        set = new Set();
        this.listeners.set(event, set);
      }
      set.add(listener);
      return this;
    }
    off(event: string, listener: Listener): this {
      this.listeners.get(event)?.delete(listener);
      return this;
    }
    emit(event: string, payload: unknown): boolean {
      if (event === "exit") this.stopped = true;
      const set = this.listeners.get(event);
      if (!set) return false;
      for (const listener of set) listener(payload);
      return true;
    }
    postMessage(
      data: FontMatchingWorkerInboundMessage,
      transfer: ArrayBuffer[] = [],
    ): void {
      if (this.stopped) return;
      if (data.type === "infer") this.inferTransfer = transfer;
      this.posted.push(data);
      if (data.type === "init") {
        const id = data.id;
        const fail = FakeWorker.failNextInit;
        const crash = FakeWorker.crashBeforeInit;
        FakeWorker.failNextInit = false;
        FakeWorker.crashBeforeInit = null;
        queueMicrotask(() => {
          if (crash === "error") {
            this.emit("error", new Error("worker died before ready"));
          } else if (crash === "exit") {
            this.emit("exit", 1);
          } else if (fail) {
            this.emit("message", {
              type: "init-error",
              id,
              error: { name: "Error", message: "boom" },
            });
          } else {
            this.emit("message", {
              type: "ready",
              id,
              status: readyStatus(),
              backend: data.backend ?? "wasm",
            });
            if (FakeWorker.exitAfterReady) {
              FakeWorker.exitAfterReady = false;
              this.emit("exit", 0);
            }
          }
        });
      } else if (data.type === "infer" && !FakeWorker.holdInfer) {
        const id = data.id;
        queueMicrotask(() =>
          this.emit("message", {
            type: "infer-done",
            id,
            ok: true as const,
            result: new Map(),
          }),
        );
      }
    }
    async terminate(): Promise<void> {
      this.stopped = true;
      this.terminateCount += 1;
    }
  }
  function readyStatus(): FontMatchingRuntimeArtifactStatus {
    return {
      state: "ready",
      automaticMutationAllowed: true,
      semanticBootstrapAllowed: false,
      modelVersion: "font-matching-runtime-v1-toy",
      catalogVersion: "active-catalog-toy",
      candidateIds: ["dohyeon", "jua", "gaegu"],
      candidateOrderSha256: "a".repeat(64),
      calibration: { temperature: 1, noneThreshold: 0.5 },
      policy: {
        automaticMutation: {
          minimumAutomaticConfidence: 0.86,
          minimumRoleConfidence: 0.82,
          minimumIntentionalOverrideConfidence: 0.86,
          intentionalOverrideMinimumScoreMargin: 0.1,
        },
        chapterPrior: {
          maximumScoreContribution: 0.06,
          minimumAnchorEvidenceCount: 2,
          localOverrideMinimumScoreMargin: 0.1,
        },
      },
    };
  }
  return { FakeWorker };
});

vi.mock("node:worker_threads", () => ({ Worker: FakeWorker }));

const { createWorkerFontMatchingPageInferencePort } =
  await import("../src/main/pipeline/fontMatchingInferenceWorkerClient");
const { createLocalFontMatchingPageInferencePort } =
  await import("../src/main/pipeline/localInferenceRuntimePort");

afterEach(() => {
  vi.unstubAllEnvs();
  FakeWorker.instances.length = 0;
  FakeWorker.failSpawn = false;
  FakeWorker.failNextInit = false;
  FakeWorker.crashBeforeInit = null;
  FakeWorker.exitAfterReady = false;
  FakeWorker.holdInfer = false;
});

const PATHS: Pick<AppPaths, "dataRoot" | "runtimeDir"> = {
  runtimeDir: "/fake/runtime",
  dataRoot: "/fake/data",
};

function candidates(): AutomaticFontCandidate[] {
  return ["dohyeon", "jua", "gaegu"].map((fontId, index) =>
    makeAutomaticFontCandidate({
      fontId,
      source: "built-in",
      unicodeRanges: [[0, 0x10ffff]],
      preferenceRank: index,
      defaultFont: index === 0,
      serif: index % 2 === 0,
      weight: 100 + index * 100,
      width: 1 + index,
    }),
  );
}

function selection(): Pick<
  AutoMatchActiveCandidateSelection,
  "candidates" | "installedCandidates"
> {
  return {
    candidates: candidates(),
    installedCandidates: [],
  };
}

function makeRaster(): FontMatchingRasterPage {
  const width = 100;
  const height = 100;
  const bgra = new Uint8Array(width * height * 4).fill(255);
  return { width, height, bgra };
}

function makePage(): MangaPage {
  return {
    id: "page-1",
    name: "001.png",
    imagePath: "001.png",
    dataUrl: "",
    width: 100,
    height: 100,
    blocks: [],
    analysisStatus: "idle",
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
  };
}

function makeItem(): OverlayItem {
  return {
    id: 1,
    type: "nonsolid",
    textRole: "sound",
    fontRole: "sfx_impact",
    fontRoleConfidence: 0.98,
    bbox: { x: 10, y: 10, w: 80, h: 80 },
    jp: "ドン",
    ko: "쾅",
    confidence: 1,
  };
}

function makeRequest(
  overrides: Partial<FontMatchingPageInferenceRequest> = {},
): FontMatchingPageInferenceRequest {
  return {
    page: makePage(),
    blocks: [{ blockId: "block-1", item: makeItem() }],
    candidates: candidates(),
    targetLanguage: "ko",
    boundary: USER_PAGE_FONT_MATCHING_BOUNDARY,
    ...overrides,
  };
}

type PortOverrides = {
  resolveWorkerScript?: () => string;
  loadRaster?: (
    page: MangaPage,
    signal?: AbortSignal,
  ) => Promise<FontMatchingRasterPage>;
  resolveWasmAssets?: () => Promise<{
    wasmBinaryPath: string;
    wasmModulePath: string;
  }>;
  createFallbackPort?: () => FontMatchingPageInferencePort;
  reportInfo?: (message: string, detail: unknown) => void;
  reportWarning?: (message: string, detail: unknown) => void;
};

function workerOptions(overrides: PortOverrides = {}) {
  return {
    paths: PATHS,
    loadSelection: () => selection(),
    resolveWorkerScript:
      overrides.resolveWorkerScript ?? (() => "/fake/worker.js"),
    loadRaster: overrides.loadRaster ?? (async () => makeRaster()),
    resolveWasmAssets:
      overrides.resolveWasmAssets ??
      (async () => ({
        wasmBinaryPath: "/fake.wasm",
        wasmModulePath: "/fake.mjs",
      })),
    createFallbackPort: overrides.createFallbackPort,
    reportInfo: overrides.reportInfo,
    reportWarning: overrides.reportWarning,
  };
}

function makePort(
  overrides: PortOverrides = {},
): FontMatchingPageInferencePort {
  return createWorkerFontMatchingPageInferencePort(workerOptions(overrides));
}

describe("font matching worker client protocol", () => {
  it.runIf(process.platform === "win32")(
    "replaces a live DirectML worker once, joins cleanup and scopes recovery to this job",
    async () => {
      vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", "dml");
      const reportInfo = vi.fn();
      const job = createLocalFontMatchingPageInferencePort(
        workerOptions({ reportInfo }),
      );
      const other = createLocalFontMatchingPageInferencePort(workerOptions());
      const cleanup = deferredAssets();
      try {
        await job.inferPage(makeRequest());
        const prior = FakeWorker.instances[0];
        const terminate = vi
          .spyOn(prior, "terminate")
          .mockImplementationOnce(async () => void (await cleanup.promise));
        const first = job.avoidDirectMl();
        const repeated = job.avoidDirectMl();
        const page = job.inferPage(makeRequest());
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(FakeWorker.instances).toHaveLength(1);
        expect(terminate).toHaveBeenCalledOnce();
        cleanup.resolve();
        await Promise.all([first, repeated, page]);
        await job.inferPage(makeRequest());
        await other.inferPage(makeRequest());
        expect(FakeWorker.instances).toHaveLength(3);
        const [, cpu, untouched] = FakeWorker.instances;
        expect(cpu.posted[0]).toMatchObject({ type: "init", backend: "cpu" });
        expect(cpu.posted.map(({ type }) => type)).toEqual([
          "init",
          "infer",
          "infer",
        ]);
        expect(untouched.posted[0]).not.toMatchObject({ backend: "cpu" });
        expect(process.env.MANGA_TRANSLATOR_FONT_MATCHING_BACKEND).toBe("dml");
        expect(reportInfo).toHaveBeenCalledExactlyOnceWith(
          "Font matching inference backend ready",
          { requestedBackend: "cpu", activeBackend: "cpu" },
        );
      } finally {
        cleanup.resolve();
        await Promise.all([job.dispose?.(), other.dispose?.()]);
      }
      await job.avoidDirectMl();
      await expect(job.inferPage(makeRequest())).rejects.toThrow("disposed");
    },
  );

  it.runIf(process.platform === "win32")(
    "drops a late decode and exit from the retired worker without affecting its replacement",
    async () => {
      vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", "dml");
      const port = createLocalFontMatchingPageInferencePort(workerOptions());
      let finish!: (raster: FontMatchingRasterPage) => void;
      const loadRaster = () =>
        new Promise<FontMatchingRasterPage>((resolve) => {
          finish = resolve;
        });
      try {
        const initial = port.inferPage(makeRequest({ loadRaster }));
        await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
        const retired = FakeWorker.instances[0];
        await port.avoidDirectMl();
        expect((await initial).runtimeArtifactStatus?.state).toBe("disabled");
        await port.inferPage(makeRequest());
        retired.emit("exit", 1);
        finish(makeRaster());
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(retired.posted.map(({ type }) => type)).toEqual(["init"]);
        expect(FakeWorker.instances[1].posted.map(({ type }) => type)).toEqual([
          "init",
          "infer",
        ]);
        expect(
          (await port.inferPage(makeRequest())).runtimeArtifactStatus?.state,
        ).toBe("ready");
        expect(FakeWorker.instances).toHaveLength(2);
      } finally {
        await port.dispose?.();
      }
    },
  );

  it.each(["cpu", "wasm", "webgpu"])(
    "keeps an explicit %s page session when avoiding DirectML",
    async (backend) => {
      vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", backend);
      const port = createLocalFontMatchingPageInferencePort(workerOptions());
      try {
        await port.inferPage(makeRequest());
        await port.avoidDirectMl();
        await port.inferPage(makeRequest());
        expect(FakeWorker.instances).toHaveLength(1);
        expect(FakeWorker.instances[0].posted.map(({ type }) => type)).toEqual([
          "init",
          "infer",
          "infer",
        ]);
      } finally {
        await port.dispose?.();
      }
    },
  );

  it("leaves a page unchanged when its source raster cannot be decoded", async () => {
    const reportWarning = vi.fn();
    const port = makePort({
      loadRaster: async () => {
        throw new Error("Source raster unreadable");
      },
      reportWarning,
    });
    try {
      const result = await port.inferPage(makeRequest());
      expect(result.runtimeArtifactStatus).toMatchObject({
        state: "disabled",
        reason: "artifact_verification_failed",
      });
      expect(result.pixelInferenceByBlockId.size).toBe(0);
      expect(reportWarning).toHaveBeenCalled();
    } finally {
      await port.dispose?.();
    }
  });
  it("uses the production recovery port and fails closed when its runtime is absent", async () => {
    FakeWorker.exitAfterReady = true;
    const port = makePort();
    try {
      const result = await port.inferPage(makeRequest());
      expect(result.runtimeArtifactStatus).toMatchObject({
        state: "disabled",
        automaticMutationAllowed: false,
      });
      expect(result.pixelInferenceByBlockId.size).toBe(0);
    } finally {
      await port.dispose?.();
    }
  });
  it("runs init handshake then returns the worker inference result", async () => {
    const reportInfo = vi.fn();
    const reportWarning = vi.fn();
    const port = makePort({ reportInfo, reportWarning });
    const result = await port.inferPage(makeRequest());

    const worker = FakeWorker.instances[0];
    expect(worker).toBeDefined();
    expect(worker.scriptPath).toBe("/fake/worker.js");

    const types = worker.posted.map((msg) => msg.type);
    expect(types[0]).toBe("init");
    expect(types).toContain("infer");

    expect(result.runtimeArtifactStatus?.state).toBe("ready");
    expect(result.pixelInferenceByBlockId).toBeInstanceOf(Map);
    expect(reportInfo.mock.calls.length + reportWarning.mock.calls.length).toBe(
      1,
    );
  });

  it("shares one initialization worker across concurrent page requests", async () => {
    const port = makePort();

    await Promise.all([
      port.inferPage(makeRequest()),
      port.inferPage(makeRequest()),
    ]);

    expect(FakeWorker.instances).toHaveLength(1);
    expect(
      FakeWorker.instances[0]?.posted.filter(
        (message) => message.type === "init",
      ),
    ).toHaveLength(1);
    await port.dispose?.();
  });

  it("falls back when the worker exits immediately after reporting ready", async () => {
    FakeWorker.exitAfterReady = true;
    const fallbackInfer = vi.fn(async () => ({
      pixelInferenceByBlockId: new Map(),
    }));
    const port = makePort({
      createFallbackPort: () => ({ inferPage: fallbackInfer }),
    });

    await port.inferPage(makeRequest());

    expect(fallbackInfer).toHaveBeenCalledOnce();
    expect(
      FakeWorker.instances[0]?.posted.some(
        (message) => message.type === "infer",
      ),
    ).toBe(false);
    await port.dispose?.();
  });

  it("terminates the worker on disposal and rejects later inference", async () => {
    const port = makePort();
    await port.inferPage(makeRequest());
    const worker = FakeWorker.instances[0];

    await port.dispose?.();
    await port.dispose?.();

    expect(worker?.terminateCount).toBe(1);
    await expect(port.inferPage(makeRequest())).rejects.toThrow("disposed");
  });

  it("settles pending inference even when native worker termination rejects", async () => {
    FakeWorker.holdInfer = true;
    const reportWarning = vi.fn();
    const port = makePort({ reportWarning });
    const pending = port.inferPage(makeRequest());
    try {
      await vi.waitFor(() => {
        expect(
          FakeWorker.instances[0]?.posted.some(
            (message) => message.type === "infer",
          ),
        ).toBe(true);
      });
      const worker = FakeWorker.instances[0];
      const terminate = vi
        .spyOn(worker, "terminate")
        .mockRejectedValueOnce(new Error("native termination failed"));

      await expect(port.dispose?.()).resolves.toBeUndefined();
      const result = await pending;

      expect(result.runtimeArtifactStatus).toMatchObject({
        state: "disabled",
        reason: "artifact_verification_failed",
      });
      expect(result.pixelInferenceByBlockId.size).toBe(0);
      expect(reportWarning).toHaveBeenCalledWith(
        expect.stringContaining("failed closed"),
        expect.objectContaining({
          message: "Font matching worker terminated.",
        }),
      );
      expect(terminate).toHaveBeenCalledOnce();
      await expect(port.inferPage(makeRequest())).rejects.toThrow("disposed");
    } finally {
      await port.dispose?.();
    }
  });

  it("honors an abort that arrives while the worker runtime is initializing", async () => {
    let resolveAssets!: (value: {
      wasmBinaryPath: string;
      wasmModulePath: string;
    }) => void;
    const resolveWasmAssets = () =>
      new Promise<{
        wasmBinaryPath: string;
        wasmModulePath: string;
      }>((resolve) => {
        resolveAssets = resolve;
      });
    const port = makePort({ resolveWasmAssets });
    const controller = new AbortController();
    const pending = port.inferPage(makeRequest({ signal: controller.signal }));

    await vi.waitFor(() => expect(resolveAssets).toBeTypeOf("function"));
    controller.abort();
    resolveAssets({
      wasmBinaryPath: "/fake.wasm",
      wasmModulePath: "/fake.mjs",
    });

    await expect(pending).rejects.toThrow("Aborted");
    expect(
      FakeWorker.instances[0]?.posted.some(
        (message) => message.type === "infer",
      ),
    ).toBe(false);
    await port.dispose?.();
  });

  it.each(["error", "exit"] as const)(
    "settles the first waiter when a worker %ss during asynchronous asset resolution",
    async (terminal) => {
      const assets = deferredAssets();
      const fallbackInfer = vi.fn(async () => ({
        pixelInferenceByBlockId: new Map(),
      }));
      const port = makePort({
        resolveWasmAssets: () => assets.promise,
        createFallbackPort: () => ({ inferPage: fallbackInfer }),
      });
      let settled = false;
      const result = port.inferPage(makeRequest()).then(
        (value) => {
          settled = true;
          return value;
        },
        (error: unknown) => {
          settled = true;
          throw error;
        },
      );
      const observed = result.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      const earlyWorker = FakeWorker.instances[0];
      if (earlyWorker)
        earlyWorker.emit(
          terminal,
          terminal === "exit" ? 1 : new Error("early exit"),
        );
      else FakeWorker.crashBeforeInit = terminal;
      assets.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const settledAfterAssets = settled;
      // A second synthetic terminal event releases only the broken baseline waiter.
      if (!settled) earlyWorker?.emit("exit", 1);
      const outcome = await observed;
      await port.inferPage(makeRequest());
      await port.dispose?.();

      expect(settledAfterAssets).toBe(true);
      expect(outcome).toHaveProperty("value");
      expect(fallbackInfer).toHaveBeenCalledTimes(2);
      expect(FakeWorker.instances).toHaveLength(1);
    },
  );

  it.each(["abort", "dispose"] as const)(
    "settles a readiness waiter on %s while its assets remain unresolved",
    async (terminal) => {
      const assets = deferredAssets();
      const controller = new AbortController();
      const fallbackInfer = vi.fn(async () => ({
        pixelInferenceByBlockId: new Map(),
      }));
      const port = makePort({
        resolveWasmAssets: () => assets.promise,
        createFallbackPort: () => ({ inferPage: fallbackInfer }),
      });
      let settled = false;
      const outcome = port
        .inferPage(makeRequest({ signal: controller.signal }))
        .then(
          (value) => {
            settled = true;
            return { value, error: undefined };
          },
          (error: unknown) => {
            settled = true;
            return { value: undefined, error };
          },
        );
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (terminal === "abort") controller.abort();
      else await port.dispose?.();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const settledBeforeAssetRelease = settled;
      assets.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!settled) FakeWorker.instances[0]?.emit("exit", 0);
      const result = await outcome;
      await port.dispose?.();

      expect(settledBeforeAssetRelease).toBe(true);
      if (terminal === "abort")
        expect(result.error).toMatchObject({ name: "AbortError" });
      expect(
        FakeWorker.instances
          .flatMap((worker) => worker.posted)
          .some((message) => message.type === "infer"),
      ).toBe(false);
    },
  );

  it("rejects an already-aborted request without spawning a worker", async () => {
    const controller = new AbortController();
    controller.abort();
    const port = makePort();

    await expect(
      port.inferPage(makeRequest({ signal: controller.signal })),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(FakeWorker.instances).toHaveLength(0);
    await port.dispose?.();
  });

  it("copies a stage-borrowed raster before worker transfer so source-size pixels survive", async () => {
    const borrowed = makeRaster();
    borrowed.bgra[0] = 37;
    const fallbackDecode = vi.fn(async () => makeRaster());
    const sharedLoad = vi.fn(async () => borrowed);
    const port = makePort({ loadRaster: fallbackDecode });
    await port.inferPage(makeRequest({ loadRaster: sharedLoad }));
    const message = FakeWorker.instances[0].posted.find(
      (item) => item.type === "infer",
    );
    if (!message || message.type !== "infer")
      throw new Error("Missing inference packet");
    expect(message.raster.bgra).toEqual(borrowed.bgra);
    expect(message.raster.bgra.buffer).not.toBe(borrowed.bgra.buffer);
    // Simulate the actual transfer-list detachment, which FakeWorker omits.
    const transferred = structuredClone(message.raster, {
      transfer: [message.raster.bgra.buffer as ArrayBuffer],
    });
    expect(transferred.bgra[0]).toBe(37);
    expect(borrowed.bgra.byteLength).toBeGreaterThan(0);
    expect(borrowed.bgra[0]).toBe(37);
    expect(fallbackDecode).not.toHaveBeenCalled();
    expect(sharedLoad).toHaveBeenCalledTimes(1);
    await port.dispose?.();
  });

  it.each(["native", "stage"])(
    "transfers only the %s pixel view without detaching its original storage",
    async (reader) => {
      const storage = Buffer.alloc(40010, 73);
      const view = storage.subarray(5, -5).fill(19);
      const raster = { ...makeRaster(), bgra: view };
      const decode = vi
        .spyOn(pageImage, "loadFontMatchingPageRaster")
        .mockResolvedValue(raster);
      const port = createWorkerFontMatchingPageInferencePort({
        ...workerOptions(),
        loadRaster: undefined,
      });
      try {
        await port.inferPage(
          makeRequest(
            reader === "stage" ? { loadRaster: async () => raster } : {},
          ),
        );
        const worker = FakeWorker.instances[0];
        const message = worker.posted.find((item) => item.type === "infer");
        if (!message || message.type !== "infer")
          throw new Error("Missing worker pixels.");
        expect(decode).toHaveBeenCalledTimes(reader === "stage" ? 0 : 1);
        expect(worker.inferTransfer).toHaveLength(1);
        expect(worker.inferTransfer[0]).toBe(message.raster.bgra.buffer);
        const moved = structuredClone(message.raster, {
          transfer: worker.inferTransfer,
        });
        expect(message.raster.bgra.byteLength).toBe(0);
        expect(moved.bgra.buffer.byteLength).toBe(40000);
        expect(moved.bgra.every((byte) => byte === 19)).toBe(true);
        expect(storage.byteLength).toBe(40010);
        expect([storage[0], view[0], storage.at(-1)]).toEqual([73, 19, 73]);
      } finally {
        decode.mockRestore();
        await port.dispose?.();
      }
    },
  );

  it("validates full coverage before sending just the current style fields in each palette's own order", async () => {
    const original = selection();
    const render = [...original.candidates].reverse();
    const port = createWorkerFontMatchingPageInferencePort({
      ...workerOptions(),
      loadSelection: () => ({ ...original, renderCandidates: render }),
    });
    try {
      const changed = render.map((font) => ({
        ...font,
        unicodeRanges: [[32, 126] as const],
      }));
      const rejected = await port.inferPage(
        makeRequest({ candidates: changed }),
      );
      expect(rejected.runtimeArtifactStatus).toMatchObject({
        state: "disabled",
        reason: "catalog_mismatch",
      });
      const worker = FakeWorker.instances[0];
      expect(worker.posted.map((row) => row.type)).toEqual(["init"]);
      await Promise.all([
        port.inferPage(makeRequest({ candidates: render })),
        port.inferPage(makeRequest({ candidates: render })),
      ]);
      const messages = worker.posted.filter((row) => row.type === "infer");
      expect(messages).toHaveLength(2);
      const expected = (items: readonly AutomaticFontCandidate[]) =>
        items.map(({ fontId, weight, width, italic, serif }) => ({
          fontId,
          weight,
          width,
          italic,
          serif,
        }));
      for (const message of messages) {
        expect(message.candidates).toStrictEqual(expected(render));
        expect(message.inferenceCandidates).toStrictEqual(
          expected(original.candidates),
        );
      }
      expect(render[0].unicodeRanges).toEqual([[0, 0x10ffff]]);
    } finally {
      await port.dispose?.();
    }
  });

  it("transfers the decoded raster buffer to the worker", async () => {
    const raster = makeRaster();
    const loadRaster = vi.fn(async () => raster);
    const port = makePort({ loadRaster });
    const sourceGeometryDirection = {
      contractVersion: "font-matching-ocr-geometry-direction-v2" as const,
      source: "semantic_ocr_candidate_bbox_majority" as const,
      direction: "vertical" as const,
      candidateIds: [1],
      candidateMembership: {
        contractVersion: "font-matching-ocr-candidate-membership-v2" as const,
        source: "sealed_font_input_request_block_v2" as const,
        bindingId: "block-1",
        originalCandidateIds: [1],
        voterCandidateIds: [1],
      },
    };
    await port.inferPage(
      makeRequest({
        blocks: [
          {
            blockId: "block-1",
            item: makeItem(),
            sourceCandidateMembership:
              sourceGeometryDirection.candidateMembership,
            sourceGeometryDirection,
          },
        ],
      }),
    );

    const worker = FakeWorker.instances[0];
    const inferMsg = worker.posted.find((msg) => msg.type === "infer");
    if (!inferMsg || inferMsg.type !== "infer") {
      throw new Error("infer message was not posted");
    }
    expect(inferMsg.raster.width).toBe(100);
    expect(inferMsg.raster.height).toBe(100);
    // 메인에서 디코드한 raster 버퍼가 그대로 전달된다.
    expect(inferMsg.raster.bgra).toBe(raster.bgra);
    expect(inferMsg.blocks[0]?.sourceGeometryDirection).toEqual(
      sourceGeometryDirection,
    );
    expect(inferMsg.blocks[0]?.sourceCandidateMembership).toEqual(
      sourceGeometryDirection.candidateMembership,
    );
    expect(loadRaster).toHaveBeenCalledTimes(1);
  });

  it("aborts a pending infer and posts cancel to the worker", async () => {
    FakeWorker.holdInfer = true;
    const controller = new AbortController();
    const port = makePort();
    const pending = port.inferPage(makeRequest({ signal: controller.signal }));

    // 클라이언트가 워커에 infer 메시지를 보낼 때까지 대기.
    await vi.waitFor(() => {
      const worker = FakeWorker.instances[0];
      expect(worker).toBeDefined();
      expect(worker.posted.some((msg) => msg.type === "infer")).toBe(true);
    });

    controller.abort();

    await expect(pending).rejects.toThrow("Aborted");
    const worker = FakeWorker.instances[0];
    expect(worker.posted.some((msg) => msg.type === "cancel")).toBe(true);
  });

  it.each([false, true])(
    "fails a worker-rejected page closed and keeps the worker reusable (aborted=%s)",
    async (aborted) => {
      FakeWorker.holdInfer = true;
      const reportWarning = vi.fn();
      const fallbackInfer = vi.fn(async () => ({
        pixelInferenceByBlockId: new Map(),
      }));
      const port = makePort({
        reportWarning,
        createFallbackPort: () => ({ inferPage: fallbackInfer }),
      });
      const pending = port.inferPage(makeRequest());
      try {
        await vi.waitFor(() => {
          expect(
            FakeWorker.instances[0]?.posted.some(
              (message) => message.type === "infer",
            ),
          ).toBe(true);
        });
        const worker = FakeWorker.instances[0];
        const request = worker.posted.find(
          (message) => message.type === "infer",
        );
        if (!request) throw new Error("infer message was not posted");
        worker.emit("message", {
          type: "infer-done",
          id: request.id,
          ok: false,
          aborted,
          error: { name: "RangeError", message: "invalid raster dimensions" },
        });
        const result = await pending;

        expect(result.runtimeArtifactStatus).toMatchObject({
          state: "disabled",
          reason: "artifact_verification_failed",
        });
        expect(result.pixelInferenceByBlockId.size).toBe(0);
        expect(reportWarning).toHaveBeenCalledWith(
          expect.stringContaining("failed closed"),
          expect.objectContaining({
            name: aborted ? "AbortError" : "RangeError",
            message: aborted ? "Aborted" : "invalid raster dimensions",
          }),
        );
        FakeWorker.holdInfer = false;
        const next = await port.inferPage(makeRequest());
        expect(next.runtimeArtifactStatus?.state).toBe("ready");
        expect(FakeWorker.instances).toHaveLength(1);
        expect(fallbackInfer).not.toHaveBeenCalled();
      } finally {
        await port.dispose?.();
      }
    },
  );

  it("returns an empty result without spawning a worker for non-Korean targets", async () => {
    const port = makePort();
    const result = await port.inferPage(makeRequest({ targetLanguage: "en" }));

    expect(FakeWorker.instances.length).toBe(0);
    expect(result.pixelInferenceByBlockId.size).toBe(0);
    expect(result.runtimeArtifactStatus).toBeUndefined();
  });

  it("falls back to the in-process port when worker spawn fails", async () => {
    FakeWorker.failSpawn = true;
    const fallback = vi.fn((): FontMatchingPageInferencePort => ({
      inferPage: async (request) => ({
        pixelInferenceByBlockId: new Map([
          [request.blocks[0]?.blockId ?? "x", {} as never],
        ]),
      }),
    }));
    const reportWarning = vi.fn();
    const port = makePort({ createFallbackPort: fallback, reportWarning });

    const result = await port.inferPage(makeRequest());

    expect(fallback).toHaveBeenCalledTimes(1);
    expect(result.pixelInferenceByBlockId.size).toBe(1);
    expect(reportWarning).toHaveBeenCalledTimes(1);
  });

  it("disposes a lazily-created fallback port", async () => {
    FakeWorker.failSpawn = true;
    const fallbackDispose = vi.fn(async () => undefined);
    const port = makePort({
      createFallbackPort: () => ({
        inferPage: async () => ({ pixelInferenceByBlockId: new Map() }),
        dispose: fallbackDispose,
      }),
    });

    await port.inferPage(makeRequest());
    await port.dispose?.();

    expect(fallbackDispose).toHaveBeenCalledOnce();
  });

  it("falls back to the in-process port when worker init fails", async () => {
    FakeWorker.failNextInit = true;
    const fallbackInfer = vi.fn(
      async (request: FontMatchingPageInferenceRequest) => ({
        pixelInferenceByBlockId: new Map([
          [request.blocks[0]?.blockId ?? "x", {} as never],
        ]),
      }),
    );
    const fallback = vi.fn((): FontMatchingPageInferencePort => ({
      inferPage: fallbackInfer,
    }));
    const reportWarning = vi.fn();
    const port = makePort({ createFallbackPort: fallback, reportWarning });

    const result = await port.inferPage(makeRequest());

    expect(fallback).toHaveBeenCalledTimes(1);
    expect(result.pixelInferenceByBlockId.size).toBe(1);
    expect(reportWarning).toHaveBeenCalledTimes(1);
    // 이후 호출은 영구 폴백 — 워커를 다시 스폰하지 않고 캐시된 폴백 포트를 재사용.
    FakeWorker.failNextInit = false;
    await port.inferPage(makeRequest());
    expect(fallbackInfer).toHaveBeenCalledTimes(2);
    expect(FakeWorker.instances.length).toBe(1);
  });

  it.each(["error", "exit"] as const)(
    "falls back to the in-process port when the worker %ss before init completes (no 90s hang)",
    async (crash) => {
      FakeWorker.crashBeforeInit = crash;
      const fallbackInfer = vi.fn(
        async (request: FontMatchingPageInferenceRequest) => ({
          pixelInferenceByBlockId: new Map([
            [request.blocks[0]?.blockId ?? "x", {} as never],
          ]),
        }),
      );
      const fallback = vi.fn((): FontMatchingPageInferencePort => ({
        inferPage: fallbackInfer,
      }));
      const reportWarning = vi.fn();
      const port = makePort({ createFallbackPort: fallback, reportWarning });

      // runInit 가 error/exit 를 reject 로 처리하지 않으면 이 await 는
      // 영원히 pending → 페이지 단계 90초 타임아웃까지 걸리고 그 에러마저
      // 조용히 삼켜져 "폰트 맞춤 조용히 미적용" 증상이 된다.
      const result = await port.inferPage(makeRequest());

      expect(fallback).toHaveBeenCalledTimes(1);
      expect(result.pixelInferenceByBlockId.size).toBe(1);
      expect(reportWarning).toHaveBeenCalled();
    },
  );

  it("reports a catalog mismatch as a disabled empty result", async () => {
    const port = makePort();
    const mismatchedCandidates: AutomaticFontCandidate[] = [
      ...candidates(),
      makeAutomaticFontCandidate({
        fontId: "extra-font",
        source: "built-in",
        unicodeRanges: [[0, 0x10ffff]],
        preferenceRank: 99,
        defaultFont: false,
      }),
    ];
    const result = await port.inferPage(
      makeRequest({ candidates: mismatchedCandidates }),
    );

    expect(result.runtimeArtifactStatus?.state).toBe("disabled");
    expect(result.pixelInferenceByBlockId.size).toBe(0);
  });
});

function deferredAssets() {
  let release!: (value: {
    wasmBinaryPath: string;
    wasmModulePath: string;
  }) => void;
  const promise = new Promise<{
    wasmBinaryPath: string;
    wasmModulePath: string;
  }>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    resolve: () =>
      release({ wasmBinaryPath: "/fake.wasm", wasmModulePath: "/fake.mjs" }),
  };
}
