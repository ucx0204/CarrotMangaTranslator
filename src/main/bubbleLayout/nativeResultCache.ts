import { freemem } from "node:os";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { packLayoutResult, unpackLayoutResult } from "./layoutResultCodec";
import type { LayoutAssetProgress } from "./assets";
import type {
  LayoutDetectionPass,
  WorkflowLayoutDetections,
} from "./workflowLayoutDetections";
import type {
  ComicPageDetectionResult,
  NativeLayoutRequest,
} from "./contracts";

export type NativeLayoutInference = (
  input: NativeLayoutRequest,
  signal?: AbortSignal,
  onAssetProgress?: LayoutAssetProgress,
  pass?: LayoutDetectionPass,
) => Promise<ComicPageDetectionResult>;

// Auto selection and explicit CPU access can address the exact same result.
// Keep observers and LRU order per key, but charge each Buffer only once.
type ResidentResult = { data: Buffer; keys: number };

function createResultStore(byteLimit: number) {
  const cache = new Map<
    string,
    { packed: ResidentResult; owners: Set<WorkflowLayoutDetections> }
  >();
  let bytes = 0;
  function remove(key: string, packed: ResidentResult) {
    cache.delete(key);
    if (--packed.keys === 0) bytes -= packed.data.length;
  }
  function dropUnowned() {
    for (const [key, entry] of cache) {
      if (entry.owners.size) continue;
      remove(key, entry.packed);
    }
  }
  function discardInvalid(key: string, data: Buffer) {
    // A concurrent job could have replaced this entry during decompression.
    const current = cache.get(key);
    if (current?.packed.data === data) remove(key, current.packed);
  }
  function exceedsBudget(packed: ResidentResult) {
    const extra = packed.keys === 0 ? packed.data.length : 0;
    return cache.size >= 96 || bytes + extra > byteLimit;
  }
  function remember(
    key: string,
    packed: ResidentResult,
    capture?: WorkflowLayoutDetections,
  ) {
    // Concurrent jobs may have completed the same request independently.
    const existing = cache.get(key);
    if (existing) {
      capture?.watch(key, existing.owners);
      return;
    }
    const { data } = packed;
    if (data.length > byteLimit) return capture?.spill(key, data);
    const writes: Promise<void>[] = [];
    while (exceedsBudget(packed)) {
      const oldest = cache.entries().next();
      if (oldest.done) break;
      const [id, entry] = oldest.value;
      remove(id, entry.packed);
      for (const owner of entry.owners) {
        const pending = owner.spill(id, entry.packed.data);
        if (pending) writes.push(pending);
      }
    }
    const owners = new Set<WorkflowLayoutDetections>();
    capture?.watch(key, owners);
    cache.set(key, { packed, owners });
    if (packed.keys === 0) bytes += data.length;
    packed.keys++;
    if (writes.length) return Promise.all(writes);
  }
  async function lookup(
    hitKey: string,
    pass?: LayoutDetectionPass,
    signal?: AbortSignal,
  ) {
    const resident = cache.get(hitKey);
    if (resident) {
      cache.delete(hitKey);
      cache.set(hitKey, resident);
      pass?.capture?.watch(hitKey, resident.owners);
    }
    const hit = pass?.consume
      ? await pass.consume.take(hitKey, resident?.packed.data)
      : resident?.packed.data;
    signal?.throwIfAborted();
    if (hit) {
      const result = await unpackLayoutResult(hit, signal);
      signal?.throwIfAborted();
      if (!result) discardInvalid(hitKey, hit);
      return result;
    }
  }

  return { lookup, remember, dropUnowned };
}

/** Detection, OCR and erasure can request the same decoded pixels in separate
 * jobs. Keep only bounded CPU bytes, independent of the inference session. */
export function cacheNativeLayoutResults(
  infer: NativeLayoutInference,
  byteLimit = Math.min(384 * 1024 * 1024, Math.floor(freemem() / 20)),
) {
  const { lookup, remember, dropUnowned } = createResultStore(byteLimit);
  let generation = 0;
  function releaseIdle() {
    // Late inference or compression must not refill a closed editor's cache.
    generation++;
    dropUnowned();
  }
  async function store(
    started: number,
    key: string,
    hitKey: string,
    result: ComicPageDetectionResult,
    pass?: LayoutDetectionPass,
    signal?: AbortSignal,
  ) {
    const data = await packLayoutResult(result, signal);
    signal?.throwIfAborted();
    if (started !== generation) return;
    const packed = { data, keys: 0 };
    await remember(hitKey, packed, pass?.capture);
    // A CPU fallback can serve CPU-only callers. A GPU request must match its own adapter.
    if (
      started === generation &&
      result.executionProvider === "cpu" &&
      hitKey !== key
    )
      await remember(key, packed);
    signal?.throwIfAborted();
  }

  const run: NativeLayoutInference = async (
    input,
    signal,
    onAssetProgress,
    pass,
  ) => {
    const started = generation;
    signal?.throwIfAborted();
    if (!supportsCachedProvider(input.providerPreference))
      return infer(input, signal, onAssetProgress);
    const key = await inputFingerprint(input);
    signal?.throwIfAborted();
    const hitKey = requestedProviderKey(key, input);
    const cached = await lookup(hitKey, pass, signal);
    if (cached) return cached;
    const result = await infer(input, signal, onAssetProgress);
    signal?.throwIfAborted();
    if (started === generation && cacheable(result, byteLimit))
      await store(started, key, hitKey, result, pass, signal);
    return result;
  };
  return Object.assign(run, { releaseIdle });
}

function supportsCachedProvider(
  providers: NativeLayoutRequest["providerPreference"],
) {
  return !providers || (providers.length === 1 && providers[0] === "cpu");
}

function cacheable(result: ComicPageDetectionResult, byteLimit: number) {
  const size = result.detections.reduce(
    (n, d) => n + (d.mask?.logits.byteLength ?? 0),
    0,
  );
  return (
    (result.executionProvider === "cpu" ||
      result.executionProvider === "cuda" ||
      result.executionProvider === "dml") &&
    size <= byteLimit
  );
}

function requestedProviderKey(key: string, input: NativeLayoutRequest) {
  if (
    input.providerPreference?.[0] === "cpu" ||
    input.directMl?.computeGpuBackend === "cpu"
  )
    return key;
  return key + JSON.stringify(input.directMl ?? {});
}

export async function inputFingerprint(input: NativeLayoutRequest) {
  const path = resolve(input.modelPath);
  const info = await stat(path, { bigint: true });
  return JSON.stringify([
    path,
    String(info.ino),
    String(info.size),
    String(info.ctimeNs),
    String(info.mtimeNs),
    input.width,
    input.height,
    createHash("sha256").update(input.bitmap).digest("hex"),
  ]);
}
