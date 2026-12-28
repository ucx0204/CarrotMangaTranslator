import { normalizeComputeGpuIndex } from "../../shared/gpuSettings";
import type { IdeogramVariant } from "../../shared/ideogramModels";
import {
  isIdeogramCudaBackend,
  type FluxBackend,
} from "../../shared/inpaintingSettingsTypes";
import { detectBestGpuInfo } from "../gpuInfo";
import { assertIdeogramPlatform } from "../runtimeSupport/ideogramRuntime";
import { queryWindowsGpuMemoryAdapters } from "../runtimeSupport/windowsDirectMlAdapter";
import { ideogramGpuPolicy, type IdeogramBackend } from "./ideogramEngine";

const hardware = {
  checkPlatform: assertIdeogramPlatform,
  detect: detectBestGpuInfo,
  memoryAdapters: queryWindowsGpuMemoryAdapters,
};

/** Lettering and erasure must honor the same saved backend and device.
 * CUDA UUID and selected board are verified by the engine before installation.
 * For Vulkan, check physical capacity before downloading, then let the pinned
 * native runtime verify the exact Vulkan ordinal and its counters. */
export async function resolveIdeogramBackend(
  requested: FluxBackend | undefined,
  computeGpuIndex: number | undefined,
  signal: AbortSignal | undefined,
  variant: IdeogramVariant,
  probe = hardware,
): Promise<IdeogramBackend> {
  signal?.throwIfAborted();
  if (normalizeComputeGpuIndex(computeGpuIndex) !== computeGpuIndex)
    throw new Error("잘못된 GPU 번호입니다.");
  if (isIdeogramCudaBackend(requested)) {
    probe.checkPlatform("cuda");
    return "cuda";
  }
  switch (requested) {
    case "metal-native":
      probe.checkPlatform("metal");
      if (computeGpuIndex !== undefined && computeGpuIndex !== 0)
        throw new Error("Apple Silicon에서는 자동 또는 GPU 0을 선택해 주세요.");
      return "metal";
    case "vulkan-native":
      probe.checkPlatform("vulkan");
      await checkRadeon(probe, signal, variant);
      return "vulkan";
    default:
      throw new Error(
        "Ideogram은 NVIDIA CUDA, Radeon Vulkan 또는 Apple Silicon Metal을 사용합니다. 하드웨어 설정을 확인해 주세요.",
      );
  }
}

async function checkRadeon(
  probe: typeof hardware,
  signal: AbortSignal | undefined,
  variant: IdeogramVariant,
) {
  const gpu = await probe.detect();
  signal?.throwIfAborted();
  if (gpu?.vendor !== "amd" || !gpu.supportsVulkan || !gpu.name)
    throw new Error("Ideogram Vulkan을 실행할 Radeon GPU를 찾지 못했습니다.");
  const boards = await probe.memoryAdapters(gpu.name);
  signal?.throwIfAborted();
  const bytes = Math.max(...boards.map((board) => board.dedicatedVideoMemory));
  ideogramGpuPolicy(variant, "vulkan").checkBoard(bytes / 1024 ** 2, 0, false);
}
