import { acquireModelWorkload } from "../runtimeSupport/modelWorkload";
import { isIdeogramModel } from "../../shared/ideogramModels";
import { acquireIdeogramInpaintingEngine } from "./ideogramInpaintingEngine";
import { tMain } from "./localization";
import type { AppPaths } from "../appPaths";
import { totalmem } from "node:os";
import {
  isIdeogramCudaBackend,
  type FluxBackend,
  type FluxMode,
  type InpaintingModel,
  type KoharuInpaintingBackend,
} from "../../shared/inpaintingSettingsTypes";
import type {
  InpaintingEngine,
  InpaintingRuntimeProgress,
} from "./inpaintingEngine";
import {
  acquireFluxInpaintingEngine,
  disposeCachedFluxInpaintingEngine,
} from "./fluxEnginePool";
import {
  acquireKoharuInpaintingEngine,
  disposeCachedKoharuInpaintingEngine,
} from "./koharuEnginePool";
import { normalizeComputeGpuIndex } from "../../shared/gpuSettings";
import { assertModelCleanupComplete } from "../runtimeSupport/modelCleanupBarrier";
import {
  acquireQwenInpaintingEngine,
  bindQwenProgress,
  disposeCachedQwenInpaintingEngine,
} from "./qwenImageEngine";

export type InpaintingEngineLease = {
  engine: InpaintingEngine;
  release: () => void | Promise<void>;
};
export type InpaintingEnginePoolDependencies = {
  acquireIdeogram?: typeof acquireIdeogramInpaintingEngine;
  qwen?: {
    acquire: typeof acquireQwenInpaintingEngine;
    dispose: typeof disposeCachedQwenInpaintingEngine;
  };
  acquireFlux: (
    options: Parameters<typeof acquireFluxInpaintingEngine>[0],
  ) => Promise<InpaintingEngineLease>;
  acquireKoharu: (
    options: Parameters<typeof acquireKoharuInpaintingEngine>[0],
  ) => Promise<InpaintingEngineLease>;
  disposeFlux: (reason: string) => Promise<boolean>;
  disposeKoharu: (reason: string) => Promise<boolean>;
  totalMemoryBytes: () => number;
};
const defaultDependencies: InpaintingEnginePoolDependencies = {
  acquireIdeogram: acquireIdeogramInpaintingEngine,
  qwen: {
    acquire: acquireQwenInpaintingEngine,
    dispose: disposeCachedQwenInpaintingEngine,
  },
  acquireFlux: acquireFluxInpaintingEngine,
  acquireKoharu: acquireKoharuInpaintingEngine,
  disposeFlux: disposeCachedFluxInpaintingEngine,
  disposeKoharu: disposeCachedKoharuInpaintingEngine,
  totalMemoryBytes: totalmem,
};
export const FLUX_RECOMMENDED_UNIFIED_MEMORY_MB = 16 * 1024;

export type GpuWaitReporter = (detail: string | undefined) => void;

export type ErasureProgressReporter = (
  detail: string | undefined,
  transfer?: Omit<
    InpaintingRuntimeProgress,
    "gpuStatus" | "assetsReady" | "detail"
  > & { phase: "model_downloading" },
) => void;

/** Forward only user-visible setup events. Keep native logs and internal
 * status fields out of the enclosing job, and restore its page after setup. */
export function erasureRuntimeProgress(
  model: InpaintingModel,
  signal: AbortSignal,
  report?: ErasureProgressReporter,
) {
  if (!report) return;
  let preparing = false;
  const wait = ideogramWaitProgress(model, signal, report);
  return (event: InpaintingRuntimeProgress | undefined) => {
    if (signal.aborted) return;
    if (!event || event.assetsReady) {
      if (preparing) report(undefined);
      preparing = false;
      return;
    }
    if (event.progressMode === "log-only") return wait?.(event);
    preparing = true;
    report(undefined, {
      phase: "model_downloading",
      progressText: event.progressText,
      progressMode: event.progressMode,
      progressPercent: event.progressPercent,
      progressBytes: event.progressBytes,
      progressTotalBytes: event.progressTotalBytes,
      progressBytesPerSecond: event.progressBytesPerSecond,
      installLogLine: event.installLogLine,
    });
  };
}

