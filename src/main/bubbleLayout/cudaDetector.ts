import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getAppPaths } from "../appPaths";
import { getLogPath, logInfo, logWarn } from "../logger";
import { qwenKoffiPath } from "../inpainting/qwenControlRuntime";
import { QwenControlSession } from "../inpainting/qwenControlSession";
import { InferenceUtilityProcess } from "../runtimeSupport/inferenceUtilityProcess";
import { ensureRemoteFile } from "../runtimeSupport/modelDownloads";
import type {
  NativeLayoutRequest,
  ComicPageDetectionResult,
} from "./contracts";
import type { SparseLayoutTransfer } from "./sparseLayoutWorker";
import { resolveKoharuCudaRuntime } from "./cudaRuntime";

const transfer = new InferenceUtilityProcess<
  SparseLayoutTransfer,
  ComicPageDetectionResult | null
>(join(__dirname, "sparseLayoutWorker.js"), "KoharuLayout raster", () =>
  getLogPath(),
);
const failed = new Set<string>();
let active: Awaited<ReturnType<typeof createSession>>;
let tail: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const next = tail.then(task);
  tail = Promise.allSettled([next]);
  return next;
}

async function createSession(
  request: NativeLayoutRequest,
  key: string,
  signal: AbortSignal,
) {
  const root = dirname(dirname(dirname(dirname(request.modelPath))));
  const paths = getAppPaths();
  const launch = await resolveKoharuCudaRuntime(
    root,
    request.directMl,
    signal,
    paths,
  );
  if (!launch) return;
  const asset = launch.wheel;
  const modelDir = join(
    dirname(request.modelPath),
    `cuda-ort-${asset.version}`,
  );
  const wheel = await ensureRemoteFile({
    modelDir,
    fileName: asset.fileName,
    label: "KoharuLayout CUDA",
    url: asset.url,
    expectedSha256: asset.expectedSha256,
    minimumBytes: asset.bytes,
    maximumBytes: asset.bytes,
    expectedTotalBytes: asset.bytes,
    signal,
  });
  const worker = new QwenControlSession({
    workerName: "KoharuLayout CUDA",
    executable: launch.executable,
    gpuUuid: launch.gpuUuid,
    env: {
      CARROT_QWEN_KOFFI: qwenKoffiPath(paths.runtimeDir),
      PYTHONNOUSERSITE: "1",
    },
  });
  return { worker, key, wheel, launch, ready: false };
}

async function infer(
  request: NativeLayoutRequest,
  session: NonNullable<typeof active>,
  signal: AbortSignal,
) {
  const dir = await mkdtemp(join(tmpdir(), "koharu-cuda-"));
  try {
    const input = join(dir, "input.f32"),
      output = join(dir, "output.bin"),
      config = join(dir, "request.json");
    const { width, height } = request;
    await transfer.run(
      { phase: "prepare", width, height, bitmap: request.bitmap, path: input },
      signal,
    );
    await writeFile(
      config,
      JSON.stringify({
        input,
        output,
        model: request.modelPath,
        wheel: session.wheel,
        wheelSha256: session.launch.wheel.expectedSha256,
        packageDir: session.launch.packageDir,
      }),
    );
    const result = await session.worker.run(
      ["-I", "-B", "-X", "utf8", session.launch.script, config],
      signal,
    );
    if (result !== "ready") return;
    if (!session.ready) {
      session.ready = true;
      logInfo("KoharuLayout execution provider ready", {
        provider: "cuda",
        requested: request.directMl,
        wheel: session.launch.wheel.fileName,
      });
    }
    return (
      (await transfer.run(
        { phase: "decode", width, height, path: output },
        signal,
      )) ?? undefined
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function tryCudaLayout(
  request: NativeLayoutRequest,
  signal?: AbortSignal,
) {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    request.providerPreference ||
    basename(dirname(request.modelPath)) !== "koharu-layout-rfdetr-highres-1920"
  )
    return;
  const selected = request.directMl?.computeGpuBackend;
  if (selected && selected !== "cuda" && selected !== "auto") return;
  const key = JSON.stringify([
    request.modelPath,
    selected,
    request.directMl?.ocrGpuCudaTag,
    request.directMl?.computeGpuIndex,
  ]);
  return enqueue(async () => {
    const running = signal ?? new AbortController().signal;
    running.throwIfAborted();
    if (failed.has(key)) return;
    try {
      if (active?.key !== key) {
        await active?.worker.dispose();
        active = await createSession(request, key, running);
      }
      if (active) return await infer(request, active, running);
    } catch (error) {
      await active?.worker.dispose();
      active = undefined;
      running.throwIfAborted();
      failed.add(key);
      logWarn("KoharuLayout CUDA unavailable; using the original CPU graph", {
        error,
      });
    }
  });
}

export function disposeCudaLayout() {
  return enqueue(async () => {
    const session = active;
    active = undefined;
    failed.clear();
    await session?.worker.dispose();
    const released = await transfer.dispose();
    return !!session || released;
  });
}
