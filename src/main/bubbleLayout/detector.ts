import type { DirectMlDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";
import type { ImageDecodeFallback } from "../inpainting/inpaintingTypes";
import { loadPageImage } from "../inpainting/imageIO";
import type {
  ComicPageDetectionResult,
  KoharuExecutionProvider,
} from "./contracts";
import {
  prepareComicDetectorImage,
  opaquePage,
  type PreparedComicDetectorImage,
} from "./preprocess";
import { tryCudaLayout } from "./cudaDetector";
import type { LayoutAssetProgress } from "./assets";
import { nativeLayoutProcess } from "./session";
import { cacheNativeLayoutResults } from "./nativeResultCache";
import {
  resolveKoharuInferenceBackend,
  runKoharuWasmInference,
} from "./wasmWorkerClient";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";
import { verticalStripRevision } from "../../shared/verticalStrip";
import { detectVerticalStrip } from "./stripDetection";

type KoharuDetectorDependencies = Readonly<{
  loadImage: (
    imagePath: string,
    decodeFallback?: ImageDecodeFallback,
  ) => Promise<Electron.NativeImage>;
  prepareImage: (
    image: Electron.NativeImage,
    signal?: AbortSignal,
    review?: boolean,
  ) => PreparedComicDetectorImage;
  resolveBackend: typeof resolveKoharuInferenceBackend;
  runWasmInference: typeof runKoharuWasmInference;
  runNativeInference: ReturnType<typeof cacheNativeLayoutResults>;
}>;

const defaultDependencies: KoharuDetectorDependencies = {
  loadImage: loadPageImage,
  prepareImage: prepareComicDetectorImage,
  resolveBackend: resolveKoharuInferenceBackend,
  runWasmInference: runKoharuWasmInference,
  runNativeInference: cacheNativeLayoutResults(
    async (request, signal, onAssetProgress) =>
      (await tryCudaLayout(request, signal, onAssetProgress)) ??
      nativeLayoutProcess.run(request, signal),
  ),
};

/** Layout detection is a local inference stage shared with detection and OCR. */
export function detectKoharuPageLayout(
  options: Parameters<typeof detectKoharuPageLayoutNow>[0],
  dependencies?: KoharuDetectorDependencies,
): Promise<ComicPageDetectionResult> {
  return runLocalInference(
    () => detectKoharuPageLayoutNow(options, dependencies),
    options.signal,
  );
}

async function detectKoharuPageLayoutNow(
  options: {
    /** Callers must pass the original page image, not an inpainted derivative. */
    imagePath: string;
    /** Already decoded original crop used for a second native-scale text pass. */
    originalCrop?: Electron.NativeImage;
    reviewLettering?: boolean;
    modelPath: string;
    directMl?: DirectMlDeviceRequest;
    providerPreference?: readonly KoharuExecutionProvider[];
    signal?: AbortSignal;
    onAssetProgress?: LayoutAssetProgress;
    decodeFallback?: ImageDecodeFallback;
  },
  dependencies: KoharuDetectorDependencies = defaultDependencies,
): Promise<ComicPageDetectionResult> {
  options.signal?.throwIfAborted();
  const image =
    options.originalCrop ??
    (await dependencies.loadImage(options.imagePath, options.decodeFallback));
  options.signal?.throwIfAborted();
  const { width, height } = image.getSize();
  if (!options.originalCrop && verticalStripRevision(width, height))
    return detectVerticalStrip(
      image,
      (originalCrop) =>
        detectKoharuPageLayoutNow({ ...options, originalCrop }, dependencies),
      options.signal,
    );
  const review = !options.originalCrop && options.reviewLettering;
  if (dependencies.resolveBackend() === "wasm-worker") {
    const prepared = review
      ? dependencies.prepareImage(image, options.signal, true)
      : dependencies.prepareImage(image, options.signal);
    const result = await dependencies.runWasmInference({
      modelPath: options.modelPath,
      imageWidth: prepared.imageWidth,
      imageHeight: prepared.imageHeight,
      rgbChw: prepared.rgbChw,
      signal: options.signal,
    });
    return exposeHints(result, !!review && !!prepared.isOpaque);
  }
  const bitmap = image.toBitmap();
  const result = await dependencies.runNativeInference(
    {
      bitmap,
      width,
      height,
      modelPath: options.modelPath,
      directMl: options.directMl,
      providerPreference: options.providerPreference,
    },
    options.signal,
    options.onAssetProgress,
  );
  return exposeHints(result, !!review, bitmap);
}

function exposeHints(
  result: ComicPageDetectionResult,
  allow: boolean,
  bitmap?: Uint8Array,
): ComicPageDetectionResult {
  if (
    !result.letteringHints ||
    (allow &&
      (!bitmap || opaquePage(bitmap, result.imageWidth, result.imageHeight)))
  )
    return result;
  const { letteringHints: _hints, ...prior } = result;
  return prior;
}