/** Nested jobs own their stage and counters. A ready signal only clears a
 * previously reported wait, never announces an extra step on a fast launch. */
export function ideogramWaitProgress(
  model: InpaintingModel,
  signal: AbortSignal,
  report?: GpuWaitReporter,
): ((event: InpaintingRuntimeProgress) => void) | undefined {
  if (!report || !isIdeogramModel(model)) return;
  let previous: InpaintingRuntimeProgress["gpuStatus"] = "ready";
  return ({ progressMode, gpuStatus }) => {
    if (
      signal.aborted ||
      progressMode !== "log-only" ||
      !gpuStatus ||
      gpuStatus === previous
    )
      return;
    previous = gpuStatus;
    report(
      gpuStatus === "ready"
        ? undefined
        : tMain(`ideogram.waiting.${gpuStatus}`, { ns: "common" }),
    );
  };
}

export async function acquireInpaintingEngine(
  options: {
    appPaths: AppPaths;
    model: InpaintingModel;
    fluxBackend?: FluxBackend;
    fluxMode?: FluxMode;
    ideogramQ4LowMemory?: boolean;
    koharuBackend?: KoharuInpaintingBackend;
    computeGpuIndex?: number;
    allowUnsafeLowMemoryFlux?: boolean;
    signal?: AbortSignal;
    onProgress?: (progress: InpaintingRuntimeProgress) => void;
  },
  dependencies: InpaintingEnginePoolDependencies = defaultDependencies,
): Promise<InpaintingEngineLease> {
  const { signal, onProgress, ...identity } = options;
  // Only an effective profile change requires a different native context.
  if (
    identity.model !== "ideogram-4.6-q4" ||
    !isIdeogramCudaBackend(identity.fluxBackend) ||
    identity.ideogramQ4LowMemory !== true
  )
    delete identity.ideogramQ4LowMemory;
  const lease = await acquireModelWorkload(
    "inpainting",
    JSON.stringify(identity),
    signal,
    async (groupSignal) => {
      const value = await acquireNativeEngine(
        { ...identity, onProgress, signal: groupSignal },
        dependencies,
      );
      return {
        value: value.engine,
        release: async () => {
          await value.release();
        },
      };
    },
  );
  const engine =
    options.model === "qwen-image-2.1"
      ? bindQwenProgress(lease.value, options)
      : lease.value;
  return { engine, release: lease.release };
}

async function acquireNativeEngine(
  options: Parameters<typeof acquireInpaintingEngine>[0],
  dependencies: InpaintingEnginePoolDependencies,
): Promise<InpaintingEngineLease> {
  assertModelCleanupComplete();
  options.signal?.throwIfAborted();
  const computeGpuIndex = normalizeComputeGpuIndex(options.computeGpuIndex);
  if (options.model === "qwen-image-2.1")
    return switchToQwenEngine(options, computeGpuIndex, dependencies);
  await dependencies.qwen?.dispose("switch-from-qwen");
  if (isIdeogramModel(options.model)) {
    return switchToIdeogramEngine(
      {
        appPaths: options.appPaths,
        model: options.model,
        ideogramQ4LowMemory: options.ideogramQ4LowMemory,
        fluxBackend: options.fluxBackend,
        computeGpuIndex,
        signal: options.signal,
        onProgress: options.onProgress,
      },
      dependencies,
    );
  }
  if (options.model === "flux-klein") {
    assertFluxMemoryPolicy({
      backend:
        options.fluxBackend ??
        (process.platform === "darwin" ? "metal-native" : "cuda-native"),
      unifiedMemoryMb: Math.floor(
        dependencies.totalMemoryBytes() / 1024 / 1024,
      ),
      allowUnsafeLowMemoryFlux: options.allowUnsafeLowMemoryFlux ?? false,
    });
    await dependencies.disposeKoharu("switch-to-flux");
    options.signal?.throwIfAborted();
    return workloadLease(
      await dependencies.acquireFlux({
        appPaths: options.appPaths,
        fluxBackend: options.fluxBackend,
        fluxMode: options.fluxMode,
        computeGpuIndex,
        signal: options.signal,
        onProgress: options.onProgress,
      }),
      dependencies.disposeFlux,
    );
  }
  await dependencies.disposeFlux("switch-to-koharu");
  options.signal?.throwIfAborted();
  return workloadLease(
    await dependencies.acquireKoharu({
      appPaths: options.appPaths,
      model: options.model,
      backend: options.koharuBackend ?? "auto",
      computeGpuIndex,
      signal: options.signal,
      onProgress: options.onProgress,
    }),
    dependencies.disposeKoharu,
  );
}

