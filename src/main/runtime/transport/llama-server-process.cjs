// @ts-check
/** @typedef {import("../runtime-jsdoc-types").DetailedError} DetailedError */
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions} RuntimeOptions */
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions & { label?: string | null; onProgress?: ((progress: Record<string, unknown>) => void) | null; port?: unknown; reuseServer?: boolean | null; serverPath?: string | null; serverLogPath?: string | null } & Record<string, any>} ServerRuntimeOptions */
/** @typedef {{ baseUrl: string; child: import("node:child_process").ChildProcess | null; startedByScript: boolean; effectiveFitTargetMb?: unknown; serverLogPath?: string | null }} StartedServer */
/** @typedef {{ child: import("node:child_process").ChildProcess; recent: { stdout: string; stderr: string }; outputTransport: ReturnType<typeof createServerOutputTransport>; onAbort: () => void }} RunningServer */
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { bundledServerCandidates } = require("../resolve-llama-runtime.cjs");
const { runtimeOverrideEnv } = require("../simple-page-child-env.cjs");
const { resolveWorkingDir } = require("../simple-page-cache-paths.cjs");
const {
  resolveConfiguredModelFile,
} = require("../simple-page-model-config.cjs");
const {
  defaultServerPath,
  resolvePreferredLlamaRuntime,
  resolveToolsDir,
} = require("../simple-page-runtime-paths.cjs");
const {
  createAbortError,
  terminateChildProcessTree,
} = require("../simple-page-shell-utils.cjs");
const {
  ensureDefaultLlamaRuntimeDownloaded,
  ensureHfModelAssetsDownloaded,
  inspectModelLaunch,
} = require("../simple-page-model-assets.cjs");
const { buildOptionSummary } = require("../simple-page-request-summary.cjs");
const {
  buildLaunchArgs,
  isServerRuntimeCompatibleWithModel,
} = require("../simple-page-launch-args.cjs");
const {
  createDetailedError,
  emitRuntimeProgress,
  truncateText,
} = require("../simple-page-runtime-common.cjs");
const { buildLlamaServerEnv } = require("../model/server-environment.cjs");
const {
  isLikelyMtpVramThrottle,
  measureNvidiaFreeVramMiB,
  resolveMtpStartupTimeoutMs,
} = require("../model/mtp-fit-calibration.cjs");
const {
  assertGemmaUnifiedMemoryPolicy,
} = require("../model/gemma-unified-memory.cjs");
const {
  isIncompleteManagedLlamaRuntime,
  verifyLlamaRuntimePreflight,
} = require("../model/server-preflight.cjs");
const { createServerLogTarget } = require("./llama-server-logging.cjs");
const { createServerOutputTransport } = require("./llama-server-output.cjs");
const {
  VRAM_THROTTLE_MESSAGE,
  calibrateMtpFitServer,
  withMtpFitCache,
} = require("./mtp-fit-calibration-flow.cjs");
const {
  isReachable,
  waitForReadyOrExit,
} = require("./llama-server-readiness.cjs");

/** @param {ServerRuntimeOptions} options @returns {Promise<StartedServer>} */
async function startServer(options) {
  const memoryPolicy = assertGemmaUnifiedMemoryPolicy(options);
  if (memoryPolicy.unsafeOverride) {
    emitRuntimeProgress(
      options,
      "booting",
      "Apple Silicon 메모리 위험 강제 실행",
      `${Math.round(Number(memoryPolicy.availableMemoryMb || 0) / 1024)}GB 기기에서 ${Math.round(memoryPolicy.requiredMemoryMb / 1024)}GB 권장 모델을 실행합니다.`,
      {
        progressMode: "log-only",
        installLogLine:
          "[macOS] 사용자가 통합 메모리 부족 위험을 확인해 강제 실행했습니다.",
      },
    );
  }
  const baseUrl = `http://127.0.0.1:${options.port}/v1`;
  if (await canReuseServer(baseUrl, options))
    return { baseUrl, child: null, startedByScript: false };
  const serverPath = await resolveServerPath(baseUrl, options);
  await ensureHfModelAssetsDownloaded(options, inspectModelLaunch(options));
  const memoryEstimate = await verifyLlamaRuntimePreflight(serverPath, options);
  emitServerStarting(options);
  const startOptions = { ...options, ...memoryEstimate };
  return withMtpFitCache(
    baseUrl,
    serverPath,
    startOptions,
    startCalibratedServer,
  );
}

