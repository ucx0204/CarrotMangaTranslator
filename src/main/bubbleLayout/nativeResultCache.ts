import { freemem } from "node:os";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { serialize, deserialize } from "node:v8";
import { createLayoutCacheCodec } from "./layoutCacheCodec";
import type { LayoutAssetProgress } from "./assets";
import type {
  LayoutDetectionPass,
  WorkflowLayoutDetections,
} from "./workflowLayoutDetections";
import type {
  ComicPageDetectionResult,
  NativeLayoutRequest,
} from "./contracts";

const { pack, unpack } = createLayoutCacheCodec();
type Infer = (
  input: NativeLayoutRequest,
  signal?: AbortSignal,
  onAssetProgress?: LayoutAssetProgress,
) => Promise<ComicPageDetectionResult>;

function createResultStore(byteLimit: number) {
  const cache = new Map<
    string,
    { data: Buffer; owners: Set<WorkflowLayoutDetections> }
  >();
  let bytes = 0;
  function remember(
    key: string,
    data: Buffer,
    capture?: WorkflowLayoutDetections,
  ) {
    // Concurrent jobs may have completed the same request independently.
    const existing = cache.get(key);
    if (existing) {
      capture?.watch(key, existing.owners);
      return;
    }
    if (data.length > byteLimit) return capture?.spill(key, data);
    const writes: Promise<void>[] = [];
    while (cache.size >= 96 || bytes + data.length > byteLimit) {
      const oldest = cache.entries().next();
      if (oldest.done) break;
      const [id, entry] = oldest.value;
      bytes -= entry.data.length;
      cache.delete(id);
      for (const owner of entry.owners) {
        const pending = owner.spill(id, entry.data);
        if (pending) writes.push(pending);
      }
    }
    const owners = new Set<WorkflowLayoutDetections>();
    capture?.watch(key, owners);
    cache.set(key, { data, owners });
    bytes += data.length;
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
      ? await pass.consume.take(hitKey, resident?.data)
      : resident?.data;
    signal?.throwIfAborted();
    if (hit) {
      const raw = await unpack(hit, signal);
      signal?.throwIfAborted();
      return deserialize(raw) as ComicPageDetectionResult;
    }
  }

  async function store(
    key: string,
    hitKey: string,
    result: ComicPageDetectionResult,
    pass?: LayoutDetectionPass,
    signal?: AbortSignal,
  ) {
    const data = await pack(serialize(result), signal);
    signal?.throwIfAborted();
    await remember(hitKey, data, pass?.capture);
    // A CPU fallback can serve CPU-only callers. A GPU request must match its own adapter.
    if (result.executionProvider === "cpu" && hitKey !== key)
      await remember(key, data);
    signal?.throwIfAborted();
  }

  return { lookup, store };
}

/** Detection, OCR and erasure can request the same decoded pixels in separate
 * jobs. Keep only bounded CPU bytes, independent of the inference session. */
export function cacheNativeLayoutResults(
  infer: Infer,
  byteLimit = Math.min(384 * 1024 * 1024, Math.floor(freemem() / 20)),
) {
  const { lookup, store } = createResultStore(byteLimit);
  return async (
    input: NativeLayoutRequest,
    signal?: AbortSignal,
    onAssetProgress?: LayoutAssetProgress,
    pass?: LayoutDetectionPass,
  ) => {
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
    if (cacheable(result, byteLimit))
      await store(key, hitKey, result, pass, signal);
    return result;
  };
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
