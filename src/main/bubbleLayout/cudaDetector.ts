import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getAppPaths } from "../appPaths";
import { getLogPath, logInfo, logWarn } from "../logger";
import { AbortableExclusiveGate } from "../runtimeSupport/abortableExclusiveGate";
import { JsonLinesWorkerClient } from "../runtimeSupport/jsonLinesWorkerClient";
import { InferenceUtilityProcess } from "../runtimeSupport/inferenceUtilityProcess";
import {
  ensureRemoteFile,
  formatDownloadLabel,
  type RuntimeAssetProgress,
} from "../runtimeSupport/modelDownloads";
import { withLayoutAssetProgress, type LayoutAssetProgress } from "./assets";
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
const gate = new AbortableExclusiveGate();

async function createSession(
  request: NativeLayoutRequest,
  key: string,
  signal: AbortSignal,
  onProgress?: (event: RuntimeAssetProgress) => void,
) {
  const root = dirname(dirname(dirname(dirname(request.modelPath))));
  const paths = getAppPaths();
  const launch = await resolveKoharuCudaRuntime(
    root,
    request.directMl,
    signal,
    paths,
    { onProgress },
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
    label: formatDownloadLabel("layout"),
    url: asset.url,
    expectedSha256: asset.expectedSha256,
    minimumBytes: asset.bytes,
    maximumBytes: asset.bytes,
    expectedTotalBytes: asset.bytes,
    signal,
    onProgress,
  });
  const worker = new JsonLinesWorkerClient<{ config: string }>({
    workerName: "KoharuLayout CUDA",
    executable: launch.executable,
    args: ["-I", "-B", "-X", "utf8", launch.script, "--session"],
    env: {
      ...process.env,
      CUDA_VISIBLE_DEVICES: launch.gpuUuid,
      PYTHONNOUSERSITE: "1",
    },
    shutdownTimeoutMs: 10_000,
    buildExitError: (code, stderr) =>
      new Error(`KoharuLayout CUDA (${code}): ${stderr}`),
    buildNotRunningError: (stderr) => new Error(`KoharuLayout CUDA: ${stderr}`),
    sanitizeStderr: (value) => value,
    onStderr: () => {},
    onTerminationError: (error) =>
      logWarn("KoharuLayout CUDA shutdown failed", { error }),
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
    const { response } = session.worker.startRequest({ config }, signal);
    const result = await response;
    if (!result.ok)
      throw new Error(result.error || "KoharuLayout CUDA inference failed");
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
  onAssetProgress?: LayoutAssetProgress,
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
  return gate.run(async () => {
    const running = signal ?? new AbortController().signal;
    running.throwIfAborted();
    if (failed.has(key)) return;
    try {
      if (active?.key !== key) {
        await active?.worker.dispose();
        active = await withLayoutAssetProgress(
          running,
          onAssetProgress,
          (onProgress) => createSession(request, key, running, onProgress),
        );
      }
      if (active) return await infer(request, active, running);
    } catch (error) {
      await releaseActiveLayout();
      running.throwIfAborted();
      failed.add(key);
      logWarn("KoharuLayout CUDA unavailable; trying native ONNX inference", {
        error,
      });
    }
  }, signal);
}

export function disposeCudaLayout() {
  return gate.run(async () => {
    failed.clear();
    return releaseActiveLayout();
  });
}

async function releaseActiveLayout() {
  const session = active;
  // Discard the raster worker too when inference falls back to native ONNX.
  // Neither shutdown may prevent the other from being attempted.
  const [model, raster] = await Promise.allSettled([
    session?.worker.dispose(),
    transfer.dispose(),
  ]);
  if (model.status === "fulfilled") active = undefined;
  if (model.status === "rejected" && raster.status === "rejected")
    throw new AggregateError(
      [model.reason, raster.reason],
      "KoharuLayout cleanup failed.",
    );
  if (model.status === "rejected") throw model.reason;
  if (raster.status === "rejected") throw raster.reason;
  return !!session || raster.value;
}
