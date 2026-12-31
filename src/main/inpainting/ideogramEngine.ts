import { AsyncLocalStorage } from "node:async_hooks";
import { totalmem } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  normalizeComputeGpuIndex,
  normalizeNvidiaGpuUuid,
} from "../../shared/gpuSettings";
import type { AppPaths } from "../appPaths";
import type { IdeogramEdit } from "../application/ideogramEdit";
import type { IdeogramVariant } from "../../shared/ideogramModels";
import { queryNvidiaGpuInfo } from "../gpuInfo";
import { isExecutableFile } from "../runtimeSupport/fileProbe";
import { assertIdeogramPlatform } from "../runtimeSupport/ideogramRuntime";
import {
  assertModelCleanupComplete,
  releaseModelResource,
} from "../runtimeSupport/modelCleanupBarrier";
import {
  ideogramMemoryProfile,
  IdeogramWorker,
  type IdeogramWeights,
} from "./ideogramWorker";
import type { InpaintingRuntimeProgress } from "./inpaintingEngine";
import { QwenControlSession } from "./qwenControlSession";
import { QwenGpuBudget, type NativeGpuPolicy } from "./qwenGpuBudget";
import { nativeSessionRuntime } from "./qwenImageEngine";
import { prepareQwenPlatformGpu } from "./qwenPlatformGpu";

export type IdeogramBackend = "cuda" | "vulkan" | "metal";

export type IdeogramAssetRequest = {
  appPaths: AppPaths;
  variant: IdeogramVariant;
  backend: IdeogramBackend;
  computeGpuIndex?: number;
  signal?: AbortSignal;
  onProgress?: (event: InpaintingRuntimeProgress) => void;
};

/** Only the trusted main-process asset provider can supply these verified files. */
export type PreparedIdeogramAssets = IdeogramWeights & {
  backend: IdeogramBackend;
  runtime: { executable: string; env: NodeJS.ProcessEnv };
};

export type IdeogramEngineOptions = IdeogramAssetRequest & {
  ideogramQ4LowMemory?: boolean;
  prepare: (request: IdeogramAssetRequest) => Promise<PreparedIdeogramAssets>;
};

type IdeogramEngine = {
  transport?: IdeogramEdit["transport"];
  modelPath: string;
  runtimePath: string;
  runRootDir: string;
  edit(request: IdeogramEdit): Promise<Buffer>;
};

const name = "Ideogram 4.6";
const statusText = {
  memory: "GPU 메모리에 여유가 생길 때까지 기다립니다.",
  inference: "다른 GPU 추론이 끝날 때까지 기다립니다.",
  telemetry: "GPU 메모리 상태를 다시 확인합니다.",
  ready: "GPU를 사용할 수 있습니다.",
};

// These are board-wide admission margins in MiB. They are independent of
// both the native model's paging budget and WDDM process peak measurements.
export function ideogramGpuPolicy(
  variant: IdeogramVariant,
  backend: IdeogramBackend,
  ideogramQ4LowMemory = false,
): NativeGpuPolicy {
  const { startMiB, reserveMiB } = ideogramMemoryProfile(
    variant,
    backend === "cuda",
    ideogramQ4LowMemory,
  );
  return {
    checkDevice(device) {
      if (backend === "vulkan" && !/\b(?:AMD|Radeon)\b/i.test(device))
        throw new Error("Ideogram Vulkan을 실행할 Radeon GPU를 선택해 주세요.");
    },
    checkBoard(total, used, running) {
      if (!(Number.isFinite(total) && used >= 0 && used <= total))
        throw new Error("Ideogram용 GPU 메모리 정보를 확인하지 못했습니다.");
      if (total < startMiB)
        throw new Error(
          "선택한 GPU의 메모리 용량으로는 이 Ideogram 모델을 실행할 수 없습니다.",
        );
      return total - used < (running ? reserveMiB : startMiB)
        ? "memory"
        : "ready";
    },
  };
}

async function selectDevice(
  options: IdeogramAssetRequest,
  policy: NativeGpuPolicy,
) {
  const { backend, computeGpuIndex, variant } = options;
  assertIdeogramPlatform(backend);
  if (variant !== "q4" && variant !== "q8")
    throw new Error("지원하지 않는 Ideogram 모델입니다.");
  if (computeGpuIndex !== normalizeComputeGpuIndex(computeGpuIndex))
    throw new Error("잘못된 GPU 번호입니다.");
  if (backend === "metal") policy.checkBoard(totalmem() / 1024 ** 2, 0, false);
  if (backend !== "cuda") return;
  const gpu = await queryNvidiaGpuInfo(computeGpuIndex);
  const uuid = normalizeNvidiaGpuUuid(gpu?.nvidiaUuid);
  if (!uuid || !gpu?.memoryMb)
    throw new Error("Ideogram을 실행할 NVIDIA GPU를 찾지 못했습니다.");
  policy.checkBoard(gpu.memoryMb, 0, false);
  return uuid;
}

function verifiedRuntime(
  request: IdeogramAssetRequest,
  assets: PreparedIdeogramAssets,
) {
  if (assets.backend !== request.backend || assets.variant !== request.variant)
    throw new Error(
      "준비된 Ideogram 모델이나 실행기가 요청과 일치하지 않습니다.",
    );
  const { executable, env } = assets.runtime;
  const runtime = nativeSessionRuntime(
    executable,
    env,
    request.appPaths.runtimeDir,
  );
  const { diffusion, text, vae } = assets.models;
  const files = [
    executable,
    runtime.runtimePath,
    runtime.nativeScript,
    diffusion,
    text,
    vae,
  ];
  if (!files.every((file) => isAbsolute(file) && isExecutableFile(file)))
    throw new Error("Ideogram 실행기 또는 모델 파일을 찾을 수 없습니다.");
  return runtime;
}

