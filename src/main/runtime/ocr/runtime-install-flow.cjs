// @ts-check
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions} RuntimeOptions */
/** @typedef {import("../runtime-jsdoc-types").OcrRuntimeLayout} OcrRuntimeLayout */
/** @typedef {{ ok: boolean; message: string; error?: unknown }} ImportCheckResult */
/**
 * @typedef {{
 *   runtimeDir: string;
 *   runtimeVariant: string;
 *   venvDir: string;
 *   venvPython: string;
 *   packageDir: string;
 *   cachePaths: OcrRuntimeLayout;
 *   diagnostics: unknown[];
 *   bootstrapPython: string;
 * }} RuntimeState
 */
/** @typedef {{ installPython: string; targetDir: string | null; installBatches: string[][]; packageSummary: string }} InstalledRuntime */

const { existsSync } = require("node:fs");
const { rm } = require("node:fs/promises");
const {
  buildOcrRuntimeImportFailureMessage,
  isOcrBackendPackageIdentityFailureText,
  isOcrNativeDllLoadFailureText,
  resolveOcrEngineLabel,
  resolveOcrInstallSignature,
  resolveOcrPipInstallBatches,
  summarizeOcrInstallBatches,
} = require("../simple-page-ocr-runtime-config.cjs");
const { emitRuntimeProgress } = require("./host-services.cjs");
const { summarizeImportCheckFailure } = require("./managed-python.cjs");
const {
  ensureMicrosoftVisualCppRuntimeForOcr,
} = require("./managed-vcredist.cjs");
const { installOcrPythonPackages } = require("./runtime-installer.cjs");
const { buildRuntimeLayout } = require("./runtime-layout-result.cjs");
const {
  ensureEmbeddedPythonPackagePath,
  finalizeOcrRuntime,
} = require("./runtime-preparation.cjs");
const {
  checkOcrRuntimeImport,
  createOcrRuntimeError,
  writeOcrInstallMarker,
} = require("./runtime-verification.cjs");

