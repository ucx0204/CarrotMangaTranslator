import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import type * as Ort from "onnxruntime-node";
import {
  KOHARU_LAYOUT_INPUT_SIZE,
  KOHARU_LAYOUT_MASK_SIZE,
  KOHARU_LAYOUT_QUERY_COUNT,
  KOHARU_LAYOUT_SCORE_THRESHOLDS,
} from "./constants";
import { parseLayoutForReview } from "./outputs";
import type { PreparedComicDetectorImage } from "./preprocess";
import {
  getKoharuLayoutSession,
  isKoharuProviderFailure,
  type KoharuLayoutSessionHandle,
  StaleDirectMlReadbackError,
  withKoharuSessionLease,
} from "./session";
import { onnxRuntimeNode as ort } from "../runtimeSupport/nativeOnnxRuntime";

export async function inferNativeLayout(
  prepared: PreparedComicDetectorImage,
  options: Parameters<typeof getKoharuLayoutSession>[0],
) {
  const input = new ort.Tensor("float32", prepared.rgbChw, [
    1,
    3,
    KOHARU_LAYOUT_INPUT_SIZE,
    KOHARU_LAYOUT_INPUT_SIZE,
  ]);
  try {
    const { outputs, provider } = await runNativeDetector(options, input);
    try {
      return {
        imageWidth: prepared.imageWidth,
        imageHeight: prepared.imageHeight,
        ...parseLayoutForReview(outputs, {
          width: prepared.imageWidth,
          height: prepared.imageHeight,
        }),
        executionProvider: provider,
      };
    } finally {
      disposeOutputs(outputs);
    }
  } finally {
    input.dispose();
  }
}

async function runNativeDetector(
  options: Parameters<typeof getKoharuLayoutSession>[0],
  input: Ort.TypedTensor<"float32">,
) {
  const handle = await getKoharuLayoutSession(options);
  try {
    return {
      outputs: await runKoharuSession(handle, input, options.signal),
      provider: handle.provider,
    };
  } catch (error) {
    throwIfAborted(options.signal);
    if (handle.provider !== "dml" || !isKoharuProviderFailure(error))
      throw error;
    try {
      const cpu = await getKoharuLayoutSession({
        ...options,
        providerPreference: ["cpu"],
      });
      return {
        outputs: await runKoharuSession(cpu, input, options.signal),
        provider: cpu.provider,
      };
    } catch (cpuError) {
      throwIfAborted(options.signal);
      throw new AggregateError(
        [error, cpuError],
        "Text Detector GPU와 CPU 처리가 모두 실패했습니다.",
        { cause: cpuError },
      );
    }
  }
}

async function runKoharuSession(
  { session, provider }: KoharuLayoutSessionHandle,
  input: Ort.TypedTensor<"float32">,
  signal?: AbortSignal,
): Promise<Ort.InferenceSession.ReturnType> {
  throwIfAborted(signal);
  const runOptions: Ort.InferenceSession.RunOptions = { terminate: false };
  const terminate = (): void => {
    runOptions.terminate = true;
  };
  signal?.addEventListener("abort", terminate, { once: true });
  try {
    const run = () =>
      session.run({ input }, ["dets", "labels", "masks"], runOptions);
    const outputs = await withKoharuSessionLease(
      session,
      signal,
      provider === "dml"
        ? () => runCheckedDirectMl(session, input, run, signal)
        : run,
    );
    if (signal?.aborted) disposeOutputs(outputs);
    throwIfAborted(signal);
    return outputs;
  } catch (error) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    throw error;
  } finally {
    signal?.removeEventListener("abort", terminate);
  }
}

const lastReadbacks = new WeakMap<
  Ort.InferenceSession,
  { boxesAndLabels: Buffer; masks: number; samples: Float32Array }
>();

// A hung device can report success once with the preceding page's buffers.
// Check before the lease ends so queued pages never run on that session.
async function runCheckedDirectMl(
  session: Ort.InferenceSession,
  input: Ort.TypedTensor<"float32">,
  run: () => Promise<Ort.InferenceSession.ReturnType>,
  signal?: AbortSignal,
) {
  const previous = lastReadbacks.get(session);
  lastReadbacks.delete(session);
  const outputs = await run();
  try {
    throwIfAborted(signal);
    const current = directMlReadback(input.data, outputs);
    if (current) {
      if (
        previous &&
        previous.boxesAndLabels.equals(current.boxesAndLabels) &&
        previous.masks === current.masks &&
        clearlyDifferentInputs(previous.samples, current.samples)
      )
        throw new StaleDirectMlReadbackError();
      lastReadbacks.set(session, current);
    }
    return outputs;
  } catch (error) {
    disposeOutputs(outputs);
    throw error;
  }
}

const logitThresholds = KOHARU_LAYOUT_SCORE_THRESHOLDS.map((score) =>
  Math.log(score / (1 - score)),
);

function directMlReadback(
  input: Float32Array,
  outputs: Ort.InferenceSession.ReturnType,
) {
  const side = KOHARU_LAYOUT_INPUT_SIZE;
  const plane = KOHARU_LAYOUT_MASK_SIZE ** 2;
  const stride = logitThresholds.length + 1; // Includes the background class.
  const widths = [4, stride, plane];
  const fields = ["dets", "labels", "masks"].map((key) => outputs[key]?.data);
  if (
    input.length !== 3 * side ** 2 ||
    !fields.every(
      (field, i): field is Float32Array =>
        field instanceof Float32Array &&
        field.length === widths[i] * KOHARU_LAYOUT_QUERY_COUNT,
    )
  )
    return;
  const [dets, labels, masks] = fields;
  // Include all raw boxes and logits. Check every float of each candidate
  // mask, without scanning the entire 276 MB buffer or keeping tensor views.
  let checksum: number | undefined;
  for (let query = 0; query < KOHARU_LAYOUT_QUERY_COUNT; query++) {
    if (
      !(dets[query * 4 + 2] > 0 && dets[query * 4 + 3] > 0) ||
      !logitThresholds.some((limit, id) => labels[query * stride + id] > limit)
    )
      continue;
    const offset = query * plane;
    checksum = crc32(masks.subarray(offset, offset + plane), checksum);
  }
  if (checksum === undefined) return;
  const boxesAndLabels = createHash("sha256")
    .update(dets)
    .update(labels)
    .digest();
  // Sample the actual normalized, letterboxed input, independent of source size.
  const grid = 16;
  const step = side / grid;
  const samples = new Float32Array(3 * grid ** 2);
  let index = 0;
  for (let y = step / 2; y < 3 * side; y += step)
    for (let x = step / 2; x < side; x += step)
      samples[index++] = input[y * side + x];
  return { boxesAndLabels, masks: checksum, samples };
}

function clearlyDifferentInputs(previous: Float32Array, current: Float32Array) {
  // A full ImageNet standard deviation at >= 1/16 of the sampled channels.
  let changed = 0;
  for (let i = 0; i < current.length; i++)
    if (Math.abs(previous[i] - current[i]) > 1) changed++;
  return changed >= current.length / 16;
}

function disposeOutputs(outputs: Ort.InferenceSession.ReturnType): void {
  for (const value of Object.values(outputs)) {
    value.dispose?.();
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}