async function createSession(
  request: IdeogramAssetRequest,
  prepare: IdeogramEngineOptions["prepare"],
  ideogramQ4LowMemory: boolean,
) {
  const { variant, backend, signal, computeGpuIndex, onProgress } = request;
  const policy = ideogramGpuPolicy(variant, backend, ideogramQ4LowMemory);
  const gpuUuid = await selectDevice(request, policy);
  signal?.throwIfAborted();
  const assets = await prepare(request);
  signal?.throwIfAborted();
  const launch = verifiedRuntime(request, assets);
  const gpu =
    backend === "cuda"
      ? undefined
      : await prepareQwenPlatformGpu(
          assets.runtime.executable,
          assets.runtime.env,
          backend,
          computeGpuIndex,
          signal,
          policy,
        );
  signal?.throwIfAborted();
  const budget = gpuUuid
    ? new QwenGpuBudget(gpuUuid, launch.env.CARROT_QWEN_KOFFI, policy)
    : gpu;
  const session = new QwenControlSession({
    ...launch,
    frameTransfers: true,
    gpuUuid,
    platformGpu: budget,
    workerName: name,
    status: (status) =>
      onProgress?.({
        progressText: name,
        detail: statusText[status],
        progressMode: "log-only",
        gpuStatus: status,
      }),
  });
  const root = join(request.appPaths.dataRoot, "tmp", "runtime", "ideogram");
  const worker = new IdeogramWorker({
    session,
    assets,
    device: gpu?.device ?? "cuda0",
    ideogramQ4LowMemory,
    root,
    signal,
  });
  const engine: IdeogramEngine = {
    transport: "rgb24",
    runRootDir: root,
    modelPath: assets.models.diffusion,
    runtimePath: launch.runtimePath,
    edit: (job) => worker.edit(job),
  };
  return { worker, engine };
}

// The caller holds the app's model activity for the complete workload.
// Prevent accidental dual acquisition by the lettering and erasure adapters.
let occupied = false;
async function openIdeogramEngine({
  prepare,
  ideogramQ4LowMemory = false,
  ...request
}: IdeogramEngineOptions) {
  request.signal?.throwIfAborted();
  assertModelCleanupComplete();
  if (occupied) throw new Error("다른 Ideogram 작업이 진행 중입니다.");
  occupied = true;
  try {
    const { worker, engine } = await createSession(
      request,
      prepare,
      ideogramQ4LowMemory,
    );
    let released: Promise<void> | undefined;
    return {
      engine,
      release() {
        released ??= releaseModelResource(worker, () => worker.dispose()).then(
          () => {
            occupied = false;
          },
          (error: unknown) => {
            released = undefined;
            throw error;
          },
        );
        return released;
      },
    };
  } catch (error) {
    occupied = false;
    throw error;
  }
}

type NativeLease = Awaited<ReturnType<typeof openIdeogramEngine>>;
type ImageBatch = {
  signal: AbortSignal;
  current?: {
    lease: NativeLease;
    key: string;
    provider: IdeogramEngineOptions["prepare"];
  };
  progress?: IdeogramEngineOptions["onProgress"];
  borrowed: boolean;
  closed: boolean;
};
const imageBatch = new AsyncLocalStorage<ImageBatch>();

/** A single reviewed run can use the same native context for erasure and
 * lettering. No idle timer or model survives the run, including on cancel. */
export async function withIdeogramImageBatch<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
) {
  signal.throwIfAborted();
  const batch: ImageBatch = { signal, borrowed: false, closed: false };
  try {
    return await imageBatch.run(batch, run);
  } finally {
    batch.closed = true;
    await batch.current?.lease.release();
  }
}

function contextKey(options: IdeogramEngineOptions) {
  return JSON.stringify([
    options.appPaths.dataRoot,
    options.appPaths.runtimeDir,
    options.variant,
    options.backend,
    options.computeGpuIndex,
    options.backend === "cuda" &&
      options.variant === "q4" &&
      options.ideogramQ4LowMemory === true,
  ]);
}

export async function acquireIdeogramEngine(
  options: IdeogramEngineOptions,
): Promise<NativeLease> {
  const batch = imageBatch.getStore();
  if (!batch) return openIdeogramEngine(options);
  batch.signal.throwIfAborted();
  assertModelCleanupComplete();
  if (batch.closed || batch.borrowed || options.signal !== batch.signal)
    throw new Error("Ideogram 작업 상태를 확인해 주세요.");
  batch.borrowed = true;
  batch.progress = options.onProgress;
  let returned = false;
  const release = async () => {
    if (returned) return;
    returned = true;
    batch.progress = undefined;
    batch.borrowed = false;
  };
  try {
    const key = contextKey(options);
    if (
      batch.current &&
      (batch.current.key !== key || batch.current.provider !== options.prepare)
    ) {
      const previous = batch.current;
      batch.current = undefined;
      await previous.lease.release();
    }
    batch.current ??= {
      key,
      provider: options.prepare,
      lease: await openIdeogramEngine({
        ...options,
        onProgress: (event) => batch.progress?.(event),
      }),
    };
    const engine = batch.current.lease.engine;
    return {
      engine: {
        ...engine,
        async edit(input) {
          if (returned || batch.closed)
            throw new Error("종료한 Ideogram 작업입니다.");
          return engine.edit(input);
        },
      },
      release,
    };
  } catch (error) {
    await release();
    throw error;
  }
}
