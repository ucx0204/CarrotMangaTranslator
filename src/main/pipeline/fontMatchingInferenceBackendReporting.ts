import {
  resolveFontMatchingExecutionBackend,
  type FontMatchingExecutionBackend,
} from "./fontMatchingPagePixelInference";

type BackendReporter = (message: string, detail: unknown) => void;

export function reportFontMatchingInferenceBackend({
  activeBackend,
  requestedBackend = resolveFontMatchingExecutionBackend(),
  reportInfo,
  reportWarning,
}: {
  activeBackend: FontMatchingExecutionBackend;
  requestedBackend?: FontMatchingExecutionBackend;
  reportInfo?: BackendReporter;
  reportWarning?: BackendReporter;
}): void {
  const detail = { requestedBackend, activeBackend };
  if (activeBackend === requestedBackend) {
    reportInfo?.("Font matching inference backend ready", detail);
    return;
  }
  reportWarning?.(
    "Font matching native backend unavailable. Using WASM fallback.",
    detail,
  );
}
