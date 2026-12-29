type FluxUnchangedCropStats = {
  changedRatio: number;
  crop: number;
  meanDelta: number;
};

export type FluxInpaintSummary = {
  coveredWindows: number;
  eligibleWindows: number;
  processedWindows: number;
  unchangedStats: FluxUnchangedCropStats[];
  unchangedWindows: number;
};

export function reportFluxInpaintSummary(
  {
    coveredWindows,
    eligibleWindows,
    processedWindows,
    unchangedStats,
    unchangedWindows,
  }: FluxInpaintSummary,
  diagnostics: { warn: (message: string, detail?: unknown) => void },
  requirePixelChange: boolean,
  model = "Flux",
): void {
  const skippedWindows = Math.max(
    0,
    eligibleWindows - processedWindows - coveredWindows,
  );
  if (skippedWindows > 0) {
    diagnostics.warn(
      processedWindows === 0
        ? `${model} inpainting skipped every eligible crop`
        : `${model} inpainting skipped one or more eligible crops`,
      {
        eligibleWindows,
        processedWindows,
      },
    );
  }
  if (processedWindows === 0) {
    if (eligibleWindows === 0) {
      diagnostics.warn(`${model} inpainting received no eligible crop`, {
        eligibleWindows,
      });
    }
    if (requirePixelChange && skippedWindows > 0) {
      throw new Error(
        "선택한 영역을 지우지 못했습니다. 지울 범위를 확인해 주세요.",
      );
    }
    return;
  }
  if (unchangedWindows <= 0) return;
  diagnostics.warn(
    unchangedWindows === processedWindows
      ? `${model} inpainting left every masked crop effectively unchanged`
      : `${model} inpainting left one or more masked crops effectively unchanged`,
    { eligibleWindows, processedWindows, unchangedStats },
  );
  const changedWindows = processedWindows - unchangedWindows;
  if (requirePixelChange && changedWindows <= 0) {
    throw new Error(
      "선택한 영역을 지우지 못했습니다. 지울 범위를 확인해 주세요.",
    );
  }
}
