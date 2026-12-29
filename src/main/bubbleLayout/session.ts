import {
  assertModelCleanupComplete,
  releaseModelResource,
  ModelCleanupError,
} from "../runtimeSupport/modelCleanupBarrier";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import type * as Ort from "onnxruntime-node";
import { InferenceUtilityProcess } from "../runtimeSupport/inferenceUtilityProcess";
import type {
  NativeLayoutRequest,
  ComicPageDetectionResult,
  KoharuExecutionProvider,
} from "./contracts";
import { disposeCudaLayout } from "./cudaDetector";
import { detachLayoutSessionBorrowers } from "./layoutSessionOwner";
import { disposeKoharuWasmInferenceWorker } from "./wasmWorkerClient";
import type { DirectMlDeviceRequest } from "../runtimeSupport/directMlAdapterPolicy";
import { queryWindowsDirectMlAdapter } from "../runtimeSupport/windowsDirectMlAdapter";
import { getLogPath, logInfo, logWarn } from "../logger";

export const nativeLayoutProcess = new InferenceUtilityProcess<
  NativeLayoutRequest,
  ComicPageDetectionResult
>(join(__dirname, "nativeLayoutWorker.js"), "KoharuLayout", () => getLogPath());

export type KoharuLayoutSessionHandle = {
  session: Ort.InferenceSession;
  provider: KoharuExecutionProvider;
};

const sessionCache = new Map<string, Promise<Ort.InferenceSession>>();
const unavailableProviderKeys = new Set<string>();
const sessionRunTails = new WeakMap<Ort.InferenceSession, Promise<void>>();
const sessionProviderKeys = new WeakMap<
  Ort.InferenceSession,
  { provider: KoharuExecutionProvider; cacheKey: string }
>();
const failedSessions = new WeakMap<Ort.InferenceSession, unknown>();
const sessionReleases = new WeakMap<Ort.InferenceSession, Promise<void>>();
let sessionDisposalBarrier: Promise<void> | null = null;

export async function getKoharuLayoutSession(options: {
  modelPath: string;
  signal?: AbortSignal;
  providerPreference?: readonly KoharuExecutionProvider[];
  directMl?: DirectMlDeviceRequest;
}): Promise<KoharuLayoutSessionHandle> {
  throwIfAborted(options.signal);
  const disposalBarrier = sessionDisposalBarrier;
  if (disposalBarrier) {
    await disposalBarrier;
    throwIfAborted(options.signal);
  }
  assertModelCleanupComplete();
  const modelPath = resolve(options.modelPath);
  const providers =
    options.providerPreference ?? defaultKoharuProviders(options.directMl);
  const errors: unknown[] = [];
  for (const provider of providers) {
    const directMl = options.directMl ?? {};
    const cacheKey = JSON.stringify([
      modelPath,
      provider,
      ...(provider === "dml"
        ? [
            directMl.graphicsGpuPreference ?? "auto",
            directMl.computeGpuBackend,
            directMl.computeGpuIndex,
          ]
        : []),
    ]);
    if (unavailableProviderKeys.has(cacheKey)) continue;
    try {
      const session = await getOrCreateSession(
        modelPath,
        provider,
        cacheKey,
        directMl,
      );
      throwIfAborted(options.signal);
      sessionProviderKeys.set(session, { provider, cacheKey });
      return { session, provider };
    } catch (error) {
      if (isAbortError(error)) throw error;
      throwIfAborted(options.signal);
      unavailableProviderKeys.add(cacheKey);
      errors.push(error);
      logWarn("KoharuLayout execution provider unavailable", {
        provider,
        directMl,
        error,
      });
    }
  }
  throw new AggregateError(
    errors,
    "KoharuLayout ONNX 세션을 DML 또는 CPU로 만들 수 없습니다.",
  );
}

/**
 * Releases every cached KoharuLayout session after its current run finishes.
 * A new caller waits for this disposal boundary instead of racing a released
 * DirectML session.
 */
