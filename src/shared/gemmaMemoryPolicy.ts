import type { GemmaModelPresetId } from "./modelPresets";
import type { GemmaVramMode } from "./settingsTypes";

const GEMMA_UNIFIED_MEMORY_REQUIREMENTS_MB: Record<GemmaVramMode, number> = {
  lowVram26b: 24 * 1024,
  minimum12b: 16 * 1024,
  economy26b: 24 * 1024,
  full31b: 32 * 1024,
};

export const GEMMA_DEDICATED_VRAM_REQUIREMENTS_MB: Record<
  GemmaVramMode,
  number
> = {
  lowVram26b: 8 * 1024,
  minimum12b: 8 * 1024,
  economy26b: 16 * 1024,
  full31b: 24 * 1024,
};

/** Driver APIs commonly report a few MiB below the GPU's advertised tier. */
const GEMMA_DEDICATED_VRAM_REPORTING_TOLERANCE_MB = 128;

export function meetsGemmaDedicatedVramRequirement(
  mode: GemmaVramMode,
  availableMemoryMb: number,
): boolean {
  if (!Number.isFinite(availableMemoryMb) || availableMemoryMb <= 0) {
    return false;
  }
  return (
    availableMemoryMb + GEMMA_DEDICATED_VRAM_REPORTING_TOLERANCE_MB >=
    GEMMA_DEDICATED_VRAM_REQUIREMENTS_MB[mode]
  );
}

// Empty-cache translation on Apple Silicon uses the model and its projector.
// Metal disables QAT MTP and requires the Q4_K_M DFlash head for legacy 31B.
// Both 26B QAT memory modes use the very same pair of files.
const qat26bBytes = 16_796_015_520 + 1_194_827_776;
export const GEMMA_METAL_DOWNLOAD_BYTES: Record<GemmaModelPresetId, number> = {
  lowVram26b: qat26bBytes,
  minimum12b: 7_381_382_496 + 175_115_616,
  qat12b: 7_381_381_760 + 175_115_264,
  economy26b: 12_222_405_664 + 806_408_544,
  qat26b: qat26bBytes,
  full31b: 13_761_352_800 + 1_198_957_408 + 912_636_896,
  qat31b: 18_687_062_176 + 1_200_726_016,
};

export type GemmaUnifiedMemoryEvaluation = {
  allowed: boolean;
  requiresExplicitAlphaConfirmation: boolean;
  requiredMemoryMb: number;
  availableMemoryMb: number;
  shortageMb: number;
};

export function evaluateGemmaUnifiedMemory(
  mode: GemmaVramMode,
  availableMemoryMb: number,
  allowUnsafeUnifiedMemory = false,
): GemmaUnifiedMemoryEvaluation {
  const requiredMemoryMb = GEMMA_UNIFIED_MEMORY_REQUIREMENTS_MB[mode];
  const normalizedAvailable = Number.isFinite(availableMemoryMb)
    ? Math.max(0, Math.round(availableMemoryMb))
    : 0;
  const shortageMb = Math.max(0, requiredMemoryMb - normalizedAvailable);
  const requiresExplicitAlphaConfirmation = shortageMb > 0;
  return {
    allowed:
      !requiresExplicitAlphaConfirmation || allowUnsafeUnifiedMemory === true,
    requiresExplicitAlphaConfirmation,
    requiredMemoryMb,
    availableMemoryMb: normalizedAvailable,
    shortageMb,
  };
}

export function resolveRecommendedGemmaVramModeForUnifiedMemory(
  availableMemoryMb: number,
): GemmaVramMode | null {
  if (availableMemoryMb >= GEMMA_UNIFIED_MEMORY_REQUIREMENTS_MB.full31b) {
    return "full31b";
  }
  if (availableMemoryMb >= GEMMA_UNIFIED_MEMORY_REQUIREMENTS_MB.economy26b) {
    return "economy26b";
  }
  if (availableMemoryMb >= GEMMA_UNIFIED_MEMORY_REQUIREMENTS_MB.minimum12b) {
    return "minimum12b";
  }
  return null;
}
