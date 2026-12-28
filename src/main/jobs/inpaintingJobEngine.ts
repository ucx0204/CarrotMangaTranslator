import { erasureRuntimeProgress } from "../inpainting/inpaintingEnginePool";
import {
  DEFAULT_INPAINTING_MODEL,
  type InpaintingModel,
} from "../../shared/inpaintingSettingsTypes";
import type { AppSettings } from "../../shared/settingsTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import type { InpaintingJobRuntime } from "./inpaintingJobRuntime";

type InpaintingEngineLease = Awaited<
  ReturnType<InpaintingJobRuntime["acquireEngine"]>
>;

export async function acquireInpaintingEngineIfNeeded({
  abortController,
  appSettings,
  context,
  emit,
  id,
  shouldAcquireEngine,
  pageCount,
  totalTargetBlocks,
  runtime,
  engine,
}: {
  abortController: AbortController;
  appSettings: AppSettings | null;
  context: InpaintingJobContext;
  emit: (event: JobEvent) => void;
  id: string;
  shouldAcquireEngine: boolean;
  pageCount: number;
  totalTargetBlocks: number;
  runtime: InpaintingJobRuntime;
  engine?: "codex";
}): Promise<InpaintingEngineLease | null> {
  if (!shouldAcquireEngine || totalTargetBlocks <= 0 || !appSettings) {
    return null;
  }
  const codexEngine = resolveCodexEngine(runtime, engine);
  if (codexEngine) {
    return codexEngine(context.appPaths, appSettings, abortController.signal);
  }
  const inpainting = appSettings.inpainting ?? {};
  const model = inpainting.model ?? DEFAULT_INPAINTING_MODEL;
  return runtime.acquireEngine({
    appPaths: context.appPaths,
    model,
    fluxBackend: inpainting.fluxBackend,
    fluxMode: inpainting.fluxMode,
    ideogramQ4LowMemory: inpainting.ideogramQ4LowMemory,
    koharuBackend: inpainting.koharuBackend,
    computeGpuIndex: appSettings.hardware?.computeGpuIndex,
    allowUnsafeLowMemoryFlux: inpainting.allowUnsafeLowMemoryFlux ?? false,
    signal: abortController.signal,
    onProgress: inpaintingAssetProgress({
      context,
      emit,
      id,
      model,
      pageCount,
      signal: abortController.signal,
    }),
  });
}

// The detector downloads during preparation. Lazy erasers can first need
// weights in the middle of a page, so resume the last actual page event.
export function inpaintingAssetProgress({
  context,
  emit,
  id,
  model = DEFAULT_INPAINTING_MODEL,
  pageCount,
  signal,
}: {
  context: InpaintingJobContext;
  emit: (event: JobEvent) => void;
  id: string;
  model?: InpaintingModel;
  pageCount: number;
  signal: AbortSignal;
}) {
  let resume: JobEvent | undefined;
  return erasureRuntimeProgress(model, signal, (detail, transfer) => {
    if (!resume) {
      const previous = context.jobs.get(id)?.lastEvent;
      resume =
        previous?.phase === "inpainting_preparing" ||
        previous?.phase === "inpainting_running"
          ? previous
          : {
              id,
              kind: "inpainting",
              status: "starting",
              phase: "inpainting_preparing",
              progressText: "",
              progressCurrent: 0,
              progressTotal: pageCount,
              pageTotal: pageCount,
            };
    }
    if (!detail && !transfer) {
      emit(resume);
      resume = undefined;
      return;
    }
    emit({ ...resume, detail, ...transfer });
  });
}

function resolveCodexEngine(runtime: InpaintingJobRuntime, engine?: "codex") {
  if (engine !== "codex") return null;
  if (!runtime.acquireCodexEngine)
    throw new Error("Codex 원문 제거를 사용할 수 없습니다.");
  return runtime.acquireCodexEngine;
}