export async function disposeCachedKoharuLayoutSessions(): Promise<boolean> {
  detachLayoutSessionBorrowers();
  const settled = await Promise.allSettled([
    disposeCachedNativeKoharuLayoutSessions(),
    nativeLayoutProcess.dispose(),
    disposeCudaLayout(),
    disposeKoharuWasmInferenceWorker(),
  ]);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length)
    throw new AggregateError(errors, "KoharuLayout cleanup did not complete.");
  return settled.some(
    (result) => result.status === "fulfilled" && result.value,
  );
}

async function disposeCachedNativeKoharuLayoutSessions(): Promise<boolean> {
  if (sessionDisposalBarrier) {
    await sessionDisposalBarrier;
  }
  if (sessionCache.size === 0) {
    unavailableProviderKeys.clear();
    return false;
  }

  let finishDisposal!: () => void;
  const barrier = new Promise<void>((resolveBarrier) => {
    finishDisposal = resolveBarrier;
  });
  sessionDisposalBarrier = barrier;
  const pendingSessions = [...sessionCache.values()];
  try {
    const settledSessions = await Promise.allSettled(pendingSessions);
    const sessions = settledSessions.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const releaseResults = await Promise.allSettled(
      sessions.map(releaseKoharuLayoutSession),
    );
    const releaseErrors = releaseResults.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (releaseErrors.length > 0) {
      throw new AggregateError(
        releaseErrors,
        "KoharuLayout ONNX 세션을 해제하지 못했습니다.",
      );
    }
    sessionCache.clear();
    return sessions.length > 0;
  } finally {
    unavailableProviderKeys.clear();
    if (sessionDisposalBarrier === barrier) {
      sessionDisposalBarrier = null;
    }
    finishDisposal();
  }
}

async function releaseKoharuLayoutSession(
  session: Ort.InferenceSession,
): Promise<void> {
  await waitForPreviousSessionRun(
    sessionRunTails.get(session) ?? Promise.resolve(),
  );
  sessionRunTails.delete(session);
  await releaseNativeSessionOnce(session);
}

function defaultKoharuProviders(
  device?: DirectMlDeviceRequest,
): readonly KoharuExecutionProvider[] {
  return process.platform === "win32" && device?.computeGpuBackend !== "cpu"
    ? ["dml", "cpu"]
    : ["cpu"];
}

export function resolveKoharuCpuThreadCount(): number {
  return Math.max(1, Math.min(8, availableParallelism()));
}

/**
 * DirectML forbids concurrent Run calls on one session. Use the same lease for
 * CPU sessions so provider fallback cannot change job ordering.
 */
export async function withKoharuSessionLease<T>(
  session: Ort.InferenceSession,
  signal: AbortSignal | undefined,
  task: () => Promise<T>,
): Promise<T> {
  const previous = sessionRunTails.get(session) ?? Promise.resolve();
  let releaseLease: () => void = () => undefined;
  const lease = new Promise<void>((resolveLease) => {
    releaseLease = resolveLease;
  });
  const settledPrevious = waitForPreviousSessionRun(previous);
  const tail = settledPrevious.then(() => lease);
  sessionRunTails.set(session, tail);
  try {
    await settledPrevious;
    throwIfAborted(signal);
    if (failedSessions.has(session)) throw failedSessions.get(session);
    try {
      return await task();
    } catch (error) {
      throwIfAborted(signal);
      await retireFailedDirectMlSession(session, error);
      throw error;
    }
  } finally {
    releaseLease();
    if (sessionRunTails.get(session) === tail) {
      sessionRunTails.delete(session);
    }
  }
}

async function retireFailedDirectMlSession(
  session: Ort.InferenceSession,
  error: unknown,
): Promise<void> {
  const identity = sessionProviderKeys.get(session);
  if (identity?.provider !== "dml" || !isKoharuProviderFailure(error)) return;
  failedSessions.set(session, error);
  unavailableProviderKeys.add(identity.cacheKey);
  logWarn(
    error instanceof StaleDirectMlReadbackError
      ? "Text Detector DirectML repeated a previous result. Retrying the same model on CPU."
      : "Text Detector DirectML device lost; retrying the same model on CPU",
    {
      error,
    },
  );
  // This runs inside the lease. Queued callers see the failure before Run,
  // and job cleanup shares the same release instead of releasing twice.
  try {
    await releaseNativeSessionOnce(session);
  } catch (releaseError) {
    const failure = new AggregateError(
      [error, releaseError],
      "Text Detector GPU failed and its session could not be released.",
      { cause: releaseError },
    );
    failedSessions.set(session, failure);
    throw failure;
  }
}

