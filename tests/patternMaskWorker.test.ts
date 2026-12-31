import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { afterEach, assert, expect, it, vi } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/geometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";

const originalType = Object.getOwnPropertyDescriptor(process, "type");
afterEach(() => {
  vi.useRealTimers();
  if (originalType) Object.defineProperty(process, "type", originalType);
  else Reflect.deleteProperty(process, "type");
  vi.doUnmock("node:worker_threads");
  vi.resetModules();
});

function batchRequest() {
  const small = input();
  const detection = makeFilledDetection("text", 0, [12, 15, 27, 36]);
  const logits = new Float32Array(8192).fill(-8).subarray(20, 84);
  const data = new Uint8Array(300).fill(1).subarray(20, 84);
  detection.mask = { width: 8, height: 8, logits };
  return {
    ...small,
    width: 800,
    height: 800,
    page: { ...small.page, width: 800, height: 800, dataUrl: "large preview" },
    typographySegmentation: {
      imageWidth: 800,
      imageHeight: 800,
      detections: [detection],
    },
    sourceEraseConstraintsByBlock: {
      a: { bounds: { x: 10, y: 10, w: 8, h: 8 }, data },
    },
  };
}

async function setupBatch() {
  Object.defineProperty(process, "type", {
    value: "browser",
    configurable: true,
  });
  const workers: MaskWorker[] = [];
  const result = buildPatternPageMask(input());
  class MaskWorker extends EventEmitter {
    fail = false;
    requests: Array<
      ReturnType<typeof batchRequest> & { sourceEvidenceBitmap?: Uint8Array }
    > = [];
    constructor() {
      super();
      workers.push(this);
    }
    postMessage(
      options: ReturnType<typeof batchRequest>,
      transfer: ArrayBuffer[],
    ) {
      if (this.fail) throw Error("dispatch failed");
      this.requests.push(structuredClone(options, { transfer }));
      queueMicrotask(() => this.emit("message", result));
    }
    terminate = vi.fn(async () => 0);
  }
  vi.doMock("node:worker_threads", () => ({
    isMainThread: true,
    workerData: null,
    parentPort: null,
    Worker: MaskWorker,
  }));
  const api = await import("../src/main/inpainting/patternMaskWorker");
  return { workers, result, ...api };
}

it("retires raster scratch space on long continuous chapters even without an idle interval", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  const original = batchRequest();
  await group(async () => {
    for (let i = 0; i < 49; i++) await run(original);
    expect(workers.map((w) => w.requests.length)).toEqual([48, 1]);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].terminate).not.toHaveBeenCalled();
  });
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});

it("retires sooner on large strips than on small pages", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: batch,
  } = await setupBatch();
  const page = { ...batchRequest(), width: 2048, height: 16384 };
  await batch(async () => {
    for (let i = 0; i < 7; i++) await run(page);
    expect(workers.map((w) => w.requests.length)).toEqual([6, 1]);
  });
});

it("reuses only the current batch's worker and sends compact independent mask views", async () => {
  const {
    workers,
    result,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  const original = batchRequest();
  await group(async () => {
    expect(await run(original)).toBe(result);
    await group(() => run(original));
    expect(workers).toHaveLength(1);
    expect(workers[0].terminate).not.toHaveBeenCalled();
    expect(workers[0].requests).toHaveLength(2);
  });
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  const request = workers[0].requests[0];
  expect(request.page.dataUrl).toBe("");
  expect(request.bitmap.buffer.byteLength).toBe(original.bitmap.byteLength);
  expect(request.bitmap.buffer).not.toBe(original.bitmap.buffer);
  expect(original.bitmap.byteLength).toBe(16384);
  expect(
    request.typographySegmentation.detections[0].mask?.logits.buffer.byteLength,
  ).toBe(256);
  expect(request.sourceEraseConstraintsByBlock.a.data.buffer.byteLength).toBe(
    64,
  );
  expect(original.sourceEraseConstraintsByBlock.a.data.byteLength).toBe(64);
  expect(
    original.typographySegmentation.detections[0].mask?.logits.buffer
      .byteLength,
  ).toBe(32768);
  await group(() => run(original));
  expect(workers).toHaveLength(2);
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});

it("transfers distinct evidence without losing aliasing when the page itself is evidence", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: batch,
  } = await setupBatch();
  const original = batchRequest();
  const separate = Buffer.from(original.bitmap);
  separate[0] ^= 0xff;
  await batch(async () => {
    await run({ ...original, sourceEvidenceBitmap: original.bitmap });
    await run({ ...original, sourceEvidenceBitmap: separate });
  });
  const [shared, copied] = workers[0].requests;
  expect(shared.sourceEvidenceBitmap).toBe(shared.bitmap);
  expect(copied.sourceEvidenceBitmap).not.toBe(copied.bitmap);
  expect(copied.sourceEvidenceBitmap?.[0]).toBe(separate[0]);
  expect(copied.bitmap[0]).toBe(original.bitmap[0]);
  expect(separate.length).toBeGreaterThan(0);
});