/** @param {string} baseUrl @param {string} serverPath @param {ServerRuntimeOptions} options @returns {Promise<StartedServer>} */
async function startCalibratedServer(baseUrl, serverPath, options) {
  /** @type {ServerRuntimeOptions} */
  let launchOptions = { ...options, serverPath };
  let launchArgs = buildLaunchArgs(launchOptions);
  let running = spawnServer(serverPath, launchArgs, launchOptions);
  const awaitReady = () =>
    awaitServerReady(baseUrl, serverPath, launchArgs, launchOptions, running);
  try {
    await awaitReady();
    await calibrateMtpFitServer(baseUrl, launchOptions, undefined, {
      isMemoryEstimateMissing: () =>
        Number.isFinite(options.mtpFitMemoryGapMiB) &&
        running.outputTransport.mtpMemoryEstimateMissing,
      restart: async (fitTargetMb) => {
        options.abortSignal?.removeEventListener?.("abort", running.onAbort);
        await stopServer({
          baseUrl,
          child: running.child,
          startedByScript: true,
        });
        options.abortSignal?.throwIfAborted();
        launchOptions = { ...launchOptions, fitTargetMb };
        launchArgs = buildLaunchArgs(launchOptions);
        running = spawnServer(serverPath, launchArgs, launchOptions);
        await awaitReady();
      },
    });
    running.outputTransport.stopStartupForwarding();
    emitServerReady(options);
  } catch (error) {
    const startupError = await normalizeVramThrottleError(error, options);
    // An exit receipt is mandatory before a second process can claim the GPU.
    const cudaModuleLoadFailed =
      running.child.exitCode !== null &&
      running.child.exitCode !== 0 &&
      running.outputTransport.cudaModuleLoadFailed;
    terminateChildProcessTree(running.child);
    const failure = normalizeStartupError(
      startupError,
      baseUrl,
      serverPath,
      launchArgs,
      launchOptions,
      running.recent,
    );
    if (cudaModuleLoadFailed && failure instanceof Error)
      Object.assign(failure, { cudaModuleLoadFailed });
    throw failure;
  } finally {
    options.abortSignal?.removeEventListener?.("abort", running.onAbort);
  }
  return {
    baseUrl,
    child: running.child,
    startedByScript: true,
    serverLogPath: options.serverLogPath,
    effectiveFitTargetMb: launchOptions.fitTargetMb,
  };
}

/** @param {string} baseUrl @param {ServerRuntimeOptions} options */
async function canReuseServer(baseUrl, options) {
  return Boolean(
    options.reuseServer &&
    shouldAllowExistingLlamaServerReuse(options) &&
    (await isReachable(baseUrl)),
  );
}

/** @param {RuntimeOptions} [options] */
function shouldAllowExistingLlamaServerReuse(options = {}) {
  const runtime = resolvePreferredLlamaRuntime(options);
  if (
    String(runtime.backend || "").toLowerCase() === "metal" &&
    runtime.kind === "beellama-metal"
  ) {
    // A reachable arbitrary server cannot prove that the 31B model uses the
    // pinned BeeLlama and compatible upstream DFlash draft. Start and verify
    // that runtime instead of silently reusing another server.
    return false;
  }
  return isTruthy(
    runtimeOverrideEnv("MGT_ALLOW_LLAMA_SERVER_REUSE", options) ??
      runtimeOverrideEnv("MANGA_TRANSLATOR_ALLOW_LLAMA_SERVER_REUSE", options),
  );
}