function releaseNativeSessionOnce(
  session: Ort.InferenceSession,
): Promise<void> {
  let pending = sessionReleases.get(session);
  if (!pending) {
    pending = releaseModelResource(session, () => session.release()).catch(
      (error: unknown) => {
        // Native release may be non-repeatable. Preserve its failed receipt;
        // a failed acknowledgement never permits another provider to start.
        throw error instanceof ModelCleanupError ? error.cause : error;
      },
    );
    sessionReleases.set(session, pending);
  }
  return pending;
}

export class StaleDirectMlReadbackError extends Error {
  constructor() {
    super("DirectML returned identical detector outputs for different inputs.");
    this.name = "StaleDirectMlReadbackError";
  }
}

export function isKoharuProviderFailure(error: unknown): boolean {
  return (
    error instanceof StaleDirectMlReadbackError ||
    isKoharuDeviceLostError(error)
  );
}

export function isKoharuDeviceLostError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name !== "AbortError" &&
    !(error instanceof AggregateError) &&
    /\b(?:0x)?887a00(?:05|06|07|20)\b|\bDXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)\b|\bDirectML execution failed because of a device-lost\b/iu.test(
      error.message,
    )
  );
}

async function waitForPreviousSessionRun(previous: Promise<void>) {
  try {
    await previous;
  } catch (_error) {
    // error-policy-allow: the prior caller owns its task failure; the shared
    // session queue only waits for that task to release its lease.
  }
}

function getOrCreateSession(
  modelPath: string,
  provider: KoharuExecutionProvider,
  cacheKey: string,
  directMl: DirectMlDeviceRequest,
): Promise<Ort.InferenceSession> {
  let pending = sessionCache.get(cacheKey);
  if (!pending) {
    pending = createCachedSession(modelPath, provider, cacheKey, directMl);
    sessionCache.set(cacheKey, pending);
  }
  return pending;
}

function createCachedSession(
  modelPath: string,
  provider: KoharuExecutionProvider,
  cacheKey: string,
  directMl: DirectMlDeviceRequest,
): Promise<Ort.InferenceSession> {
  const pending = createNativeSession(modelPath, provider, directMl).catch(
    (error: unknown) => {
      if (sessionCache.get(cacheKey) === pending) {
        sessionCache.delete(cacheKey);
      }
      throw error;
    },
  );
  return pending;
}

async function createNativeSession(
  modelPath: string,
  provider: KoharuExecutionProvider,
  directMl: DirectMlDeviceRequest,
): Promise<Ort.InferenceSession> {
  const adapter =
    provider === "dml" ? await queryWindowsDirectMlAdapter(directMl) : null;
  const { onnxRuntimeNode: ort } =
    await import("../runtimeSupport/nativeOnnxRuntime.js");
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: [
      adapter ? { name: "dml", deviceId: adapter.deviceId } : "cpu",
    ],
    executionMode: "sequential",
    graphOptimizationLevel: "all",
    // Large fused DML partitions in the 1920px graph can hang the device.
    ...(adapter && { extra: { ep: { dml: { disable_graph_fusion: "1" } } } }),
    intraOpNumThreads: provider === "cpu" ? resolveKoharuCpuThreadCount() : 1,
    interOpNumThreads: 1,
    enableMemPattern: provider === "cpu",
  });
  assertSessionContract(session);
  logInfo("KoharuLayout execution provider ready", {
    provider,
    adapter,
    requested: directMl,
  });
  return session;
}

function assertSessionContract(session: Ort.InferenceSession): void {
  assertNames(session.inputNames, ["input"], "입력");
  assertNames(session.outputNames, ["dets", "labels", "masks"], "출력");
}

function assertNames(
  actual: readonly string[],
  required: readonly string[],
  label: string,
): void {
  const missing = required.filter((name) => !actual.includes(name));
  if (missing.length > 0) {
    throw new Error(
      `KoharuLayout ONNX ${label} 이름이 올바르지 않습니다: ${missing.join(", ")}`,
    );
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
