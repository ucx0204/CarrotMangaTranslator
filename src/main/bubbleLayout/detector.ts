import { possibleMarginColumn, reviewMarginColumns } from "./printedMargin";
import { possibleClippedReading, clippedReadings } from "./clippedReading";
import { measureRimReading } from "../inpainting/workflowSideInk";
import { deserialize, serialize } from "node:v8";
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
import { borrowLayoutSession } from "./layoutSessionOwner";
import {
  cacheNativeLayoutResults,
  inputFingerprint,
  type NativeLayoutInference,
} from "./nativeResultCache";
import type { LayoutDetectionPass } from "./workflowLayoutDetections";
import {
  resolveKoharuInferenceBackend,
  runKoharuWasmInference,
} from "./wasmWorkerClient";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";
import { verticalStripRevision } from "../../shared/verticalStrip";
import { possibleBalloonMark, reviewBalloonMarks } from "./balloonMarks";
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
  runNativeInference: NativeLayoutInference;
}>;

const runNativeInference = cacheNativeLayoutResults(
  (request, signal, onAssetProgress) =>
    borrowLayoutSession(
      async () =>
        (await tryCudaLayout(request, signal, onAssetProgress)) ??
        nativeLayoutProcess.run(request, signal),
    ),
);

/** A background macOS process can outlive the editor and every model. */
export function releaseIdleLayoutResults() {
  runNativeInference.releaseIdle();
}

const defaultDependencies: KoharuDetectorDependencies = {
  loadImage: loadPageImage,
  prepareImage: prepareComicDetectorImage,
  resolveBackend: resolveKoharuInferenceBackend,
  runWasmInference: (input) =>
    borrowLayoutSession(() => runKoharuWasmInference(input)),
  runNativeInference,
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
    layoutPass?: LayoutDetectionPass;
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
  const pass = options.originalCrop ? undefined : options.layoutPass;
  if (dependencies.resolveBackend() === "wasm-worker") {
    return detectWasmLayout(image, options, dependencies, !!review, pass);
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
    ...(pass ? [pass] : []),
  );
  return exposeHints(result, !!review, bitmap);
}

async function detectWasmLayout(
  image: Electron.NativeImage,
  options: Parameters<typeof detectKoharuPageLayoutNow>[0],
  dependencies: KoharuDetectorDependencies,
  review: boolean,
  pass?: LayoutDetectionPass,
) {
  const prepared = review
    ? dependencies.prepareImage(image, options.signal, true)
    : dependencies.prepareImage(image, options.signal);
  const input = {
    modelPath: options.modelPath,
    imageWidth: prepared.imageWidth,
    imageHeight: prepared.imageHeight,
    rgbChw: prepared.rgbChw,
    signal: options.signal,
  };
  const result = pass
    ? await workflowWasmResult(input, pass, dependencies.runWasmInference)
    : await dependencies.runWasmInference(input);
  const eligible = review && !!prepared.isOpaque;
  return exposeHints(
    result,
    eligible,
    eligible && needsSourcePixels(result) ? image.toBitmap() : undefined,
  );
}

// WASM has no native result cache. Fingerprint the actual tensor before its
// buffer is transferred to the worker and retain only the original inference.
async function workflowWasmResult(
  input: Parameters<typeof runKoharuWasmInference>[0],
  pass: LayoutDetectionPass,
  infer: typeof runKoharuWasmInference,
) {
  const data = input.rgbChw;
  const key =
    "wasm:" +
    (await inputFingerprint({
      width: input.imageWidth,
      height: input.imageHeight,
      modelPath: input.modelPath,
      bitmap: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    }));
  const saved = await pass.consume?.take(key);
  input.signal?.throwIfAborted();
  if (saved) return deserialize(saved) as ComicPageDetectionResult;
  const result = await infer(input);
  input.signal?.throwIfAborted();
  await pass.capture?.spill(key, serialize(result));
  input.signal?.throwIfAborted();
  return result;
}

function needsSourcePixels(result: ComicPageDetectionResult) {
  return (
    result.rimReadings?.length ||
    result.detections.some(possibleBalloonMark) ||
    result.detections.some(possibleClippedReading) ||
    result.detections.some((d) => possibleMarginColumn(d, result))
  );
}

function hasHints(raw: ComicPageDetectionResult, review: boolean) {
  return (
    raw.letteringHints ||
    raw.clippedReadings ||
    raw.rimReadings ||
    (review && needsSourcePixels(raw))
  );
}

function exposeHints(
  raw: ComicPageDetectionResult,
  allow: boolean,
  bitmap?: Uint8Array,
): ComicPageDetectionResult {
  if (!hasHints(raw, allow)) return raw;
  if (
    !allow ||
    (bitmap && !opaquePage(bitmap, raw.imageWidth, raw.imageHeight))
  ) {
    const {
      letteringHints: _draw,
      rimReadings: _rims,
      clippedReadings: _clips,
      ...rest
    } = raw;
    return rest;
  }
  return verifiedHints(raw, bitmap);
}
function verifiedHints(raw: ComicPageDetectionResult, bitmap?: Uint8Array) {
  const { imageWidth: w, imageHeight: h } = raw;
  const result = bitmap
    ? reviewMarginColumns(reviewBalloonMarks(raw, bitmap), bitmap)
    : raw;
  const { rimReadings, ...prior } = result;
  const clips = bitmap ? clippedReadings(result, bitmap) : [];
  if (!rimReadings && !clips.length) return result;
  const safe =
    bitmap && rimReadings
      ? rimReadings.filter((rim) => measureRimReading(bitmap, w, h, rim))
      : [];
  return {
    ...prior,
    ...(safe.length && { rimReadings: safe }),
    ...(clips.length && { clippedReadings: clips }),
  };
}