/** @param {string} baseUrl @param {ServerRuntimeOptions} options */
async function resolveServerPath(baseUrl, options) {
  const requested = requestedServerPath(options);
  let serverPath = requested || defaultServerPath(options);
  if (
    !requested ||
    !existsSync(requested) ||
    isIncompleteManagedLlamaRuntime(requested, options)
  ) {
    await ensureDefaultLlamaRuntimeDownloaded(options);
    serverPath = defaultServerPath(options);
  }
  if (existsSync(serverPath)) return serverPath;
  throw createDetailedError("Bundled llama-server binary is missing.", {
    baseUrl,
    serverPath,
    requestedServerPath: requested,
    toolsDir: resolveToolsDir(options),
    checkedServerPaths: bundledServerCandidates(resolveToolsDir(options)),
    optionSummary: buildOptionSummary(options),
  });
}

/** @param {ServerRuntimeOptions} options */
function requestedServerPath(options) {
  const explicit =
    runtimeOverrideEnv("MANGA_TRANSLATOR_LLAMA_SERVER_PATH", options) ||
    runtimeOverrideEnv("LLAMA_SERVER_PATH", options);
  if (explicit) return explicit;
  const configured = options.serverPath || defaultServerPath(options);
  return isServerRuntimeCompatibleWithModel(configured, options)
    ? configured
    : defaultServerPath(options);
}

/** @param {ServerRuntimeOptions} options */
function emitServerStarting(options) {
  emitRuntimeProgress(
    options,
    "booting",
    "Gemma 서버 시작 중",
    `${resolveConfiguredModelFile(options)} 로드 중`,
    {
      progressMode: "indeterminate",
      installLogLine: "llama-server를 시작합니다.",
    },
  );
}

/** @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @returns {RunningServer} */
function spawnServer(serverPath, launchArgs, options) {
  const child = spawn(serverPath, launchArgs, {
    cwd: resolveWorkingDir(options),
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    env: buildLlamaServerEnv(serverPath, options),
  });
  const serverLogTarget = createServerLogTarget(
    options,
    serverPath,
    launchArgs,
  );
  const outputTransport = createServerOutputTransport(options, serverLogTarget);
  const running = {
    child,
    recent: outputTransport.recent,
    outputTransport,
    onAbort: () => terminateChildProcessTree(child),
  };
  options.abortSignal?.addEventListener?.("abort", running.onAbort, {
    once: true,
  });
  bindServerOutput(running);
  return running;
}

/** @param {RunningServer} running */
function bindServerOutput(running) {
  const { child, outputTransport } = running;
  let disposed = false;
  const disposeOutput = () => {
    if (disposed) return;
    disposed = true;
    outputTransport.dispose();
  };
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => outputTransport.record("stdout", chunk));
  child.stderr?.on("data", (chunk) => outputTransport.record("stderr", chunk));
  child.once("exit", disposeOutput);
  child.on("error", disposeOutput);
  let pipeFailed = false;
  /** @param {Error} error */
  const failPipe = (error) => {
    if (pipeFailed) return;
    pipeFailed = true;
    child.emit("error", error);
    terminateChildProcessTree(child);
  };
  child.stdout?.on("error", failPipe);
  child.stderr?.on("error", failPipe);
}

/** @param {string} baseUrl @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @param {RunningServer} running */
function awaitServerReady(baseUrl, serverPath, launchArgs, options, running) {
  return Promise.race([
    waitForReadyOrExit(
      baseUrl,
      running.child,
      resolveMtpStartupTimeoutMs(options, 1800000),
      options.abortSignal,
    ),
    rejectOnLaunchError(baseUrl, serverPath, launchArgs, options, running),
  ]);
}

