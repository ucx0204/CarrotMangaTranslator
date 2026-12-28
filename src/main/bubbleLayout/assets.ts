import { join } from "node:path";
import {
  ensureRemoteFile,
  formatDownloadLabel,
  hfResolveUrl,
  type RuntimeAssetProgress,
} from "../runtimeSupport/modelDownloads";
import {
  KOHARU_LAYOUT_ONNX_BYTES,
  KOHARU_LAYOUT_ONNX_FILE,
  KOHARU_LAYOUT_ONNX_REPO,
  KOHARU_LAYOUT_ONNX_REVISION,
  KOHARU_LAYOUT_ONNX_SHA256,
} from "./constants";

export const KOHARU_LAYOUT_ONNX_URL = hfResolveUrl(
  KOHARU_LAYOUT_ONNX_REPO,
  KOHARU_LAYOUT_ONNX_FILE,
  KOHARU_LAYOUT_ONNX_REVISION,
);

export type KoharuLayoutAssets = {
  modelPath: string;
};

export type LayoutAssetProgress = (
  event: RuntimeAssetProgress | undefined,
) => void;

/** Release the progress bar before inference. A cache hit never owns it. */
export async function withLayoutAssetProgress<T>(
  signal: AbortSignal | undefined,
  report: LayoutAssetProgress | undefined,
  load: (onProgress?: (event: RuntimeAssetProgress) => void) => Promise<T>,
): Promise<T> {
  if (!report) return load();
  let started = false;
  try {
    return await load((event) => {
      if (signal?.aborted || event.progressMode === "log-only") return;
      started = true;
      report(event);
    });
  } finally {
    if (started && !signal?.aborted) report(undefined);
  }
}

export async function ensureKoharuLayoutAssets(options: {
  dataRoot: string;
  signal?: AbortSignal;
  onAssetProgress?: LayoutAssetProgress;
  onProgress?: (progress: RuntimeAssetProgress) => void;
}): Promise<KoharuLayoutAssets> {
  throwIfAborted(options.signal);
  const modelPath = await withLayoutAssetProgress(
    options.signal,
    options.onAssetProgress,
    (onProgress) =>
      ensureRemoteFile({
        modelDir: join(
          options.dataRoot,
          "models",
          "bubble-layout",
          "koharu-layout-rfdetr-highres-1920",
        ),
        url: KOHARU_LAYOUT_ONNX_URL,
        fileName: KOHARU_LAYOUT_ONNX_FILE,
        label: formatDownloadLabel("layout"),
        expectedSha256: KOHARU_LAYOUT_ONNX_SHA256,
        minimumBytes: KOHARU_LAYOUT_ONNX_BYTES,
        expectedTotalBytes: KOHARU_LAYOUT_ONNX_BYTES,
        maximumBytes: KOHARU_LAYOUT_ONNX_BYTES,
        progressPhase: "bubble_layout_preparing",
        signal: options.signal,
        onProgress: onProgress ?? options.onProgress,
      }),
  );
  throwIfAborted(options.signal);
  return { modelPath };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}
