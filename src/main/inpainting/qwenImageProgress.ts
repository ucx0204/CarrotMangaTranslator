import { AsyncLocalStorage } from "node:async_hooks";
import type { InpaintingRuntimeProgress } from "./inpaintingEngine";

type Report = (event: InpaintingRuntimeProgress) => void;
const current = new AsyncLocalStorage<{ report?: Report }>();

/** One worker can queue crops from several leases. A process started for a
 * crop can outlive the crop, so drop the job reference when it finishes. */
export async function withQwenProgress(
  report: Report,
  run: () => Promise<void>,
) {
  const scope: { report?: Report } = { report };
  try {
    await current.run(scope, run);
  } finally {
    scope.report = undefined;
  }
}

export function reportQwenProgress(event: InpaintingRuntimeProgress) {
  current.getStore()?.report?.(event);
}

/** Optional weights can be requested after the primary engine is ready. */
export async function prepareQwenAsset(
  load: (options: {
    modelDir: string;
    signal?: AbortSignal;
    onProgress: Report;
  }) => Promise<string>,
  modelDir: string,
  signal?: AbortSignal,
) {
  const scope = current.getStore();
  let started = false;
  let finished = false;
  try {
    return await load({
      modelDir,
      signal,
      onProgress(event) {
        if (finished || signal?.aborted) return;
        if (event.progressMode !== "log-only") started = true;
        scope?.report?.(event);
      },
    });
  } finally {
    finished = true;
    if (started && !signal?.aborted)
      scope?.report?.({
        progressText: "Qwen Image 2.1",
        progressMode: "log-only",
        assetsReady: true,
      });
  }
}
