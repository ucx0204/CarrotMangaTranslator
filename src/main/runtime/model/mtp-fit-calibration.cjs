// @ts-check
const { execFile } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { resolveComputeGpuIndex } = require("../compute-gpu-selection.cjs");
const { runtimeOverrideEnv } = require("../simple-page-child-env.cjs");
const { resolvePinnedGemmaAsset } = require("./hf-model-download-tasks.cjs");
const {
  isGemma26BQatMtpModel,
  isGemma31BQatMtpModel,
  isSpeedGemmaModel,
  resolveLlamaRuntimeProfile,
} = require("./runtime-profile.cjs");

const MIN_HEALTHY_DECODE_TOKENS_PER_SECOND = 10;
const MTP_PROBE_TOKENS = 32;
const MTP_FIT_STARTUP_TIMEOUT_MS = 60_000;
const MTP_CALIBRATION_IMAGE_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions & Record<string, any>} CalibrationOptions */

/**
 * @param {CalibrationOptions} options
 * @param {NodeJS.Platform} [platform]
 */
function shouldCalibrateMtpFit(options, platform = process.platform) {
  if (platform !== "win32") return false;
  if (!isSpeedGemmaModel(options)) return false;
  if (!options.useDraft) return false;
  if (options.fitEnabled === false) return false;
  if (String(options.draftSpecType || "").toLowerCase() !== "draft-mtp") {
    return false;
  }
  if (options.gpuLayers !== "fit") return false;
  return ["cuda12", "rtx50"].includes(resolveLlamaRuntimeProfile(options));
}

/** @param {CalibrationOptions} options */
function isDefaultQatMtp(options) {
  return (
    options.modelSource === "huggingface" &&
    options.mmprojOffload === true &&
    !options.textOnlyModel &&
    options.ctx === 32768 &&
    options.draftMaxTokens === 2 &&
    options.cacheTypeK === "q4_0" &&
    options.cacheTypeV === "q4_0" &&
    options.kvOffload === true &&
    options.ctxCheckpoints === 0 &&
    options.batch === 1024 &&
    options.ubatch === 1024
  );
}

/** @param {CalibrationOptions} options */
function hasMeasuredQatAssets(options) {
  const { modelRepo: repo, modelFile, draftModelFile, mmprojFile } = options;
  return (
    repo === options.draftModelRepo &&
    repo === options.mmprojRepo &&
    modelFile?.endsWith("-Balanced-Q4_K_M.gguf") &&
    mmprojFile?.endsWith("-Balanced-BF16.gguf") &&
    draftModelFile?.startsWith("mtp-gemma-4-") &&
    resolvePinnedGemmaAsset(repo, modelFile) &&
    resolvePinnedGemmaAsset(repo, mmprojFile) &&
    resolvePinnedGemmaAsset(repo, draftModelFile)
  );
}

/** @param {CalibrationOptions} options */
function measuredMtpTarget(options) {
  if (
    options.imageMinTokens !== 1024 ||
    options.imageMaxTokens !== 1024 ||
    options.maxTokens !== 24576 ||
    !hasMeasuredQatAssets(options)
  )
    return null;
  if (isGemma31BQatMtpModel(options) && options.fitTargetMb === 1536)
    return 5120;
  if (isGemma26BQatMtpModel(options) && options.fitTargetMb === 1024)
    return 1024;
  return null;
}

/** @param {CalibrationOptions} options */
function isMeasuredDesktop(options) {
  return (
    options.llamaRuntimeProfile === "cuda12" &&
    /\bRTX 4090\b(?! Laptop)/i.test(options.mtpFitGpuIdentity) &&
    options.mtpFitGpuTotalMiB >= 24448 &&
    options.mtpFitGpuTotalMiB <= 24576 &&
    options.mtpFitPhysicalFreeMiB >= 21000 &&
    options.mtpFitPhysicalFreeMiB <= 23300 &&
    Number.isFinite(options.mtpFitMemoryGapMiB)
  );
}

/**
 * b12977 can fit the main model without accounting for the assistant context.
 * Start with a measured allocation on this specific configuration, retaining
 * the original user target for the normal health probe and correction logic.
 * @param {string} serverPath
 * @param {CalibrationOptions} options
 */