it("leaves full detector planes with the caller for a second pass, even on pages without segmentation", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  const request = batchRequest();
  const [detection] = request.typographySegmentation.detections;
  const logits = new Float32Array(64).fill(3);
  const data = new Uint8Array(64).fill(1);
  detection.mask = { width: 8, height: 8, logits };
  request.typographySegmentation.detections.push({
    ...detection,
    mask: undefined,
  });
  request.sourceEraseConstraintsByBlock.a.data = data;
  await group(async () => {
    await run(request);
    await run({
      ...request,
      typographySegmentation: undefined,
      sourceEraseConstraintsByBlock: undefined,
    });
    await run(request);
  });
  expect(workers).toHaveLength(1);
  const [first, empty, last] = workers[0].requests;
  expect(empty.typographySegmentation).toBeUndefined();
  expect(empty.sourceEraseConstraintsByBlock).toBeUndefined();
  expect(first).toEqual(last);
  expect(first.typographySegmentation.detections[0].mask?.logits).not.toBe(
    logits,
  );
  expect(last.sourceEraseConstraintsByBlock.a.data).not.toBe(data);
  expect(logits[0]).toBe(3);
  expect(data[0]).toBe(1);
});

it("refuses a late request captured from a completed batch and ignores a stale worker's exit", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  const request = batchRequest();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const late = await group(async () => {
    await run(request);
    await vi.advanceTimersByTimeAsync(1001);
    await run(request);
    workers[0].emit("exit", 0);
    await run(request);
    return AsyncLocalStorage.bind(() => run(request));
  });
  await expect(late()).rejects.toThrow("원문 제거 작업이 끝났습니다.");
  expect(workers.map((w) => w.requests.length)).toEqual([1, 2]);
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});

