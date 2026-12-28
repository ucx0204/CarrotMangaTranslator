// @ts-check
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions} RuntimeOptions */
/** @typedef {import("../runtime-jsdoc-types").OcrRuntimeLayout} OcrRuntimeLayout */
/** @typedef {{ ok: boolean; message: string; error?: unknown }} ImportCheckResult */

const { existsSync, readFileSync, statSync } = require("node:fs");
const { mkdir, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { OCR_INSTALL_MARKER_FILE } = require("../simple-page-defaults.cjs");
const { repoCacheDir } = require("../simple-page-cache-paths.cjs");
const { RUNTIME_INTEGRITY_MANIFEST } = require("../runtime-integrity.cjs");
const {
  buildOcrRuntimeEnv,
  buildOcrRuntimeImportCheckScript,
  isOcrGpuRequested,
  isOcrTorchRuntime,
  resolveOcrGpuBackend,
  resolveOcrInstallSignature,
  resolveOcrPythonPackageDir,
  resolveOcrRuntimeDir,
  resolveOcrRuntimeVariant,
  resolveOcrImportCheckTimeoutMs,
} = require("../simple-page-ocr-runtime-config.cjs");
const {
  isHayaiOcrPipeline,
  resolveOcrEngineLabel,
} = require("./engine-profile.cjs");
const {
  createDetailedError,
  runtimeOverrideEnv,
} = require("./host-services.cjs");
const { runCommand } = require("../simple-page-shell-utils.cjs");
const { isTruthy } = require("./config-values.cjs");

/** @param {string} pythonPath @param {RuntimeOptions} [options] @returns {Promise<boolean>} */
async function canImportOcrRuntime(pythonPath, options = {}) {
  return (await checkOcrRuntimeImport(pythonPath, options)).ok;
}

/** @param {string} pythonPath @param {RuntimeOptions} [options] @param {OcrRuntimeLayout | null} [runtime] @param {"reuse"} [purpose] @returns {Promise<ImportCheckResult>} */
async function checkOcrRuntimeImport(
  pythonPath,
  options = {},
  runtime = null,
  purpose,
) {
  try {
    const runtimeDir = runtime?.runtimeDir || resolveOcrRuntimeDir(options);
    const env = buildOcrRuntimeEnv(options, {
      runtimeDir,
      packageDir: runtime?.packageDir,
      includePackageDir: runtime?.includePackageDir,
    });
    const deferLegacy = canDeferLegacyHayaiImports(
      options,
      runtimeDir,
      env,
      purpose,
    );
    await runCommand(
      {
        executable: pythonPath,
        args: ["-c", buildOcrRuntimeImportCheckScript(options, deferLegacy)],
      },
      {
        timeoutMs: resolveOcrImportCheckTimeoutMs(options),
        env,
        signal: options.abortSignal,
        timeoutMessage: `${resolveOcrEngineLabel(options)} runtime verification timed out.`,
      },
    );
    return { ok: true, message: "" };
  } catch (error) {
    if (options.abortSignal?.aborted || isAbortError(error)) {
      throw error;
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      error,
    };
  }
}

// This is only a scheduling hint. The reader still hashes every model file
// before loading it. Diagnostics, setup and offline v2 all run the full probe.
/** @param {RuntimeOptions} options @param {string} runtimeDir @param {NodeJS.ProcessEnv} env @param {"reuse"} [purpose] */
function canDeferLegacyHayaiImports(options, runtimeDir, env, purpose) {
  if (
    purpose !== "reuse" ||
    process.platform !== "win32" ||
    !isHayaiOcrPipeline(options) ||
    !options.ocrBboxRegionsPath ||
    options.ocrBboxCommand ||
    runtimeOverrideEnv("MANGA_TRANSLATOR_OCR_BBOX_CMD", options) ||
    resolveOcrGpuBackend(options) !== "cuda" ||
    !env.HF_HUB_CACHE
  )
    return false;
  const packageDir = resolveOcrPythonPackageDir(runtimeDir, options);
  if (
    !hasOcrInstallMarker(packageDir, resolveOcrRuntimeVariant(options), options)
  )
    return false;
  const pin = RUNTIME_INTEGRITY_MANIFEST.hayai.supernova;
  const root = path.join(
    repoCacheDir(pin.id, env.HF_HUB_CACHE),
    "snapshots",
    pin.revision,
  );
  try {
    return Object.entries(pin.files).every(([name, [size]]) => {
      const stat = statSync(path.join(root, name));
      return stat.isFile() && stat.size === size;
    });
  } catch (_error) {
    return false;
  }
}

/** @param {unknown} error @returns {boolean} */
function isAbortError(error) {
  return Boolean(
    error &&
    typeof error === "object" &&
    /** @type {{ name?: unknown }} */ (error).name === "AbortError",
  );
}

/** @param {string} message @param {Record<string, unknown>} [detail] @param {unknown} [cause] @returns {Error} */
function createOcrRuntimeError(message, detail = {}, cause) {
  return createDetailedError(
    message,
    {
      ...detail,
      nonRetriable: true,
      failureCategory: "ocr-runtime",
    },
    cause,
  );
}

/** @param {string} packageDir @param {string} runtimeVariant @param {RuntimeOptions} [options] @returns {boolean} */
function hasOcrInstallMarker(packageDir, runtimeVariant, options = {}) {
  try {
    const marker = JSON.parse(
      readFileSync(path.join(packageDir, OCR_INSTALL_MARKER_FILE), "utf8"),
    );
    return (
      marker?.runtimeVariant === runtimeVariant &&
      marker?.packageSignature === resolveOcrInstallSignature(options)
    );
  } catch (_error) {
    return false;
  }
}

/** @param {string} packageDir @param {Record<string, unknown>} payload @returns {Promise<void>} */
async function writeOcrInstallMarker(packageDir, payload) {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(packageDir, OCR_INSTALL_MARKER_FILE),
    `${JSON.stringify(payload, null, 2)}\n`,
    "utf8",
  );
}

/** @param {string} packageDir @param {RuntimeOptions} [options] @returns {boolean} */
function hasExpectedOcrPackages(packageDir, options = {}) {
  if (!packageDir || !existsSync(packageDir)) {
    return false;
  }
  const backend = resolveOcrGpuBackend(options);
  if (isOcrTorchRuntime(options)) {
    const required = [
      "torch",
      "torchvision",
      "transformers",
      "tokenizers",
      "safetensors",
    ];
    if (isHayaiOcrPipeline(options)) {
      required.push("huggingface_hub", "PIL");
    } else {
      required.push("paddlex", "paddleocr");
    }
    return hasPackageDirectories(packageDir, required);
  }
  const required = ["paddle", "paddleocr", "paddlex"];
  if (isOcrGpuRequested(options) && backend === "cuda") {
    required.push("nvidia");
  }
  return hasPackageDirectories(packageDir, required);
}

/** @param {string} packageDir @param {string[]} names @returns {boolean} */
function hasPackageDirectories(packageDir, names) {
  return names.every((name) => existsSync(path.join(packageDir, name)));
}

module.exports = {
  canImportOcrRuntime,
  checkOcrRuntimeImport,
  createOcrRuntimeError,
  hasExpectedOcrPackages,
  hasOcrInstallMarker,
  isTruthy,
  writeOcrInstallMarker,
};
