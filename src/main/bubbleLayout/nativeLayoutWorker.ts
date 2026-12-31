import { serveInference } from "../runtimeSupport/inferenceUtilityHost";
import { createWorkerDetectorInput } from "./preprocess";
import { inferNativeLayout } from "./nativeDetector";
import type { NativeLayoutRequest } from "./contracts";

const withInput = createWorkerDetectorInput();
serveInference(({ bitmap, width, height, ...options }: NativeLayoutRequest) =>
  withInput({ bitmap, width, height }, (rgbChw) =>
    inferNativeLayout(
      { imageWidth: width, imageHeight: height, rgbChw },
      options,
    ),
  ),
);