function initialMtpFitOptions(serverPath, options) {
  if (
    !shouldCalibrateMtpFit(options) ||
    !isMeasuredDesktop(options) ||
    !isDefaultQatMtp(options) ||
    !/[\\/]llama-b12977-cuda12\.4[\\/]llama-server\.exe$/i.test(serverPath) ||
    runtimeOverrideEnv("MANGA_TRANSLATOR_FIT_TARGET_MB", options) ||
    runtimeOverrideEnv("MANGA_TRANSLATOR_SPEC_DRAFT_N_MAX", options)
  )
    return options;
  const target = measuredMtpTarget(options);
  if (target === null) return options;
  return {
    ...options,
    fitTargetMb: target,
    draftMaxTokens: 4,
    mtpFitRequestedTargetMiB: options.fitTargetMb,
  };
}

/**
 * MTP fitting can omit the assistant context from its estimate. Bound only
 * that known-risk startup path; ordinary model loads retain the long timeout.
 * @param {CalibrationOptions} options
 * @param {number} defaultTimeoutMs
 * @param {NodeJS.Platform} [platform]
 */
function resolveMtpStartupTimeoutMs(
  options,
  defaultTimeoutMs,
  platform = process.platform,
) {
  return shouldCalibrateMtpFit(options, platform)
    ? MTP_FIT_STARTUP_TIMEOUT_MS
    : defaultTimeoutMs;
}

/** @param {unknown} error @param {CalibrationOptions} options @param {number | null} observedFreeMiB @param {NodeJS.Platform} [platform] */
function isLikelyMtpVramThrottle(
  error,
  options,
  observedFreeMiB,
  platform = process.platform,
) {
  const message = error instanceof Error ? error.message : String(error);
  const requestedFreeMiB = Number(options.fitTargetMb ?? 0);
  return Boolean(
    shouldCalibrateMtpFit(options, platform) &&
    message.includes("Timed out while waiting for llama-server") &&
    Number.isFinite(observedFreeMiB) &&
    Number(observedFreeMiB) < requestedFreeMiB,
  );
}

/** @param {Record<string, any>} [options] */
function createMtpCalibrationRequestBody(options = {}) {
  const textPart = {
    type: "text",
    text: "Reply with the numbers one through thirty-two in English, separated by spaces.",
  };
  return {
    model: "gemma",
    messages: [
      {
        role: "user",
        content: options.textOnlyModel
          ? [textPart]
          : [
              {
                type: "image_url",
                image_url: { url: MTP_CALIBRATION_IMAGE_URL },
              },
              textPart,
            ],
      },
    ],
    max_tokens: MTP_PROBE_TOKENS,
    temperature: 0,
    seed: 424242,
    stream: false,
    cache_prompt: false,
    ignore_eos: true,
    reasoning_format: "none",
    reasoning_budget: 0,
    enable_thinking: false,
    chat_template_kwargs: { enable_thinking: false },
  };
}

/**
 * @param {string} baseUrl
 * @param {CalibrationOptions} options
 */
// eslint-disable-next-line complexity -- bounded fetch, abort ownership, and concurrent VRAM sampling are one startup probe lifecycle
async function probeMtpServerPerformance(baseUrl, options) {
  const startedAt = Date.now();
  const signal = createBoundedAbortSignal(options.abortSignal, 30_000);
  /** @type {number[]} */
  const freeVramSamples = [];
  let samplePending = false;
  const sampleFreeVram = async () => {
    if (samplePending) return;
    samplePending = true;
    try {
      const sample = await queryNvidiaFreeVramMiB(options.computeGpuIndex);
      if (sample !== null) freeVramSamples.push(sample);
    } finally {
      samplePending = false;
    }
  };
  await sampleFreeVram();
  const sampler = setInterval(() => void sampleFreeVram(), 100);
  let response;
  let timedOut = false;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(createMtpCalibrationRequestBody(options)),
      signal,
    });
  } catch (error) {
    if (options.abortSignal?.aborted) throw error;
    if (!signal.aborted || signal.reason?.name !== "TimeoutError") throw error;
    timedOut = true;
  } finally {
    clearInterval(sampler);
    while (samplePending) await delay(10);
    await sampleFreeVram();
  }
  if (timedOut) {
    return {
      wallMs: Date.now() - startedAt,
      minimumFreeMiB: freeVramSamples.length
        ? Math.min(...freeVramSamples)
        : null,
      predictedTokens: null,
      predictedPerSecond: null,
      healthy: false,
      timedOut: true,
    };
  }
  if (!response) throw new Error("MTP startup probe returned no response.");
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(
      `MTP startup probe failed with HTTP ${response.status}: ${raw.slice(0, 500)}`,
    );
  }
  const parsed = JSON.parse(raw);
  const timings = parsed?.timings || {};
  const predictedTokens = finiteNumberOrNull(timings.predicted_n);
  const predictedPerSecond = finiteNumberOrNull(timings.predicted_per_second);
  return {
    wallMs: Date.now() - startedAt,
    minimumFreeMiB: freeVramSamples.length
      ? Math.min(...freeVramSamples)
      : null,
    predictedTokens,
    predictedPerSecond,
    healthy:
      predictedPerSecond === null ||
      predictedTokens === null ||
      predictedTokens < 4 ||
      predictedPerSecond >= MIN_HEALTHY_DECODE_TOKENS_PER_SECOND,
    timedOut: false,
  };
}

