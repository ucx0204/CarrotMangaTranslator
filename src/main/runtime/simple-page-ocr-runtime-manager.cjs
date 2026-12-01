// @ts-check
// Compatibility facade for the OCR runtime lifecycle.

const installer = require("./ocr/runtime-installer.cjs");
const orchestrator = require("./ocr/runtime-orchestrator.cjs");
const verification = require("./ocr/runtime-verification.cjs");

const {
  findInstalledCudaLibraries,
} = require("./ocr/cuda-library-runtime.cjs");

/** @param {import("./runtime-jsdoc-types").RuntimeOptions} [options] */
async function ensureOcrRuntime(options = {}) {
  if (
    options.ocrRuntimePurpose === "cuda-libraries" &&
    process.platform === "win32"
  ) {
    const installed = await findInstalledCudaLibraries(options);
    if (installed) return installed;
  }
  return orchestrator.ensureOcrRuntime(options);
}

module.exports = {
  buildOcrPipBuildToolUpgradeCommand:
    installer.buildOcrPipBuildToolUpgradeCommand,
  buildOcrPipInstallCommand: installer.buildOcrPipInstallCommand,
  buildOcrPythonBuildToolCheckCommand:
    installer.buildOcrPythonBuildToolCheckCommand,
  canImportOcrRuntime: verification.canImportOcrRuntime,
  createOcrRuntimeError: verification.createOcrRuntimeError,
  ensureOcrRuntime,
  resolveOcrInstallBatchProgressRanges:
    installer.resolveOcrInstallBatchProgressRanges,
  resolveIntegrityPinnedOcrInstallBatches:
    installer.resolveIntegrityPinnedOcrInstallBatches,
  resolveOcrPipInstallExtraArgs: installer.resolveOcrPipInstallExtraArgs,
};
