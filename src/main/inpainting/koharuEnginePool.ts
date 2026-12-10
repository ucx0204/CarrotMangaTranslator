import {
  ModelCleanupError,
  releaseModelResource,
} from "../runtimeSupport/modelCleanupBarrier";
import { join } from "node:path";
import type { AppPaths } from "../appPaths";
import { detectBestGpuInfo } from "../gpuInfo";
import { tMain } from "./localization";
import type {
  KoharuInpaintingModel,
  KoharuInpaintingBackend,
} from "../../shared/inpaintingSettingsTypes";
import type {
  InpaintingEngine,
  InpaintingRuntimeProgress,
} from "./inpaintingEngine";
import {
  prepareKoharuInpaintingEngine,
  type KoharuInpaintingEngine,
} from "./koharuEngine";
import {
  logInpaintingRuntimeError,
  logInpaintingRuntimeInfo,
  logInpaintingRuntimeWarn,
} from "./inpaintingRuntimeLogger";
import { LeasedIdleResourcePool } from "../runtimeSupport/leasedIdleResource";
import { normalizeComputeGpuIndex } from "../../shared/gpuSettings";

const KOHARU_ENGINE_IDLE_TTL_MS = 30 * 1000;

type KoharuEngineLease = {
  engine: InpaintingEngine;
  release: () => void;
};

type ResolvedKoharuBackend = Exclude<KoharuInpaintingBackend, "auto">;

type AcquireKoharuEngineOptions = {
  appPaths: AppPaths;
  model: KoharuInpaintingModel;
  backend: KoharuInpaintingBackend;
  computeGpuIndex?: number;
  signal?: AbortSignal;
  onProgress?: (progress: InpaintingRuntimeProgress) => void;
};

type KoharuEnginePaths = {
  cudaRuntimeDir: string;
  runtimeDir: string;
  modelDir: string;
  runRootDir: string;
};

const koharuEnginePool = new LeasedIdleResourcePool<KoharuInpaintingEngine>({
  idleTtlMs: KOHARU_ENGINE_IDLE_TTL_MS,
  isReusable: (engine) => engine.isHealthy?.() !== false,
  dispose: disposeKoharuEngine,
});

export async function acquireKoharuInpaintingEngine(
  options: AcquireKoharuEngineOptions,
): Promise<KoharuEngineLease> {
  const paths = resolveKoharuEnginePaths(options.appPaths, options.model);
  const { cudaRuntimeDir, runtimeDir, modelDir, runRootDir } = paths;
  const computeGpuIndex = normalizeComputeGpuIndex(options.computeGpuIndex);
  const candidates = await resolveKoharuBackendCandidates(options.backend);
  logKoharuBackendCandidatesResolved(
    options.model,
    options.backend,
    candidates,
  );
  const errors: string[] = [];

  for (const [candidateIndex, backend] of candidates.entries()) {
    const key = `${options.model}\n${backend}\n${computeGpuIndex ?? "auto"}\n${runtimeDir}\n${modelDir}\n${runRootDir}\n${cudaRuntimeDir}`;
    try {
      const lease = await koharuEnginePool.acquire(key, () =>
        prepareKoharuEngineCandidate(
          paths,
          { ...options, computeGpuIndex },
          backend,
        ),
      );
      if (lease.reused) {
        options.onProgress?.({
          progressText: tMain("inpainting.runtime.koharuReady"),
          detail: tMain("inpainting.runtime.cachedKoharu"),
          progressMode: "log-only",
          installLogLine: tMain("inpainting.runtime.cachedKoharuLog"),
        });
      } else {
        logInpaintingRuntimeInfo("Koharu inpainting engine cached", {
          model: options.model,
          backend,
          ttlMs: KOHARU_ENGINE_IDLE_TTL_MS,
        });
      }
      return {
        engine: lease.resource,
        release: lease.release,
      };
    } catch (error) {
      if (error instanceof ModelCleanupError) throw error;
      options.signal?.throwIfAborted();
      errors.push(
        `${backend}: ${error instanceof Error ? error.message : String(error)}`,
      );
      logKoharuBackendFailure(
        options.model,
        options.backend,
        backend,
        candidates[candidateIndex + 1] ?? null,
        error,
        options.onProgress,
      );
    }
  }

  throw new Error(
    tMain("inpainting.errors.koharuRuntime", { detail: errors.join("\n") }),
  );
}