async function switchToIdeogramEngine(
  options: Parameters<typeof acquireIdeogramInpaintingEngine>[0],
  dependencies: InpaintingEnginePoolDependencies,
) {
  if (!dependencies.acquireIdeogram)
    throw new Error("Ideogram 4.6 실행기를 찾을 수 없습니다.");
  await Promise.all([
    dependencies.disposeFlux("switch-to-ideogram"),
    dependencies.disposeKoharu("switch-to-ideogram"),
  ]);
  options.signal?.throwIfAborted();
  return dependencies.acquireIdeogram(options);
}

async function switchToQwenEngine(
  {
    appPaths,
    fluxBackend,
    signal,
    onProgress,
  }: Parameters<typeof acquireInpaintingEngine>[0],
  computeGpuIndex: ReturnType<typeof normalizeComputeGpuIndex>,
  dependencies: InpaintingEnginePoolDependencies,
) {
  const qwen = dependencies.qwen;
  if (!qwen) throw new Error("Qwen Image 2.1 실행기를 찾을 수 없습니다.");
  await Promise.all([
    dependencies.disposeFlux("switch-to-qwen"),
    dependencies.disposeKoharu("switch-to-qwen"),
  ]);
  signal?.throwIfAborted();
  const lease = await qwen.acquire({
    appPaths,
    fluxBackend,
    computeGpuIndex,
    signal,
    onProgress,
  });
  return workloadLease(lease, qwen.dispose);
}

/** The existing job owns one lease for all its sequential pages. Release means
 * actual disposal, not scheduling the idle TTL. Never abort native cleanup. */
function workloadLease(
  lease: InpaintingEngineLease,
  dispose: (reason: string) => Promise<boolean>,
): InpaintingEngineLease {
  let releasing: Promise<void> | undefined;
  return {
    engine: lease.engine,
    release: () => {
      releasing ??= (async () => {
        await lease.release();
        await dispose("workload-complete");
      })();
      return releasing;
    },
  };
}

export function assertFluxMemoryPolicy(options: {
  backend: FluxBackend;
  unifiedMemoryMb: number;
  allowUnsafeLowMemoryFlux: boolean;
}): void {
  if (
    options.backend !== "metal-native" ||
    options.unifiedMemoryMb >= FLUX_RECOMMENDED_UNIFIED_MEMORY_MB ||
    options.allowUnsafeLowMemoryFlux
  )
    return;
  throw new Error(
    `Flux Klein Metal은 통합 메모리 16GB 이상을 권장합니다. 현재 ${Math.max(0, Math.round(options.unifiedMemoryMb / 1024))}GB로 감지되었습니다. macOS 메모리 위험 경고를 확인하고 명시적으로 허용한 뒤 다시 시도하세요.`,
  );
}

export async function disposeCachedInpaintingEngines(
  reason: string,
  dependencies: InpaintingEnginePoolDependencies = defaultDependencies,
): Promise<boolean> {
  const settled = await Promise.allSettled([
    dependencies.disposeFlux(reason),
    dependencies.disposeKoharu(reason),
    ...(dependencies.qwen ? [dependencies.qwen.dispose(reason)] : []),
  ]);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length)
    throw new AggregateError(
      errors,
      "Inpainting model cleanup did not complete.",
    );
  return settled.some(
    (result) => result.status === "fulfilled" && result.value,
  );
}