/** @param {unknown} error @param {ServerRuntimeOptions} options */
async function normalizeVramThrottleError(error, options) {
  if (options.abortSignal?.aborted) return error;
  const observedFreeMiB = await measureNvidiaFreeVramMiB(options);
  if (!isLikelyMtpVramThrottle(error, options, observedFreeMiB)) return error;
  emitRuntimeProgress(
    options,
    "booting",
    "Gemma VRAM 부족",
    VRAM_THROTTLE_MESSAGE,
    {
      progressMode: "log-only",
      installLogLine: VRAM_THROTTLE_MESSAGE,
      notification: { variant: "error", message: VRAM_THROTTLE_MESSAGE },
    },
  );
  return createDetailedError(
    VRAM_THROTTLE_MESSAGE,
    { observedFreeMiB, requestedFreeMiB: Number(options.fitTargetMb ?? 0) },
    error,
  );
}

/** @param {string} baseUrl @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @param {RunningServer} running */
function rejectOnLaunchError(
  baseUrl,
  serverPath,
  launchArgs,
  options,
  running,
) {
  return new Promise((_, reject) => {
    running.child.once("error", (error) =>
      reject(
        buildLaunchError(
          error,
          baseUrl,
          serverPath,
          launchArgs,
          options,
          running.recent,
        ),
      ),
    );
  });
}

/** @param {unknown} cause @param {string} baseUrl @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @param {{ stdout: string; stderr: string }} recent */
function buildLaunchError(
  cause,
  baseUrl,
  serverPath,
  launchArgs,
  options,
  recent,
) {
  return createDetailedError(
    "Failed to launch llama-server.",
    startupErrorDetail(baseUrl, serverPath, launchArgs, options, recent),
    cause,
  );
}

/** @param {string} baseUrl @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @param {{ stdout: string; stderr: string }} recent */
function startupErrorDetail(baseUrl, serverPath, launchArgs, options, recent) {
  return {
    baseUrl,
    serverPath,
    launchArgs,
    optionSummary: buildOptionSummary(options),
    recentStdout: truncateText(recent.stdout.trim(), 4000),
    recentStderr: truncateText(recent.stderr.trim(), 4000),
  };
}

/** @param {unknown} error @param {string} baseUrl @param {string} serverPath @param {string[]} launchArgs @param {ServerRuntimeOptions} options @param {{ stdout: string; stderr: string }} recent */
function normalizeStartupError(
  error,
  baseUrl,
  serverPath,
  launchArgs,
  options,
  recent,
) {
  if (
    (error instanceof Error && error.name === "AbortError") ||
    options.abortSignal?.aborted
  )
    return createAbortError();
  if (hasStartupDetail(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return createDetailedError(
    message,
    startupErrorDetail(baseUrl, serverPath, launchArgs, options, recent),
    error,
  );
}

/** @param {unknown} error */
function hasStartupDetail(error) {
  if (!(error instanceof Error)) return false;
  const detail = /** @type {DetailedError} */ (error);
  return Boolean(detail.serverPath || detail.baseUrl || detail.optionSummary);
}

/** @param {ServerRuntimeOptions} options */
function emitServerReady(options) {
  emitRuntimeProgress(
    options,
    "booting",
    "Gemma 서버 준비 완료",
    `${resolveConfiguredModelFile(options)} 준비 완료`,
    {
      progressMode: "determinate",
      progressPercent: 1,
      installLogLine: "Gemma 서버 준비가 완료되었습니다.",
    },
  );
}

/** @param {StartedServer | null | undefined} server */
async function stopServer(server) {
  if (!server?.child) return;
  const child = server.child;
  if (child.exitCode !== null || child.signalCode !== null) return;
  // A refit must never overlap the old server's GPU allocations. Register
  // before termination and fail closed if process exit cannot be confirmed.
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (process.platform === "win32") terminateChildProcessTree(child);
  else child.kill("SIGTERM");
  await Promise.race([exited, delay(5000)]);
  if (child.exitCode !== null || child.signalCode !== null) return;
  terminateChildProcessTree(child);
  await Promise.race([exited, delay(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error(
      "llama-server 종료를 확인하지 못해 GPU 메모리를 다시 배분할 수 없습니다.",
    );
  }
}

/** @param {unknown} value */
function isTruthy(value) {
  return ["1", "true", "yes", "y", "on"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
}

module.exports = { startServer, stopServer };
