import { join } from "node:path";
import type { InferenceSession, Tensor } from "onnxruntime-node";
import { InferenceUtilityProcess } from "../runtimeSupport/inferenceUtilityProcess";
import { openQwenFloatSession } from "./qwenSingleCropModel";
import {
  priorTensors,
  priorBitmap,
  jacketTensor,
  jacketLines,
  type ArtworkFrame,
} from "./qwenFloatPixels";
import type { PixelRect } from "./maskGeometry";

type Request = {
  modelPath: string;
  threads: number;
  frame: ArtworkFrame;
} & (
  | { kind: "prior" }
  | { kind: "jacket"; target: { width: number; height: number } }
);

export function createQwenFloatProcess<K extends Request["kind"]>() {
  return new InferenceUtilityProcess<
    Request & { kind: K },
    K extends "prior" ? Uint8Array : PixelRect[]
  >(join(__dirname, "qwenFloatWorker.js"), "Qwen artwork CPU inference");
}

type Feed = { name?: string; data: Float32Array; dims: number[] };

/** A process belongs to one substrate or verifier. Its session dies with it. */
export function createQwenFloatInference() {
  let session: InferenceSession | undefined;
  return async (request: Request) => {
    const { modelPath, threads, kind, frame } = request;
    const { onnxRuntimeNode: ort } =
      await import("../runtimeSupport/nativeOnnxRuntime.js");
    session ??= await openQwenFloatSession(
      ort.InferenceSession,
      modelPath,
      {
        executionProviders: ["cpu"],
        intraOpNumThreads: threads,
        interOpNumThreads: 1,
      },
      kind === "prior",
    );
    const inputs: Feed[] =
      kind === "prior" ? priorTensors(frame) : jacketTensor(frame);
    const feeds: Record<string, Tensor> = {};
    let values: InferenceSession.ReturnType = {};
    try {
      for (const { name, data, dims } of inputs)
        feeds[name ?? session.inputNames[0]] = new ort.Tensor(
          "float32",
          data,
          dims,
        );
      values = await session.run(feeds);
      const output = values[session.outputNames[0]];
      if (!(output?.data instanceof Float32Array))
        throw new Error("Qwen CPU 모델의 출력 형식이 올바르지 않습니다.");
      return kind === "prior"
        ? priorBitmap(output.data, output.dims, frame)
        : jacketLines(output.data, output.dims, request.target);
    } finally {
      for (const tensor of Object.values(values)) tensor.dispose();
      for (const tensor of Object.values(feeds)) tensor.dispose();
    }
  };
}