it("propagates an idle shutdown failure before closing the batch and isolates the next batch", async () => {
  const {
    workers,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  const request = batchRequest();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const failed = new Error("worker failed to stop");
  await expect(
    group(async () => {
      await run(request);
      workers[0].terminate.mockRejectedValueOnce(failed);
      await vi.advanceTimersByTimeAsync(1001);
    }),
  ).rejects.toBe(failed);
  await group(() => run(request));
  expect(workers).toHaveLength(2);
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});

it("drops an aborted, failed, crashed or idle batch worker before accepting another page", async () => {
  const {
    workers,
    result,
    preparePatternPageMask: run,
    withPatternMaskBatch: group,
  } = await setupBatch();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await group(async () => {
    const original = batchRequest();
    const abort = new AbortController();
    const pending = run({ ...original, signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(await run(original)).toBe(result);
    workers[1].fail = true;
    await expect(run(original)).rejects.toThrow("dispatch failed");
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(await run(original)).toBe(result);
    workers[2].emit("exit", 1);
    expect(await run(original)).toBe(result);
    await vi.advanceTimersByTimeAsync(1500);
    expect(workers[3].terminate).toHaveBeenCalledOnce();
    expect(await run(original)).toBe(result);
  });
  expect(workers[4].terminate).toHaveBeenCalledOnce();
});

it("detaches private worker inputs after transferring the result without touching the source", async () => {
  const port = new EventEmitter();
  const send = vi.fn((ctx: unknown, transfer: ArrayBuffer[]) =>
    structuredClone(ctx, { transfer }),
  );
  vi.doMock("node:worker_threads", () => ({
    isMainThread: false,
    workerData: { kind: "pattern-mask-batch" },
    parentPort: Object.assign(port, { postMessage: send }),
    Worker: class {},
  }));
  const { typographySegmentation, sourceEraseConstraintsByBlock } =
    batchRequest();
  const opts = {
    ...input(),
    sourceEraseConstraintsByBlock,
    typographySegmentation: {
      ...typographySegmentation,
      imageWidth: 64,
      imageHeight: 64,
    },
  };
  const job = structuredClone(opts);
  await import("../src/main/inpainting/patternMaskWorker");
  port.emit("message", job);
  expect(send.mock.results[0].value).toEqual(buildPatternPageMask(opts));
  expect(opts.bitmap.byteLength).toBe(16384);
  expect(sourceEraseConstraintsByBlock.a.data.byteLength).toBe(64);
  expect(typographySegmentation.detections[0].mask?.logits.byteLength).toBe(
    256,
  );
  if ("transfer" in job.bitmap.buffer) {
    expect(job.bitmap.byteLength).toBe(0);
    expect(job.sourceEraseConstraintsByBlock.a.data.byteLength).toBe(0);
    expect(
      job.typographySegmentation.detections[0].mask?.logits.byteLength,
    ).toBe(0);
  }
  // The next page can be empty. Never reuse a previous page's detector
  // views or suppress its successor after releasing detached buffers.
  const plain = input();
  port.emit("message", structuredClone(plain));
  expect(send.mock.results[1].value).toEqual(buildPatternPageMask(plain));
});
function input() {
  const page = makePage();
  return {
    page,
    bitmap: Buffer.alloc(64 * 64 * 4, 255),
    width: 64,
    height: 64,
    conditionOnTypography: true,
    mode: "flux-region" as const,
  };
}
it("transfers the normal page mask and shared bindings from the worker exactly once", async () => {
  const opts = input(),
    native = buildPatternPageMask(opts);
  const send = vi.fn();
  vi.doMock("node:worker_threads", () => ({
    isMainThread: false,
    workerData: {
      kind: "pattern-page-mask",
      options: {
        ...opts,
        bitmap: Uint8Array.from(opts.bitmap),
        sourceEvidenceBitmap: opts.bitmap,
      },
    },
    parentPort: { postMessage: send },
    Worker: class {},
  }));
  const { preparePatternPageMask } =
    await import("../src/main/inpainting/patternMaskWorker");
  expect(send).toHaveBeenCalledOnce();
  const [ctx, buffers] = send.mock.calls[0];
  expect(ctx).toEqual(native);
  expect(buffers).toEqual([...new Set(buffers)]);
  expect(buffers).toContain(ctx.pageMask.buffer);
  expect(await preparePatternPageMask(opts)).toEqual(native);
});
it("transfers the colour planes and keeps shared validation masks bound to their paper", async () => {
  const width = 96,
    height = 96,
    page = { ...makePage(), width, height };
  const [block] = page.blocks;
  block.bbox = pixelsToBbox({ x: 36, y: 13, w: 15, h: 54 }, width, height);
  block.textRole = "ordinary";
  const bitmap = Buffer.alloc(4 * width * height, 255);
  for (let i = 0; i < width * height; i++) bitmap.fill(246, i * 4, i * 4 + 3);
  for (const top of [16, 30, 45, 58])
    for (let y = top; y < top + 7; y++)
      for (let x = 39; x < 44; x++)
        bitmap.set([62, 60, 240, 255], 4 * (y * width + x));
  const options = {
    ...input(),
    page,
    width,
    height,
    bitmap,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
  };
  const expected = buildPatternPageMask(options);
  const send = vi.fn();
  vi.doMock("node:worker_threads", () => ({
    isMainThread: false,
    workerData: { kind: "pattern-page-mask", options },
    parentPort: { postMessage: send },
    Worker: class {},
  }));
  await import("../src/main/inpainting/patternMaskWorker");
  const [ctx, buffers] = send.mock.calls[0];
  expect(ctx.measuredPaper).toHaveLength(1);
  expect(ctx.supplementalPaper).toHaveLength(1);
  for (const patch of [ctx.measuredPaper[0].patch, ctx.supplementalPaper[0]]) {
    expect(buffers).toContain(patch.data.buffer);
    expect(buffers).toContain(patch.pixels.buffer);
  }
  const transferred = structuredClone(ctx, { transfer: buffers });
  expect(transferred).toEqual(expected);
  expect(transferred.validationWindowMasks[0]).toBe(
    transferred.measuredPaper[0].patch,
  );
});
it("isolates a large Qwen raster scan and settles cancellation, exit, and errors", async () => {
  Object.defineProperty(process, "type", {
    value: "browser",
    configurable: true,
  });
  const workers: MockWorker[] = [];
  class MockWorker extends EventEmitter {
    constructor(
      _f: string,
      readonly options: { workerData: { options: ReturnType<typeof input> } },
    ) {
      super();
      workers.push(this);
    }
    terminate = vi.fn(async () => 1);
  }
  vi.doMock("node:worker_threads", () => ({
    isMainThread: true,
    workerData: null,
    parentPort: null,
    Worker: MockWorker,
  }));
  const { preparePatternPageMask } =
    await import("../src/main/inpainting/patternMaskWorker");
  const opts = input(),
    empty = buildPatternPageMask(opts);
  expect(await preparePatternPageMask(opts)).toEqual(empty);
  const large = {
    ...opts,
    width: 800,
    height: 800,
    page: { ...opts.page, width: 800, height: 800, dataUrl: "unused preview" },
  };
  const result = preparePatternPageMask(large);
  expect(workers[0].options.workerData.options.page.dataUrl).toBe("");
  workers[0].emit("message", empty);
  expect(await result).toEqual(empty);
  const stopped = new AbortController();
  const cancelled = preparePatternPageMask({
    ...large,
    signal: stopped.signal,
  });
  stopped.abort();
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  await expect(
    preparePatternPageMask({ ...large, signal: stopped.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const crashed = preparePatternPageMask(large);
  workers[2].emit("error", new Error("read failure"));
  await expect(crashed).rejects.toThrow("read failure");
  const exited = preparePatternPageMask(large);
  workers[3].emit("exit", 1);
  await expect(exited).rejects.toThrow("종료");
});

it("keeps every bilinear edge sample when transferring narrow detector rows", async () => {
  const {
    preparePatternPageMask: run,
    withPatternMaskBatch: batch,
    workers,
  } = await setupBatch();
  const { nativeKoharuTextInstance, hasNativeKoharuInk } =
    await import("../src/main/inpainting/koharuTypographyMask");
  const req = batchRequest(),
    ts = req.typographySegmentation;
  const input = ts.detections[0];
  const width = 121,
    height = 107;
  const logits = Float32Array.from(
    { length: width * height },
    (_, i) => (i % 17) - 8,
  );
  const list = (ts.detections = [
    [0, 0, 34.2, 1.25],
    [0.12, 156.2, 160.5, 234.99],
    [77.125, 792, 800, 800],
    [5, 0, 30, 800],
    [5, 65, 17, 74],
  ].map((box, i) => ({
    ...input,
    box: box as typeof input.box,
    mask: {
      width,
      height,
      logits,
      ...(i === 4
        ? { strip: { y: 32, first: 0, height: 702, rows: height } }
        : {}),
    },
  })));
  await batch(() => run(req));
  const copy = workers[0].requests[0].typographySegmentation.detections;
  for (const [i, d] of list.entries()) {
    const next = copy[i],
      m = next.mask;
    assert(m);
    expect(m.logits.buffer.byteLength).toBe(m.logits.byteLength);
    expect(m.logits.buffer).not.toBe(logits.buffer);
    if (i < 3) expect(m.logits.length).toBeLessThan(logits.length / 5);
    else expect(m).toEqual(d.mask);
    expect(nativeKoharuTextInstance(next, req)).toEqual(
      nativeKoharuTextInstance(d, req),
    );
    for (const iy of [Math.floor(d.box[1]) - 2, Math.ceil(d.box[3]) + 1]) {
      const clip = { x: 0, y: Math.max(0, Math.min(799, iy)), w: 800, h: 1 };
      expect(hasNativeKoharuInk(next, req, clip)).toEqual(
        hasNativeKoharuInk(d, req, clip),
      );
    }
  }
  expect(logits.length).toBe(width * height);
});
it("uses a returned page only once and keeps baseline bytes out of the result", async () => {
  const opts = input(),
    message = {
      ...opts,
      returnPage: true,
      bitmap: Uint8Array.from(opts.bitmap),
    };
  const send = vi.fn((data: unknown, transfer: ArrayBuffer[]) =>
    structuredClone(data, { transfer }),
  );
  vi.doMock("node:worker_threads", () => ({
    isMainThread: false,
    workerData: { kind: "pattern-page-mask", options: message },
    parentPort: { postMessage: send },
    Worker: class {},
  }));
  const { takePatternBitmap } =
    await import("../src/main/inpainting/patternMaskWorker");
  const result = send.mock.results[0].value;
  expect(message.bitmap.length).toBe(0);
  const page = result.editingCopy;
  const target = takePatternBitmap(result, opts.bitmap);
  expect(target.buffer).toBe(page.buffer);
  target[0] = 17;
  expect(opts.bitmap[0]).toBe(255);
  expect(result).toEqual(buildPatternPageMask(opts));
  expect(takePatternBitmap(result, opts.bitmap)[0]).toBe(255);
  result.editingCopy = page;
  expect(takePatternBitmap(result, opts.bitmap)[0]).toBe(255);
  result.editingCopy = opts.bitmap;
  expect(takePatternBitmap(result, opts.bitmap).buffer).not.toBe(
    opts.bitmap.buffer,
  );
});

it("transfers a detector tile without losing column offsets, float payloads or the source view", async () => {
  const {
    preparePatternPageMask: prepare,
    withPatternMaskBatch: batch,
    workers,
  } = await setupBatch();
  const windows = await import("../src/main/runtimeSupport/nativeWindows");
  const request = batchRequest();
  const detection = request.typographySegmentation.detections[0];
  const width = 160,
    height = 144;
  const logits = Float32Array.from(
    { length: width * height + 9 },
    (_, i) => i / 13,
  ).subarray(9);
  detection.mask = { logits, width, height };
  detection.box = [220, 100, 402, 653];
  const other = {
    ...detection,
    box: [220, 100, 220, 150] as typeof detection.box,
  };
  request.typographySegmentation.detections.push(other);
  const crop = vi
    .spyOn(windows, "tryWindowCrop")
    .mockImplementation((src, stride, r, dst, kind) => {
      expect(kind).toBe("bitmap");
      expect(src.byteOffset).toBe(logits.byteOffset);
      for (let row = 0; row < r.h; row++) {
        const start = 4 * ((r.y + row) * stride + r.x);
        dst.set(src.subarray(start, start + 4 * r.w), 4 * r.w * row);
      }
      return true;
    });
  try {
    await batch(async () => {
      await prepare(request);
      crop.mockReturnValue(false);
      await prepare(request);
    });
    const [narrow, whole] = workers[0].requests.map(
      (r) => r.typographySegmentation.detections,
    );
    const tile = narrow[0].mask;
    assert(tile?.strip?.columns);
    const { columns, first } = tile.strip;
    expect(columns.total).toBe(width);
    expect(columns.first).toBeGreaterThan(0);
    expect(tile.width).toBeLessThan(width);
    for (let row = 0; row < tile.height; row++) {
      const start = (first + row) * width + columns.first;
      expect(
        tile.logits.subarray(row * tile.width, (row + 1) * tile.width),
      ).toEqual(logits.subarray(start, start + tile.width));
    }
    expect(whole[0].mask?.width).toBe(width);
    expect(narrow[1].mask?.logits.length).toBe(width * height);
    expect(logits.buffer.byteLength).toBe(4 * (width * height + 9));
  } finally {
    crop.mockRestore();
  }
});
