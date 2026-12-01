// @ts-check
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions} RuntimeOptions */
/** @typedef {import("../runtime-jsdoc-types").OcrRuntimeLayout} OcrRuntimeLayout */
const { existsSync } = require("node:fs");
const path = require("node:path");
const {
  resolveBootstrapPython,
  resolveOcrPythonPackageDir,
  resolveOcrRuntimeDir,
  resolveOcrVenvDir,
  resolveVenvPythonPath,
} = require("./runtime-layout.cjs");
const { resolveOcrRuntimeVariant } = require("./runtime-device.cjs");
const { ensureManagedBootstrapPython } = require("./managed-python.cjs");
const {
  ensureEmbeddedPythonPackagePath,
} = require("./runtime-preparation.cjs");

/** The layout worker probes the selected interpreter and loads CUDA directly.
 * A full OCR import here could reinstall a working environment under load.
 * @param {RuntimeOptions} options @returns {Promise<OcrRuntimeLayout | null>} */
async function findInstalledCudaLibraries(options) {
  const runtimeDir = resolveOcrRuntimeDir(options);
  const runtimeVariant = resolveOcrRuntimeVariant(options);
  const venv = resolveOcrVenvDir(runtimeDir, runtimeVariant, options);
  const pythonPath = resolveVenvPythonPath(venv);
  const packageDir = resolveOcrPythonPackageDir(runtimeDir, options);
  const torchDll = path.join("torch", "lib", "torch_cuda.dll");
  if (
    existsSync(pythonPath) &&
    existsSync(path.join(venv, "Lib", "site-packages", torchDll))
  ) {
    return {
      pythonPath,
      usesTargetPackageDir: false,
      runtimeDir,
      runtimeVariant,
      packageDir,
    };
  }
  if (!existsSync(path.join(packageDir, torchDll))) return null;
  const bootstrap =
    resolveBootstrapPython(options) ||
    (await ensureManagedBootstrapPython(options, runtimeDir));
  ensureEmbeddedPythonPackagePath(bootstrap, packageDir, runtimeDir);
  return {
    pythonPath: bootstrap,
    usesTargetPackageDir: true,
    runtimeDir,
    runtimeVariant,
    packageDir,
  };
}

module.exports = { findInstalledCudaLibraries };
