import { runLocalInference } from "../runtimeSupport/localInferenceSection";
import { createWorkerFontMatchingPageInferencePort } from "./fontMatchingInferenceWorkerClient";
import { resolveFontMatchingExecutionBackend } from "./fontMatchingPagePixelInference";
import type { FontMatchingPageInferencePort } from "./fontMatchingPagePixelInferenceTypes";

/** Font inference runs on the local GPU; share it in turn with other model jobs. */
export function createLocalFontMatchingPageInferencePort(
  dependencies: Parameters<typeof createWorkerFontMatchingPageInferencePort>[0],
): FontMatchingPageInferencePort & { avoidDirectMl: () => Promise<void> } {
  let port = createWorkerFontMatchingPageInferencePort(dependencies);
  let replacing: Promise<void> | undefined;
  let disposed = false;
  return {
    async avoidDirectMl() {
      if (disposed || resolveFontMatchingExecutionBackend() !== "dml") return;
      if (!replacing) {
        // The port is per job. A preceding chapter may have initialized a native worker.
        const previous = port;
        port = createWorkerFontMatchingPageInferencePort({
          ...dependencies,
          backend: "cpu",
        });
        replacing = Promise.resolve(previous.dispose?.());
      }
      await replacing;
    },
    inferPage: (request) =>
      runLocalInference(async () => {
        if (replacing) await replacing;
        return port.inferPage(request);
      }, request.signal),
    async dispose() {
      disposed = true;
      await Promise.all([replacing, port.dispose?.()]);
    },
  };
}
