import { AsyncLocalStorage } from "node:async_hooks";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import {
  buildPatternPageMask,
  type PatternMaskContext,
} from "./patternPageMask";

type Options = Parameters<typeof buildPatternPageMask>[0];
type Task = { kind: "pattern-page-mask"; options: Omit<Options, "signal"> };
type Batch = {
  worker?: Worker;
  processedBytes: number;
  busy: boolean;
  closed: boolean;
  idle?: NodeJS.Timeout;
  stopping?: Promise<number | { error: unknown }>;
};
const current = new AsyncLocalStorage<Batch>();
function localBuffer(value: Uint8Array): Buffer {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/** Transfer the large mask planes once. Several block bindings can refer to
 * the very same plane and must remain aliases in the returned context. */
function transferMasks(context: PatternMaskContext) {
  const buffers = new Set<ArrayBuffer>([
    context.pageMask.buffer as ArrayBuffer,
  ]);
  for (const plane of [
    ...context.inpaintWindowMasks,
    ...context.inpaintCompositeMasks,
    ...context.inpaintWindowConstraints,
    ...context.validationWindowMasks,
  ]) {
    if (plane) buffers.add(plane.data.buffer as ArrayBuffer);
  }
  // A measured paper mask is already a validation plane. Transfer its
  // colour samples too, instead of cloning the gradient in the parent.
  for (const { patch } of context.measuredPaper ?? [])
    buffers.add(patch.pixels.buffer as ArrayBuffer);
  for (const patch of context.supplementalPaper ?? []) {
    buffers.add(patch.data.buffer as ArrayBuffer);
    buffers.add(patch.pixels.buffer as ArrayBuffer);
  }
  return [...buffers];
}
function build(options: Task["options"]) {
  const context = buildPatternPageMask({
    ...options,
    bitmap: localBuffer(options.bitmap),
    sourceEvidenceBitmap:
      options.sourceEvidenceBitmap && localBuffer(options.sourceEvidenceBitmap),
  });
  parentPort?.postMessage(context, transferMasks(context));
}

// The persisted detector may expose a small typed view into the whole
// serialized page. Send only those rows, never the unrelated backing bytes.
function transferInputs(input: Task["options"]) {
  const transfer: ArrayBuffer[] = [];
  // Electron clones full views through the structured-clone serializer too.
  // Transfer exact-size private copies instead, without detaching caller memory.
  const copy = (src: Buffer) => {
    const bytes = new Uint8Array(src);
    transfer.push(bytes.buffer);
    return Buffer.from(bytes.buffer);
  };
  const { bitmap, sourceEvidenceBitmap } = input;
  input.bitmap = copy(bitmap);
  if (sourceEvidenceBitmap)
    input.sourceEvidenceBitmap =
      sourceEvidenceBitmap === bitmap
        ? input.bitmap
        : copy(sourceEvidenceBitmap);

  const segmentation = input.typographySegmentation;
  if (segmentation) {
    const detections = segmentation.detections.map((d) => {
      const v = d.mask?.logits;
      if (!d.mask || !v) return d;
      const logits = v.slice();
      transfer.push(logits.buffer);
      return { ...d, mask: { ...d.mask, logits } };
    });
    input.typographySegmentation = { ...segmentation, detections };
  }
  const owners = input.sourceEraseConstraintsByBlock;
  if (owners) {
    const compact = { ...owners };
    for (const [id, mask] of Object.entries(owners)) {
      const data = Uint8Array.from(mask.data);
      transfer.push(data.buffer);
      compact[id] = { ...mask, data };
    }
    input.sourceEraseConstraintsByBlock = compact;
  }
  return transfer;
}

// Only worker-private structured clones are detached, and only after the
// result and every shared validation plane have been sent back. Otherwise a
// warm isolate can retain several full-resolution inputs until its next GC.
function releaseInputs(o: Task["options"]) {
  const planes = [
    o.bitmap,
    o.sourceEvidenceBitmap,
    ...(o.typographySegmentation?.detections ?? []).map((d) => d.mask?.logits),
    ...Object.values(o.sourceEraseConstraintsByBlock ?? {}).map((m) => m.data),
  ];
  for (const plane of planes) {
    const b = plane?.buffer;
    if (
      b instanceof ArrayBuffer &&
      b.byteLength &&
      "transfer" in b &&
      typeof b.transfer === "function"
    )
      b.transfer(0);
  }
}

const task = workerData as Task | { kind: "pattern-mask-batch" } | null;
if (!isMainThread && parentPort) {
  if (task?.kind === "pattern-page-mask") build(task.options);
  if (task?.kind === "pattern-mask-batch")
    parentPort.on("message", (options: Task["options"]) => {
      build(options);
      releaseInputs(options);
    });
}

function retire(batch: Batch) {
  clearTimeout(batch.idle);
  batch.processedBytes = 0;
  const worker = batch.worker;
  if (worker) {
    batch.worker = undefined;
    // An idle timeout can run outside a task. Carry the rejection to the next
    // borrow or final close, without leaving an unhandled promise.
    batch.stopping = worker.terminate().catch((error: unknown) => ({ error }));
  }
}

async function waitForRetirement(batch: Batch) {
  const result = await batch.stopping;
  if (typeof result === "object") throw result.error;
  batch.stopping = undefined;
}

/** Reuse code only within a serial erasure stage. Do not retain a worker
 * throughout slow GPU inference, into lettering, or after cancellation. */
export async function withPatternMaskBatch<T>(run: () => Promise<T>) {
  if (process.type !== "browser" || !isMainThread || current.getStore())
    return run();
  const batch: Batch = { busy: false, closed: false, processedBytes: 0 };
  try {
    return await current.run(batch, run);
  } finally {
    batch.closed = true;
    retire(batch);
    await waitForRetirement(batch);
  }
}

function spawn(batch: Batch) {
  const worker = new Worker(__filename, {
    workerData: { kind: "pattern-mask-batch" },
    // Raster scans allocate many short-lived JS descriptors. A small nursery
    // prevents them accumulating across pages, without capping the old heap
    // or the native buffers for a large page.
    resourceLimits: { maxYoungGenerationSizeMb: 4 },
  });
  const invalidate = () => {
    if (batch.worker === worker) batch.worker = undefined;
  };
  worker.on("error", invalidate).on("exit", invalidate);
  return worker;
}

async function inBatch(batch: Batch, task: Task, signal?: AbortSignal) {
  clearTimeout(batch.idle);
  batch.busy = true;
  try {
    if (batch.stopping) await waitForRetirement(batch);
    signal?.throwIfAborted();
    if (batch.closed) throw new Error("원문 제거 작업이 끝났습니다.");
    const worker = (batch.worker ??= spawn(batch));
    const transfer = transferInputs(task.options);
    const bytes = transfer.reduce((total, view) => total + view.byteLength, 0);
    // A long strip can exhaust scratch space much sooner than a chapter of
    // small pages. Bound continuous use by input volume and at most 48 pages.
    batch.processedBytes += Math.max(
      16 * 1024 * 1024,
      bytes,
      task.options.width * task.options.height * 4,
    );
    const result = await receive(worker, signal, {
      input: task.options,
      transfer,
    });
    if (batch.processedBytes >= 768 * 1024 * 1024) {
      retire(batch);
      await waitForRetirement(batch);
    } else {
      batch.idle = setTimeout(() => retire(batch), 1_000);
      batch.idle.unref();
    }
    return result;
  } catch (error) {
    retire(batch);
    await waitForRetirement(batch);
    throw error;
  } finally {
    batch.busy = false;
  }
}
/** The detector and final compositor share exactly the same mask builder.
 * Keep its long synchronous raster scans off the Electron window thread. */
export async function preparePatternPageMask(
  options: Options,
): Promise<PatternMaskContext> {
  const { signal, ...input } = options;
  signal?.throwIfAborted();
  if (
    process.type !== "browser" ||
    !isMainThread ||
    !options.conditionOnTypography ||
    options.width * options.height < 500_000
  )
    return buildPatternPageMask(options);
  const job: Task = {
    kind: "pattern-page-mask",
    options: { ...input, page: { ...input.page, dataUrl: "" } },
  };
  const batch = current.getStore();
  if (batch && !batch.busy) return inBatch(batch, job, signal);
  const transferList = transferInputs(job.options);
  const worker = new Worker(__filename, { workerData: job, transferList });
  try {
    return await receive(worker, signal);
  } catch (error) {
    if (signal?.aborted) await worker.terminate();
    throw error;
  }
}

function receive(
  worker: Worker,
  signal?: AbortSignal,
  job?: { input: Task["options"]; transfer: ArrayBuffer[] },
) {
  return new Promise<PatternMaskContext>((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const success = (result: PatternMaskContext) => {
      cleanup();
      resolve(result);
    };
    const failure = (error: Error) => {
      cleanup();
      reject(error);
    };
    const exit = (code: number) =>
      failure(
        new Error(
          "원문 제거 마스크 작업이 결과를 반환하기 전에 종료됐습니다 (" +
            code +
            ").",
        ),
      );
    function cleanup() {
      signal?.removeEventListener("abort", abort);
      worker.off("message", success);
      worker.off("exit", exit);
      worker.off("error", failure);
    }
    worker.once("message", success).once("exit", exit).once("error", failure);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (job) worker.postMessage(job.input, job.transfer);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
