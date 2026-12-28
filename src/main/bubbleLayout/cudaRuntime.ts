import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AppPaths } from "../appPaths";
import { queryNvidiaGpuInfo } from "../gpuInfo";
import { installedQwenControlPython } from "../inpainting/qwenControlRuntime";
import { resolveHardwareDefaults } from "../settings/hardwareDefaults";
import {
  loadSimplePageRuntime,
  type SimplePageRuntime,
} from "../simplePageRuntime";
import type { DirectMlDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";
import type { RuntimeAssetProgress } from "../runtimeSupport/modelDownloads";
import { koharuCudaWheel } from "./cudaWheel";

const execute = promisify(execFile);

async function selectedCudaGpu(index?: number, query = queryNvidiaGpuInfo) {
  const gpu = await query(index);
  if (!gpu?.nvidiaUuid || (gpu.computeCapability ?? 0) < 7.5)
    throw new Error(
      "KoharuLayout CUDA requires an NVIDIA GPU with compute capability 7.5 or later",
    );
  return {
    uuid: gpu.nvidiaUuid,
    cudaTag: resolveHardwareDefaults(gpu).ocrGpuCudaTag,
  };
}

export async function resolveKoharuCudaRuntime(
  root: string,
  device: DirectMlDeviceRequest = {},
  signal: AbortSignal,
  paths: Pick<AppPaths, "runtimeDir" | "toolsDir" | "ocrRuntimeDir">,
  ports: {
    queryGpu?: typeof queryNvidiaGpuInfo;
    ensureOcrRuntime?: SimplePageRuntime["ensureOcrRuntime"];
    onProgress?: (event: RuntimeAssetProgress) => void;
  } = {},
) {
  const qwen = installedQwenControlPython(root);
  const installed = existsSync(qwen);
  // An implicit layout pass may reuse Qwen, but only a GPU request provisions Hayai.
  if (!installed && !device.computeGpuBackend) return;
  const gpu = await selectedCudaGpu(device.computeGpuIndex, ports.queryGpu);
  const script = join(paths.runtimeDir, "koharu-layout-cuda.py");

  async function probe(executable: string, packageDir?: string) {
    const { stdout } = await execute(
      executable,
      ["-I", "-B", "-X", "utf8", script, "--probe", packageDir ?? ""],
      {
        signal,
        timeout: 15_000,
        windowsHide: true,
      },
    );
    return {
      executable,
      packageDir,
      gpuUuid: gpu.uuid,
      script,
      wheel: koharuCudaWheel(stdout.trim()),
    };
  }
  if (installed) {
    try {
      return await probe(qwen);
    } catch (error) {
      signal.throwIfAborted();
      if (!device.computeGpuBackend) throw error;
      // A partial optional Qwen installation must not block the managed CUDA runtime.
    }
  }
  const ensure =
    ports.ensureOcrRuntime ??
    loadSimplePageRuntime(paths.runtimeDir).ensureOcrRuntime;
  const runtime = await ensure({
    workingDir: root,
    toolsDir: paths.toolsDir,
    ocrRuntimeDir: paths.ocrRuntimeDir,
    ocrPipeline: "hayai",
    ocrRuntimePurpose: "cuda-libraries",
    ocrDevice: "gpu",
    ocrGpuBackend: "cuda",
    ocrGpuCudaTag: device.ocrGpuCudaTag ?? gpu.cudaTag,
    computeGpuIndex: device.computeGpuIndex,
    abortSignal: signal,
    onProgress: (event: RuntimeAssetProgress & { phase: string }) => {
      if (event.phase === "ocr_downloading") ports.onProgress?.(event);
    },
  });
  signal.throwIfAborted();
  if (!runtime.pythonPath)
    throw new Error("Hayai CUDA runtime has no Python executable");
  return probe(
    runtime.pythonPath,
    runtime.usesTargetPackageDir ? runtime.packageDir : undefined,
  );
}
