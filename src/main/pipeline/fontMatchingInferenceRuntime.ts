import { availableParallelism } from "node:os";
import * as onnxRuntimeWeb from "onnxruntime-web";
import {
  ONNXRUNTIME_WEB_WASM_BINARY_BYTES,
  ONNXRUNTIME_WEB_WASM_BINARY_FILE,
  ONNXRUNTIME_WEB_WASM_BINARY_SHA256,
  ONNXRUNTIME_WEB_WASM_MODULE_BYTES,
  ONNXRUNTIME_WEB_WASM_MODULE_FILE,
  ONNXRUNTIME_WEB_WASM_MODULE_SHA256,
  ONNXRUNTIME_WEB_VERSION,
} from "../bubbleLayout/constants";
import { onnxRuntimeNode } from "../runtimeSupport/nativeOnnxRuntime";
import { resolveFontMatchingThreads } from "./fontMatchingThreads";

export {
  ONNXRUNTIME_WEB_WASM_BINARY_BYTES,
  ONNXRUNTIME_WEB_WASM_BINARY_FILE,
  ONNXRUNTIME_WEB_WASM_BINARY_SHA256,
  ONNXRUNTIME_WEB_WASM_MODULE_BYTES,
  ONNXRUNTIME_WEB_WASM_MODULE_FILE,
  ONNXRUNTIME_WEB_WASM_MODULE_SHA256,
  ONNXRUNTIME_WEB_VERSION,
  onnxRuntimeNode,
  onnxRuntimeWeb,
};
export type FontMatchingWasmSessionOptions =
  onnxRuntimeWeb.InferenceSession.SessionOptions;

export function resolveFontMatchingWasmThreads(
  env: NodeJS.ProcessEnv = process.env,
  logicalProcessors = availableParallelism(),
): number {
  return resolveFontMatchingThreads(env, logicalProcessors, "wasm");
}