/** @param {CalibrationOptions} options */
async function measureNvidiaFreeVramMiB(options) {
  const samples = [];
  for (let index = 0; index < 3; index += 1) {
    const sample = await queryNvidiaFreeVramMiB(options.computeGpuIndex);
    if (sample !== null) samples.push(sample);
    if (index < 2) {
      await delay(120, undefined, {
        signal: options.abortSignal ?? undefined,
      });
    }
  }
  return samples.length ? Math.min(...samples) : null;
}

/**
 * Windows can report more CUDA-addressable memory than physically free VRAM.
 * Reuse the existing preflight device listing, before loading model weights,
 * so paging cannot hide this difference once the board is nearly full.
 * @param {CalibrationOptions} options
 * @param {string} output
 * @param {typeof measureNvidiaFreeVramMiB} [measure]
 * @param {NodeJS.Platform} [platform]
 */
async function measureMtpFitMemoryBudget(
  options,
  output,
  measure = measureNvidiaFreeVramMiB,
  platform = process.platform,
) {
  if (!shouldCalibrateMtpFit(options, platform)) return null;
  const devices = [
    ...output.matchAll(
      /^\s*CUDA(\d+):[^\r\n]*\((\d+) MiB, (\d+) MiB free\)\s*$/gm,
    ),
  ];
  const configured = resolveComputeGpuIndex(options.computeGpuIndex);
  // Automatic multi-GPU placement has no single matching board-wide budget.
  const device =
    configured === null
      ? devices.length === 1
        ? devices[0]
        : undefined
      : devices.find((match) => Number(match[1]) === configured);
  if (!device) return null;
  const nativeFreeMiB = Number(device[3]);
  if (nativeFreeMiB > Number(device[2])) return null;
  const physicalFreeMiB = await measure({
    ...options,
    computeGpuIndex: Number(device[1]),
  });
  if (
    physicalFreeMiB === null ||
    !Number.isFinite(physicalFreeMiB) ||
    physicalFreeMiB < 0 ||
    physicalFreeMiB > Number(device[2])
  )
    return null;
  return {
    mtpFitMemoryGapMiB: Math.max(0, nativeFreeMiB - physicalFreeMiB),
    mtpFitPhysicalFreeMiB: physicalFreeMiB,
    mtpFitGpuTotalMiB: Number(device[2]),
    mtpFitGpuIdentity: device[0].trim().replace(/, \d+ MiB free\)/, ")"),
  };
}

/** @param {unknown} configuredIndex */
function queryNvidiaFreeVramMiB(configuredIndex) {
  const computeGpuIndex = resolveComputeGpuIndex(configuredIndex);
  const args = [
    "--query-gpu=index,memory.free",
    "--format=csv,noheader,nounits",
  ];
  if (computeGpuIndex !== null) args.unshift("--id", String(computeGpuIndex));
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      args,
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        const values = String(stdout || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => Number(line.split(",").at(-1)?.trim()))
          .filter((value) => Number.isFinite(value) && value >= 0);
        resolve(values.length ? Math.min(...values) : null);
      },
    );
  });
}

/** @param {AbortSignal | null | undefined} external @param {number} timeoutMs */
function createBoundedAbortSignal(external, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!external) return timeoutSignal;
  return AbortSignal.any([external, timeoutSignal]);
}

/** @param {unknown} value */
function finiteNumberOrNull(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

module.exports = {
  initialMtpFitOptions,
  MIN_HEALTHY_DECODE_TOKENS_PER_SECOND,
  MTP_PROBE_TOKENS,
  MTP_FIT_STARTUP_TIMEOUT_MS,
  createMtpCalibrationRequestBody,
  isLikelyMtpVramThrottle,
  measureNvidiaFreeVramMiB,
  measureMtpFitMemoryBudget,
  probeMtpServerPerformance,
  resolveMtpStartupTimeoutMs,
  shouldCalibrateMtpFit,
};