async function prepareKoharuEngineCandidate(
  paths: KoharuEnginePaths,
  options: AcquireKoharuEngineOptions,
  backend: ResolvedKoharuBackend,
): Promise<KoharuInpaintingEngine> {
  const prepare = async (cuda12Compatibility = false) => {
    const engine = await prepareKoharuInpaintingEngine({
      ...paths,
      model: options.model,
      backend,
      computeGpuIndex: options.computeGpuIndex,
      signal: options.signal,
      onProgress: options.onProgress,
      cuda12Compatibility,
    });
    try {
      await smokeTestKoharuEngine(engine, options.signal);
      return engine;
    } catch (error) {
      await releaseModelResource(engine, () => engine.dispose());
      throw error;
    }
  };
  try {
    return await prepare();
  } catch (error) {
    options.signal?.throwIfAborted();
    if (
      error instanceof ModelCleanupError ||
      process.platform !== "win32" ||
      process.arch !== "x64" ||
      backend !== "cuda-native" ||
      options.model !== "lama-manga" ||
      !/requested GPU is unavailable in the installed LibTorch runtime|no kernel image is available/i.test(
        String(error),
      )
    )
      throw error;
    logInpaintingRuntimeWarn(
      "LaMa LibTorch CUDA unavailable; trying CUDA 12.9",
      { error },
    );
    return prepare(true);
  }
}

function resolveKoharuEnginePaths(
  appPaths: AppPaths,
  model: KoharuInpaintingModel,
): KoharuEnginePaths {
  return {
    cudaRuntimeDir: join(
      appPaths.dataRoot,
      "models",
      "inpainting",
      "mgt-flux-klein-runtime",
    ),
    runtimeDir: join(appPaths.dataRoot, "runtime", "koharu-inpainting"),
    modelDir: join(appPaths.dataRoot, "models", "inpainting", model),
    runRootDir: join(appPaths.dataRoot, "tmp", "runtime", "koharu-inpainting"),
  };
}

export async function disposeCachedKoharuInpaintingEngine(
  reason: string,
): Promise<boolean> {
  return koharuEnginePool.dispose(reason);
}

async function disposeKoharuEngine(
  engine: KoharuInpaintingEngine,
  reason: string,
): Promise<void> {
  try {
    await releaseModelResource(engine, () => engine.dispose());
    logInpaintingRuntimeInfo("Koharu inpainting engine disposed", { reason });
  } catch (error) {
    logInpaintingRuntimeError(
      "Failed to dispose cached Koharu inpainting engine",
      {
        reason,
        error,
      },
    );
    throw error;
  }
}

export async function resolveKoharuBackendCandidates(
  requested: KoharuInpaintingBackend,
  detectGpu: typeof detectBestGpuInfo = detectBestGpuInfo,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedKoharuBackend[]> {
  if (requested === "cpu") {
    return ["cpu"];
  }
  if (requested === "cuda-native") {
    return ["cuda-native", "cpu"];
  }
  if (["zluda-native", "rocm-native"].includes(requested)) {
    return ["rocm-native", "cpu"];
  }
  if (requested === "metal-native") {
    return ["metal-native", "cpu"];
  }

  if (platform === "darwin") {
    return ["metal-native", "cpu"];
  }

  const gpu = await detectGpu();
  if (gpu?.vendor === "amd") {
    return ["rocm-native", "cpu"];
  }
  if (gpu?.vendor === "nvidia") {
    return ["cuda-native", "cpu"];
  }
  return ["cpu"];
}

function logKoharuBackendCandidatesResolved(
  model: KoharuInpaintingModel,
  requestedBackend: KoharuInpaintingBackend,
  candidates: ResolvedKoharuBackend[],
): void {
  logInpaintingRuntimeInfo("Koharu backend candidates resolved", {
    model,
    requestedBackend,
    candidates,
  });
}

function logKoharuBackendFailure(
  model: KoharuInpaintingModel,
  requestedBackend: KoharuInpaintingBackend,
  backend: ResolvedKoharuBackend,
  fallbackBackend: ResolvedKoharuBackend | null,
  error: unknown,
  onProgress: AcquireKoharuEngineOptions["onProgress"],
): void {
  logInpaintingRuntimeWarn("Koharu inpainting backend failed", {
    model,
    requestedBackend,
    backend,
    fallbackBackend,
    error,
  });
  if (backend === "metal-native" && fallbackBackend === "cpu") {
    onProgress?.({
      progressText: tMain("inpainting.runtime.metalFallback"),
      detail: tMain("inpainting.runtime.metalFallbackDetail", { model }),
      progressMode: "log-only",
      installLogLine: tMain("inpainting.runtime.metalFallbackLog", { model }),
    });
  }
}

async function smokeTestKoharuEngine(
  engine: KoharuInpaintingEngine,
  signal?: AbortSignal,
): Promise<void> {
  const width = 128;
  const height = 128;
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const mask = new Uint8Array(width * height);
  for (let y = 48; y < 80; y += 1) {
    for (let x = 48; x < 80; x += 1) {
      mask[y * width + x] = 1;
    }
  }
  await engine.inpaint(
    bitmap,
    width,
    height,
    mask,
    [{ x: 32, y: 32, w: 64, h: 64 }],
    {
      signal,
      bubbleMask: new Uint8Array(width * height),
      maxPixels: width * height,
    },
  );
}
