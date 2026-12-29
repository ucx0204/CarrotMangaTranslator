// @ts-check
const { existsSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { extname, join, relative } = require("node:path");
const ts = require("typescript");

const INTERNAL_MODULE_PATTERN = /^(?:\.\.\/)+src\//;
const TEST_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

/**
 * These adapters are the actual process/environment boundaries exercised by
 * the listed tests. A narrow async race seam may also be listed when the test
 * must interpose between a successful internal return and caller cancellation
 * observation. Keep entries file-specific so feature modules cannot start
 * mocking the same internal dependency by convention.
 */
const ALLOWED_INTERNAL_BOUNDARY_MOCKS = new Set([
  // Resolve real PSD font files and metadata against isolated storage, never the user's font library.
  "tests/psdFontResolver.test.ts::../src/main/appPaths",
  // Native tests keep archive publication real; substitute only network data and the external asset catalog.
  "tests/nativeInferenceRuntime.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/nativeInferenceRuntime.test.ts::../src/main/runtime/native-inference-manifest.json",
  // Installer/process adapters are exercised separately by real cold-cache hardware smoke tests.
  "tests/nativeInferenceLaunch.test.ts::../src/main/runtimeSupport/nativeInferenceRuntime",
  "tests/fluxCpuWorker.test.ts::../src/main/runtimeSupport/nativeInferenceLaunch",
  "tests/fluxWorker.test.ts::../src/main/runtimeSupport/nativeInferenceLaunch",
  // Capture the actual worker argv from the app entry point; substitute only downloaded assets and runtime installation.
  "tests/fluxVulkanEngine.test.ts::../src/main/runtimeSupport/nativeInferenceLaunch",
  "tests/fluxVulkanEngine.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/koharuInpaintingExports.test.ts::../src/main/runtimeSupport/nativeInferenceLaunch",
  // Substitute only the Python installer; use real command/env modules and worker transport.
  "tests/hayaiRecognitionSession.test.ts::../src/main/runtimeModuleLoader",
  // Exercise real context analysis/research against isolated storage and a controlled provider lifecycle.
  "tests/workContextAnalysisLifecycle.test.ts::../src/main/appPaths",
  "tests/workContextAnalysisLifecycle.test.ts::../src/main/translationRuntime",
  "tests/workContextResearchAudit.test.ts::../src/main/appPaths",
  "tests/workContextResearchAudit.test.ts::../src/main/translationRuntime",
  "tests/bubbleOnnxRuntime.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/bubbleOnnxRuntime.test.ts::../src/main/runtimeSupport/nativeOnnxRuntime",
  // Exercise Qwen's real crop, mask and session cleanup logic at the native ONNX binding.
  "tests/qwenControlCrop.test.ts::../src/main/runtimeSupport/nativeOnnxRuntime.js",
  "tests/bubbleOnnxRuntime.test.ts::../src/main/logger",
  "tests/fontMatchingRuntimeAssets.test.ts::../src/main/runtimeSupport/modelDownloads",
  // Optional glyph verifier: isolate only its managed network gateway; cold-cache install is smoke-tested.
  "tests/fontGlyphVerificationAssets.test.ts::../src/main/runtimeSupport/modelDownloads",
  // Chapter progress keeps real source preparation, job workspace and UI reduction;
  // replace only network installation and the native Python process adapters.
  // Exact glyph bytes and native loading are checked by the cold-cache release smoke.
  "tests/fontChapterProgress.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/fontChapterProgress.test.ts::../src/main/pipeline/fontChapterRuntimeAssets",
  "tests/fontChapterProgress.test.ts::../src/main/pipeline/fontChapterC18Worker",
  // Keep archive extraction, inventory verification and publication real; isolate only the network gateway.
  "tests/fontChapterAssetInstaller.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/fontChapterC23Manifest.test.ts::../src/main/runtimeSupport/modelDownloads",
  "tests/bubbleLayoutFacade.test.ts::../src/main/bubbleLayout/assets",
  "tests/bubbleLayoutFacade.test.ts::../src/main/bubbleLayout/detector",
  "tests/bubbleLayoutFacade.test.ts::../src/main/logger",
  "tests/fontMatchingPagePixelInference.test.ts::../src/main/logger",
  "tests/inpaintingArtifactCleanup.test.ts::../src/main/appPaths",
  "tests/inpaintingRevisionStore.test.ts::../src/main/appPaths",
  // Isolate the real region-save filesystem transaction from the user library.
  "tests/regionRevisionPersistence.test.ts::../src/main/appPaths",
  // Exercise real recovery sidecars and image commits inside an isolated library.
  "tests/soundEffectImageRecovery.test.ts::../src/main/appPaths",
  "tests/importOperationLifecycle.test.ts::../src/main/appPaths",
  "tests/libraryImportLimits.test.ts::../src/main/appPaths",
  "tests/libraryPaths.test.ts::../src/main/appPaths",
  "tests/libraryStartupLoad.test.ts::../src/main/appPaths",
  "tests/deleteTransactionRecovery.test.ts::../src/main/appPaths",
  // Real multi-chapter deletion keeps the work's terms; temporary library only, never user data.
  "tests/chapterBatchDeletionLibrary.test.ts::../src/main/appPaths",
  "tests/importTransactionRecovery.test.ts::../src/main/appPaths",
  "tests/legacyShareTrashRecovery.test.ts::../src/main/appPaths",
  // Real page-stage commits and crash recovery use a temporary library, never user data.
  "tests/pageWorkflowPersistence.test.ts::../src/main/appPaths",
  "tests/libraryTransactionCore.test.ts::../src/main/appPaths",
  "tests/libraryTransactionCrashMatrix.test.ts::../src/main/appPaths",
  "tests/libraryTransactionPathSafety.test.ts::../src/main/appPaths",
  "tests/libraryTransactionPublication.test.ts::../src/main/appPaths",
  "tests/libraryTransactionRecovery.test.ts::../src/main/appPaths",
  "tests/shareImportTransactionRecovery.test.ts::../src/main/appPaths",
  "tests/workContextResetTransaction.test.ts::../src/main/appPaths",
  "tests/reviewTable.test.ts::../src/main/appPaths",
  "tests/shareImportCancellation.test.ts::../src/main/appPaths",
  "tests/shareImportCancellation.test.ts::../src/main/libraryStore/shareImportMaterialize",
  "tests/shareExportCompletionRepair.test.ts::../src/main/appPaths",
  "tests/shareExportScale.test.ts::../src/main/appPaths",
  "tests/translationCheckpointStore.test.ts::../src/main/appPaths",
  "tests/workContextFiles.test.ts::../src/main/appPaths",
  "tests/workShare.test.ts::../src/main/appPaths",
  "tests/workTypographyProfile.test.ts::../src/main/appPaths",
]);

/** @typedef {{ file: string, line: number, moduleName: string }} MockBoundaryViolation */

/** @param {string} value */
function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

/** @param {string} file @param {string} moduleName */
function isAllowedInternalBoundaryMock(file, moduleName) {
  return ALLOWED_INTERNAL_BOUNDARY_MOCKS.has(
    `${normalizePath(file)}::${moduleName}`,
  );
}

/** @param {import("typescript").CallExpression} node */
function getVitestMockModuleName(node) {
  if (
    !ts.isPropertyAccessExpression(node.expression) ||
    !ts.isIdentifier(node.expression.expression) ||
    node.expression.expression.text !== "vi" ||
    !["mock", "doMock"].includes(node.expression.name.text)
  ) {
    return null;
  }
  const moduleArgument = node.arguments[0];
  return moduleArgument && ts.isStringLiteralLike(moduleArgument)
    ? moduleArgument.text
    : null;
}

/**
 * @param {string} file
 * @param {string} sourceText
 * @returns {MockBoundaryViolation[]}
 */
function inspectSource(file, sourceText) {
  // Parse every possible mock property, including escaped identifiers.
  if (
    !sourceText.includes("mock") &&
    !sourceText.includes("doMock") &&
    !sourceText.includes("\\u")
  )
    return [];
  const sourceFile = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  /** @type {MockBoundaryViolation[]} */
  const violations = [];

  /** @param {import("typescript").Node} node */
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const moduleName = getVitestMockModuleName(node);
      if (
        moduleName &&
        INTERNAL_MODULE_PATTERN.test(moduleName) &&
        !isAllowedInternalBoundaryMock(file, moduleName)
      ) {
        const location = sourceFile.getLineAndCharacterOfPosition(
          node.getStart(sourceFile),
        );
        violations.push({
          file: normalizePath(file),
          line: location.line + 1,
          moduleName,
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

/** @param {string} [repoRoot] */
function listTestFiles(repoRoot = process.cwd()) {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "tests",
    ],
    { cwd: repoRoot, encoding: "utf8" },
  )
    .split("\0")
    .filter(
      (file) =>
        Boolean(file) &&
        normalizePath(file).startsWith("tests/") &&
        TEST_EXTENSIONS.has(extname(file)),
    );
}

/** @param {string} [repoRoot] @returns {MockBoundaryViolation[]} */
function collectViolations(repoRoot = process.cwd()) {
  const violations = [];
  for (const file of listTestFiles(repoRoot)) {
    const absolutePath = join(repoRoot, file);
    if (!existsSync(absolutePath)) {
      continue;
    }
    violations.push(
      ...inspectSource(
        normalizePath(relative(repoRoot, absolutePath)),
        readFileSync(absolutePath, "utf8"),
      ),
    );
  }
  return violations;
}

/** @param {string} [repoRoot] */
function runMockBoundaryCheck(repoRoot = process.cwd()) {
  const violations = collectViolations(repoRoot);
  if (violations.length === 0) {
    console.log("test mock boundary policy passed");
    return true;
  }
  console.error("Test mock boundary policy failed:");
  for (const violation of violations) {
    console.error(
      `- ${violation.file}:${violation.line} mocks internal module ${violation.moduleName}`,
    );
  }
  return false;
}

module.exports = {
  collectViolations,
  inspectSource,
  isAllowedInternalBoundaryMock,
  listTestFiles,
  runMockBoundaryCheck,
};

if (require.main === module && !runMockBoundaryCheck()) {
  process.exitCode = 1;
}