/** @param {RuntimeOptions} options @param {RuntimeState} state @returns {Promise<OcrRuntimeLayout>} */
async function installAndFinalizeRuntime(options, state) {
  const installed = await installPackagesWithTargetRetry(options, state);
  await verifyInstalledRuntime(options, state, installed);
  await persistInstalledRuntime(options, state, installed);
  return finalizeOcrRuntime(
    options,
    buildRuntimeLayout(
      state,
      installed.installPython,
      Boolean(installed.targetDir),
    ),
  );
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @returns {Promise<InstalledRuntime>} */
async function installPackagesWithTargetRetry(options, state) {
  const installBatches = resolveOcrPipInstallBatches(options);
  const packageSummary = summarizeOcrInstallBatches(installBatches, options);
  let installPython = existsSync(state.venvPython)
    ? state.venvPython
    : state.bootstrapPython;
  let targetDir = existsSync(state.venvPython) ? null : state.packageDir;
  emitPackageInstallStart(options, packageSummary, false);
  try {
    await installOcrPythonPackages(
      installPython,
      installBatches,
      targetDir,
      options,
      state.runtimeDir,
    );
  } catch (error) {
    if (installPython === state.bootstrapPython) {
      throw error;
    }
    recordVenvInstallFailure(state, error);
    installPython = state.bootstrapPython;
    targetDir = state.packageDir;
    ensureEmbeddedPythonPackagePath(
      installPython,
      state.packageDir,
      state.runtimeDir,
    );
    emitPackageInstallStart(options, packageSummary, true);
    await installOcrPythonPackages(
      installPython,
      installBatches,
      targetDir,
      options,
      state.runtimeDir,
    );
  }
  state.diagnostics.push({
    step: "pip-installed",
    installBatches,
    targetDir,
    runtimeVariant: state.runtimeVariant,
  });
  return { installPython, targetDir, installBatches, packageSummary };
}

/** @param {RuntimeOptions} options @param {string} packageSummary @param {boolean} retry */
function emitPackageInstallStart(options, packageSummary, retry) {
  const engine = resolveOcrEngineLabel(options);
  emitRuntimeProgress(
    options,
    "ocr_downloading",
    retry ? `${engine} 패키지 재설치 중` : `${engine} 패키지 다운로드/설치 중`,
    packageSummary,
    {
      progressMode: "log-only",
      installLogLine: retry
        ? "가상환경 설치에 실패해 내장 Python 경로로 다시 설치합니다."
        : `${engine} 패키지 설치를 시작합니다.`,
    },
  );
}

/** @param {RuntimeState} state @param {unknown} error */
function recordVenvInstallFailure(state, error) {
  state.diagnostics.push({
    step: "venv-pip-install-failed",
    message: error instanceof Error ? error.message : String(error),
  });
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @param {InstalledRuntime} installed */
async function verifyInstalledRuntime(options, state, installed) {
  emitInstallVerification(options, installed.packageSummary, false);
  let importCheck = await checkInstalledRuntime(options, state, installed);
  if (shouldRetryAfterVcredist(importCheck)) {
    recordNativeDllFailure(state, installed.installPython, importCheck);
    await ensureMicrosoftVisualCppRuntimeForOcr(options, state.runtimeDir);
    emitInstallVerification(options, installed.packageSummary, true);
    importCheck = await checkInstalledRuntime(options, state, installed);
  }
  if (!importCheck.ok) {
    const runtimeDiscarded = await discardBackendMismatchedRuntime(
      options,
      state,
      installed,
      importCheck,
    );
    throwPostInstallVerificationError(
      options,
      state,
      installed,
      importCheck,
      runtimeDiscarded,
    );
  }
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @param {InstalledRuntime} installed @param {ImportCheckResult} importCheck @returns {Promise<boolean>} */
async function discardBackendMismatchedRuntime(
  options,
  state,
  installed,
  importCheck,
) {
  const importError = summarizeImportCheckFailure(importCheck);
  if (!isOcrBackendPackageIdentityFailureText(importError)) {
    return false;
  }
  const discardPaths = installed.targetDir
    ? [state.packageDir]
    : [state.venvDir, state.packageDir];
  try {
    for (const discardPath of discardPaths) {
      await rm(discardPath, { recursive: true, force: true });
    }
    state.diagnostics.push({
      step: "ocr-backend-package-mismatch-discarded",
      runtimeVariant: state.runtimeVariant,
      discardPaths,
      importError,
    });
    emitRuntimeProgress(
      options,
      "ocr_downloading",
      "잘못된 OCR 런타임 폐기",
      "선택한 장치와 다른 패키지를 제거했습니다. 다음 실행에서 올바른 런타임을 다시 설치합니다.",
      {
        progressMode: "log-only",
        installLogLine: `OCR backend mismatch discarded: ${discardPaths.join(", ")}`,
      },
    );
    return true;
  } catch (error) {
    state.diagnostics.push({
      step: "ocr-backend-package-mismatch-discard-failed",
      runtimeVariant: state.runtimeVariant,
      discardPaths,
      importError,
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** @param {RuntimeState & { importCheck: ImportCheckResult }} state @returns {Promise<boolean>} */
async function discardExistingBackendMismatchedVenv(state) {
  if (
    !existsSync(state.venvPython) ||
    !isOcrBackendPackageIdentityFailureText(state.importCheck.message)
  ) {
    return false;
  }
  state.diagnostics.push({
    step: "broken-venv-backend-mismatch-discarded",
    runtimeDir: state.runtimeDir,
    runtimeVariant: state.runtimeVariant,
    venvDir: state.venvDir,
    importError: state.importCheck.message,
  });
  await rm(state.venvDir, { recursive: true, force: true });
  return true;
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @param {InstalledRuntime} installed @returns {Promise<ImportCheckResult>} */
function checkInstalledRuntime(options, state, installed) {
  return checkOcrRuntimeImport(installed.installPython, options, {
    runtimeDir: state.runtimeDir,
    packageDir: state.packageDir,
    includePackageDir: Boolean(installed.targetDir),
    ...state.cachePaths,
  });
}

/** @param {ImportCheckResult} importCheck @returns {boolean} */
function shouldRetryAfterVcredist(importCheck) {
  return (
    !importCheck.ok &&
    isOcrNativeDllLoadFailureText(summarizeImportCheckFailure(importCheck))
  );
}

/** @param {RuntimeState} state @param {string} pythonPath @param {ImportCheckResult} importCheck */
function recordNativeDllFailure(state, pythonPath, importCheck) {
  state.diagnostics.push({
    step: "ocr-native-dll-load-failed",
    runtimeDir: state.runtimeDir,
    runtimeVariant: state.runtimeVariant,
    packageDir: state.packageDir,
    pythonPath,
    importError: summarizeImportCheckFailure(importCheck),
  });
}

/** @param {RuntimeOptions} options @param {string} packageSummary @param {boolean} retry */
function emitInstallVerification(options, packageSummary, retry) {
  const engine = resolveOcrEngineLabel(options);
  emitRuntimeProgress(
    options,
    "ocr_downloading",
    retry ? `${engine} 설치 다시 확인 중` : `${engine} 설치 확인 중`,
    "",
    {
      progressMode: "indeterminate",
      installLogLine: retry
        ? `Microsoft Visual C++ 런타임 준비 후 ${engine} import를 다시 확인합니다. ${packageSummary}`
        : `${engine} import와 장치 상태를 확인합니다. ${packageSummary}`,
    },
  );
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @param {InstalledRuntime} installed @param {ImportCheckResult} importCheck @param {boolean} runtimeDiscarded */
function throwPostInstallVerificationError(
  options,
  state,
  installed,
  importCheck,
  runtimeDiscarded,
) {
  const importError = summarizeImportCheckFailure(importCheck);
  throw createOcrRuntimeError(
    buildOcrRuntimeImportFailureMessage(importError, options),
    {
      step: "post-install-verification-failed",
      runtimeDir: state.runtimeDir,
      runtimeVariant: state.runtimeVariant,
      packageDir: state.packageDir,
      pythonPath: installed.installPython,
      importError,
      runtimeDiscarded,
    },
    importCheck.error,
  );
}

/** @param {RuntimeOptions} options @param {RuntimeState} state @param {InstalledRuntime} installed */
async function persistInstalledRuntime(options, state, installed) {
  await writeOcrInstallMarker(state.packageDir, {
    ocrPipeline: options.ocrPipeline,
    runtimeVariant: state.runtimeVariant,
    installBatches: installed.installBatches,
    targetDir: installed.targetDir,
    packageSignature: resolveOcrInstallSignature(options),
    installedAt: new Date().toISOString(),
    verifiedAt: new Date().toISOString(),
  });
  emitRuntimeProgress(
    options,
    "ocr_downloading",
    `${resolveOcrEngineLabel(options)} 설치 완료`,
    "",
    {
      progressMode: "determinate",
      progressPercent: 1,
      installLogLine: `${resolveOcrEngineLabel(options)} 설치가 완료되었습니다.`,
    },
  );
}

module.exports = {
  discardExistingBackendMismatchedVenv,
  installAndFinalizeRuntime,
};
