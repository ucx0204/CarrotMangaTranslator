const { createHash } = require("node:crypto");
const { rasterCoreInputs } = require("./stage-raster-core.cjs");
const {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} = require("node:fs");
const {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} = require("node:path");
const {
  FONT_MATCHING_BUNDLE_DIRECTORY,
  isDevelopmentRuntimePath,
  resolveDefaultFontMatchingRuntimeBundleDir,
} = require("./prepare-runtime.cjs");
const {
  resolveElectronRuntimeSupportFiles,
} = require("./compile-electron.cjs");
const { resolveTargetRuntime } = require("./stage-onnxruntime-node.cjs");
const { createFileDigester } = require("./dev-file-digests.cjs");

const CACHE_SCHEMA_VERSION = 2;
const CROSS_SCRIPT_PROXY_RUNTIME_DIRECTORY = "font-matching-crossscript-proxy";

/**
 * @typedef {{
 *   cacheFile: string;
 *   cacheKey: string;
 *   fingerprintSalt: string;
 *   getInputFiles: () => string[];
 *   getOutputFiles: () => string[];
 *   getRequiredOutputFiles: () => string[];
 *   root: string;
 *   reuseFileDigests?: boolean;
 * }} CachedBuildStep
 *
 * @typedef {{
 *   decision: "build" | "skip";
 *   inputFingerprint: string;
 *   reason: string;
 * }} CachedBuildPlan
 *
 * @typedef {{
 *   cacheKey: string;
 *   inputFingerprint: string;
 *   outputFingerprint: string;
 *   schemaVersion: number;
 * }} CacheRecord
 */

/**
 * Run a synchronous build only when its content plan is stale. The successful
 * record is written after the action and its outputs have both been verified.
 *
 * @param {CachedBuildStep} step
 * @param {() => void} build
 * @param {(plan: CachedBuildPlan) => void} [onPlan]
 * @returns {{ status: "built" | "skipped"; reason: string }}
 */
function runCachedBuildStep(step, build, onPlan) {
  const plan = planCachedBuildStep(step);
  onPlan?.(plan);
  if (plan.decision === "skip") {
    return { status: "skipped", reason: plan.reason };
  }

  build();
  writeSuccessfulCacheRecord(step, plan.inputFingerprint);
  return { status: "built", reason: plan.reason };
}

/**
 * @param {CachedBuildStep} step
 * @returns {CachedBuildPlan}
 */
function planCachedBuildStep(step) {
  const inputFingerprint = fingerprintFiles(
    step.root,
    step.getInputFiles(),
    step.fingerprintSalt,
    step.reuseFileDigests ? `${step.cacheFile}.inputs.json` : undefined,
  );
  const cached = readCacheRecord(step.cacheFile, step.cacheKey);
  if (cached.status !== "valid") {
    return {
      decision: "build",
      inputFingerprint,
      reason: cached.reason,
    };
  }
  if (cached.record.inputFingerprint !== inputFingerprint) {
    return {
      decision: "build",
      inputFingerprint,
      reason: "input content changed",
    };
  }

  const missingOutput = findMissingFile(step.getRequiredOutputFiles());
  if (missingOutput) {
    return {
      decision: "build",
      inputFingerprint,
      reason: `required output is missing: ${toRelativePath(step.root, missingOutput)}`,
    };
  }

  const outputFingerprint = fingerprintFiles(
    step.root,
    step.getOutputFiles(),
    step.fingerprintSalt,
    step.reuseFileDigests ? `${step.cacheFile}.outputs.json` : undefined,
  );
  if (cached.record.outputFingerprint !== outputFingerprint) {
    return {
      decision: "build",
      inputFingerprint,
      reason: "output content changed",
    };
  }
  return {
    decision: "skip",
    inputFingerprint,
    reason: "input and output content are unchanged",
  };
}

/**
 * @param {CachedBuildStep} step
 * @param {string} plannedInputFingerprint
 */
function writeSuccessfulCacheRecord(step, plannedInputFingerprint) {
  const currentInputFingerprint = fingerprintFiles(
    step.root,
    step.getInputFiles(),
    step.fingerprintSalt,
    step.reuseFileDigests ? `${step.cacheFile}.inputs.json` : undefined,
  );
  if (currentInputFingerprint !== plannedInputFingerprint) {
    throw new Error(
      `Cannot cache ${step.cacheKey}: input content changed during the build`,
    );
  }

  const missingOutput = findMissingFile(step.getRequiredOutputFiles());
  if (missingOutput) {
    throw new Error(
      `Cannot cache ${step.cacheKey}: required output is missing: ${toRelativePath(step.root, missingOutput)}`,
    );
  }

  /** @type {CacheRecord} */
  const record = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    cacheKey: step.cacheKey,
    inputFingerprint: currentInputFingerprint,
    outputFingerprint: fingerprintFiles(
      step.root,
      step.getOutputFiles(),
      step.fingerprintSalt,
      step.reuseFileDigests ? `${step.cacheFile}.outputs.json` : undefined,
    ),
  };
  writeCacheRecord(step.cacheFile, record);
}

/**
 * @param {string} root
 * @param {{ cacheFile?: string; additionalInputFiles?: string[]; reuseFileDigests?: boolean; devBundle?: boolean }} [options]
 * @returns {CachedBuildStep}
 */
function createElectronCompileCacheStep(root, options = {}) {
  const sourceRoot = join(root, "src");
  const mainSource = join(sourceRoot, "main");
  const sharedSource = join(sourceRoot, "shared");
  // The Python detector loads its graph metadata from app-runtime beside the
  // worker. TypeScript only emits JSON imported by a TypeScript module.
  const koharuGraphMetadata = join(
    mainSource,
    "runtime",
    "koharu-sparse-model.json",
  );
  const fontMatchingRuntimeSource = join(
    mainSource,
    "runtime",
    FONT_MATCHING_BUNDLE_DIRECTORY,
  );
  const crossScriptProxyRuntimeSource = join(
    mainSource,
    "runtime",
    CROSS_SCRIPT_PROXY_RUNTIME_DIRECTORY,
  );
  const preloadSource = join(sourceRoot, "preload");
  const pageExportSource = join(sourceRoot, "renderer", "src");
  const cacheFile =
    options.cacheFile ?? join(root, ".tmp", "dev-build-cache", "electron.json");

  const getTscInputs = () => [
    ...listTreeFiles(
      mainSource,
      (filePath) =>
        filePath !== koharuGraphMetadata && isTscInputFile(filePath),
      false,
      (directory) =>
        directory !== fontMatchingRuntimeSource &&
        directory !== crossScriptProxyRuntimeSource,
    ),
    ...listTreeFiles(sharedSource, isTscInputFile),
  ];
  const getBundledInputs = () => [
    ...listTreeFiles(preloadSource),
    ...listTreeFiles(pageExportSource, isBrowserSourceInputFile),
  ];
  const getRuntimeSupportFiles = () => resolveElectronRuntimeSupportFiles(root);

  return {
    root,
    cacheFile,
    cacheKey: "electron-compile",
    fingerprintSalt: `${platformFingerprintSalt()}/${options.devBundle ? "dev-bundle" : "unbundled"}`,
    reuseFileDigests: options.reuseFileDigests,
    getInputFiles: () => [
      join(root, "scripts", "compile-electron.cjs"),
      __filename,
      join(root, "scripts", "dev-file-digests.cjs"),
      ...(options.devBundle
        ? [join(root, "scripts", "bundle-dev-main.cjs")]
        : []),
      join(root, "tsconfig.json"),
      join(root, "tsconfig.electron.json"),
      join(root, "vite.preload.config.ts"),
      join(root, "vite.page-export.config.ts"),
      join(root, "package.json"),
      join(root, "package-lock.json"),
      ...(options.additionalInputFiles ?? []),
      ...getRuntimeSupportFiles().map((entry) => entry.source),
      ...getTscInputs(),
      ...getBundledInputs(),
    ],
    getOutputFiles: () => [
      ...listTreeFiles(join(root, "out", "main"), undefined, true),
      ...listTreeFiles(join(root, "out", "shared"), undefined, true),
      ...listTreeFiles(join(root, "out", "preload"), undefined, true),
      ...listTreeFiles(join(root, "out", "page-export"), undefined, true),
    ],
    getRequiredOutputFiles: () => [
      ...emittedTscOutputs(sourceRoot, getTscInputs()),
      ...getRuntimeSupportFiles().map((entry) => entry.output),
      join(root, "out", "preload", "index.js"),
      join(root, "out", "preload", "index.js.map"),
      join(root, "out", "page-export", "runtime.js"),
      join(root, "out", "page-export", "runtime.js.map"),
      join(root, "out", "page-export", "styles.css"),
    ],
  };
}

/**
 * @param {string} root
 * @param {string} outputDir
 * @param {{
 *   additionalInputFiles?: string[];
 *   cacheFile?: string;
 *   cacheKey?: string;
 *   excludedOutputDirectories?: string[];
 *   runtimeModulesOnly?: boolean;
 *   reuseFileDigests?: boolean;
 * }} [options]
 * @returns {CachedBuildStep}
 */
function createRuntimeAssetsCacheStep(root, outputDir, options = {}) {
  const sourceDir = join(root, "src", "main", "runtime");
  const fontMatchingBundleDir =
    resolveDefaultFontMatchingRuntimeBundleDir(root);
  const sourceFiles = () =>
    listTreeFiles(
      sourceDir,
      (sourcePath) =>
        !isDevelopmentRuntimePath(relative(sourceDir, sourcePath)),
      false,
      (directory) =>
        !isDevelopmentRuntimePath(relative(sourceDir, directory), true),
    );
  const fontMatchingBundleFiles = () =>
    options.runtimeModulesOnly
      ? []
      : listTreeFiles(fontMatchingBundleDir, undefined, true);
  const excludedOutputDirectories = (
    options.excludedOutputDirectories ?? []
  ).map((directory) => resolve(directory));
  for (const directory of excludedOutputDirectories) {
    if (
      resolve(directory) === resolve(outputDir) ||
      !isSameOrDescendant(outputDir, directory)
    ) {
      throw new Error(
        `Excluded cached output must be below the output directory: ${directory}`,
      );
    }
  }
  return {
    root,
    cacheFile:
      options.cacheFile ??
      join(root, ".tmp", "dev-build-cache", "runtime-assets.json"),
    cacheKey: options.cacheKey ?? "runtime-assets",
    fingerprintSalt: platformFingerprintSalt(),
    reuseFileDigests: options.reuseFileDigests,
    getInputFiles: () => [
      join(root, "scripts", "prepare-runtime.cjs"),
      join(root, "scripts", "runtime-asset-publication.cjs"),
      ...(options.runtimeModulesOnly ? [] : rasterCoreInputs(root)),
      join(root, "scripts", "dev-build-cache.cjs"),
      join(root, "scripts", "dev-file-digests.cjs"),
      ...(options.additionalInputFiles ?? []),
      ...sourceFiles(),
      ...fontMatchingBundleFiles(),
    ],
    getOutputFiles: () =>
      listTreeFiles(outputDir, undefined, true).filter((filePath) =>
        excludedOutputDirectories.every(
          (directory) => !isSameOrDescendant(directory, filePath),
        ),
      ),
    getRequiredOutputFiles: () => [
      ...sourceFiles().map((sourcePath) =>
        join(outputDir, relative(sourceDir, sourcePath)),
      ),
      ...fontMatchingBundleFiles().map((sourcePath) =>
        join(
          outputDir,
          FONT_MATCHING_BUNDLE_DIRECTORY,
          relative(fontMatchingBundleDir, sourcePath),
        ),
      ),
    ],
  };
}

/**
 * Cache the production renderer as one owned output tree. The source font
 * assets are part of the exact input/output fingerprints, so a cache hit still
 * proves that the packageable font bytes are present and unchanged.
 *
 * @param {string} root
 * @returns {CachedBuildStep}
 */
function createRendererBundleCacheStep(root) {
  const rendererSource = join(root, "src", "renderer");
  const sharedSource = join(root, "src", "shared");
  const fontSource = join(rendererSource, "src", "assets", "fonts");
  const outputDirectory = join(root, "out", "renderer");
  return {
    root,
    cacheFile: join(root, ".tmp", "check-cache", "build", "renderer.json"),
    cacheKey: "production-renderer",
    fingerprintSalt: platformFingerprintSalt(),
    getInputFiles: () => [
      join(root, "scripts", "build.cjs"),
      __filename,
      join(root, "vite.renderer.config.ts"),
      join(root, "package.json"),
      join(root, "package-lock.json"),
      packageManifest(root, "vite"),
      packageManifest(root, "@vitejs/plugin-react"),
      packageManifest(root, "react"),
      packageManifest(root, "react-dom"),
      ...listTreeFiles(rendererSource),
      ...listTreeFiles(sharedSource),
    ],
    getOutputFiles: () => listTreeFiles(outputDirectory, undefined, true),
    getRequiredOutputFiles: () => [
      join(outputDirectory, "index.html"),
      ...listTreeFiles(fontSource).map((sourcePath) =>
        join(
          outputDirectory,
          "assets",
          "fonts",
          relative(fontSource, sourcePath),
        ),
      ),
    ],
  };
}

/**
 * @param {string} root
 * @param {string} outputDir
 * @returns {CachedBuildStep}
 */
function createOnnxRuntimeCacheStep(root, outputDir) {
  const target = resolveTargetRuntime({ root });
  const nodePackageRoot = join(root, "node_modules", "onnxruntime-node");
  const commonCjsRoot = join(
    root,
    "node_modules",
    "onnxruntime-common",
    "dist",
    "cjs",
  );
  const nodeDistFiles = listTreeFiles(
    join(nodePackageRoot, "dist"),
    (filePath) => filePath.endsWith(".js"),
  );
  const commonFiles = listTreeFiles(
    commonCjsRoot,
    (filePath) =>
      filePath.endsWith(".js") || basename(filePath) === "package.json",
  );
  const binaryFiles = listTreeFiles(target.binarySource);
  const onnxOutput = join(outputDir, "o");
  return {
    root,
    cacheFile: join(root, ".tmp", "check-cache", "build", "onnx-runtime.json"),
    cacheKey: "production-onnx-runtime",
    fingerprintSalt: `${platformFingerprintSalt()}/target-${target.platform}-${target.arch}`,
    getInputFiles: () => [
      join(root, "scripts", "build.cjs"),
      join(root, "scripts", "dev-build-cache.cjs"),
      join(root, "scripts", "stage-onnxruntime-node.cjs"),
      join(root, "package-lock.json"),
      join(nodePackageRoot, "package.json"),
      ...nodeDistFiles,
      ...commonFiles,
      ...binaryFiles,
    ],
    getOutputFiles: () => listTreeFiles(onnxOutput, undefined, true),
    getRequiredOutputFiles: () => [
      join(onnxOutput, "package.json"),
      ...nodeDistFiles.map((sourcePath) =>
        join(onnxOutput, basename(sourcePath)),
      ),
      ...commonFiles.map((sourcePath) =>
        join(onnxOutput, "c", relative(commonCjsRoot, sourcePath)),
      ),
      ...binaryFiles.map((sourcePath) =>
        join(onnxOutput, "b", relative(target.binarySource, sourcePath)),
      ),
    ],
  };
}

/**
 * @param {string} directory
 * @param {(filePath: string) => boolean} [include]
 * @param {boolean} [allowMissing]
 * @param {(directory: string) => boolean} [includeDirectory]
 * @returns {string[]}
 */
function listTreeFiles(
  directory,
  include,
  allowMissing = false,
  includeDirectory = () => true,
) {
  if (!existsSync(directory)) {
    if (allowMissing) return [];
    throw new Error(`Cached input directory is missing: ${directory}`);
  }
  const metadata = lstatSync(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`Cached tree must be a real directory: ${directory}`);
  }

  /** @type {string[]} */
  const files = [];
  visitDirectory(directory, include, files, includeDirectory);
  return files.sort(comparePaths);
}

/**
 * @param {string} directory
 * @param {((filePath: string) => boolean) | undefined} include
 * @param {string[]} files
 * @param {(directory: string) => boolean} includeDirectory
 */
function visitDirectory(directory, include, files, includeDirectory) {
  const entries = readdirSync(directory, { withFileTypes: true }).sort(
    (left, right) => comparePaths(left.name, right.name),
  );
  for (const entry of entries) {
    const entryPath = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(
        `Symbolic links are not supported in cached trees: ${entryPath}`,
      );
    }
    if (entry.isDirectory()) {
      if (includeDirectory(entryPath))
        visitDirectory(entryPath, include, files, includeDirectory);
      continue;
    }
    if (entry.isFile() && (!include || include(entryPath))) {
      files.push(entryPath);
    }
  }
}

/**
 * @param {string} root
 * @param {string[]} filePaths
 * @param {string} salt
 * @param {string} [digestCacheFile]
 */
function fingerprintFiles(root, filePaths, salt, digestCacheFile) {
  const resolvedFiles = [
    ...new Set(filePaths.map((filePath) => resolve(filePath))),
  ]
    .map((filePath) => ({
      filePath,
      relativePath: toRelativePath(root, filePath),
    }))
    .sort((left, right) => comparePaths(left.relativePath, right.relativePath));
  const digester = createFileDigester(digestCacheFile);
  const hash = createHash("sha256");
  hash.update(`manga-dev-build-cache:${CACHE_SCHEMA_VERSION}\0${salt}\0`);
  for (const { filePath, relativePath } of resolvedFiles) {
    const content = digester.digest(filePath);
    hash.update(relativePath);
    hash.update("\0");
    hash.update(String(content.bytes));
    hash.update("\0");
    hash.update(content.sha256);
    hash.update("\0");
  }
  digester.save();
  return hash.digest("hex");
}

/**
 * @param {string} sourceRoot
 * @param {string[]} inputFiles
 */
function emittedTscOutputs(sourceRoot, inputFiles) {
  return inputFiles.flatMap((filePath) => {
    if (filePath.endsWith(".d.ts")) return [];
    if (filePath.endsWith(".json")) {
      return [join(dirname(sourceRoot), "out", relative(sourceRoot, filePath))];
    }
    if (filePath.endsWith(".ts")) {
      const outputBase = join(
        dirname(sourceRoot),
        "out",
        relative(sourceRoot, filePath).slice(0, -".ts".length),
      );
      return [`${outputBase}.js`, `${outputBase}.js.map`];
    }
    return [];
  });
}

/** @param {string} filePath */
function isTscInputFile(filePath) {
  return filePath.endsWith(".ts") || filePath.endsWith(".json");
}

/** @param {string} filePath */
function isBrowserSourceInputFile(filePath) {
  return /\.(?:css|json|ts|tsx)$/.test(filePath);
}

/** @param {string[]} filePaths */
function findMissingFile(filePaths) {
  return filePaths.find((filePath) => {
    if (!existsSync(filePath)) return true;
    const metadata = lstatSync(filePath);
    return !metadata.isFile() || metadata.isSymbolicLink();
  });
}

/**
 * @param {string} cacheFile
 * @param {string} cacheKey
 * @returns {{ status: "valid"; record: CacheRecord } | { status: "invalid"; reason: string }}
 */
function readCacheRecord(cacheFile, cacheKey) {
  if (!existsSync(cacheFile)) {
    return { status: "invalid", reason: "no successful cache record" };
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      reason: `cache record is unreadable: ${message}`,
    };
  }
  if (!isCacheRecord(parsed) || parsed.cacheKey !== cacheKey) {
    return { status: "invalid", reason: "cache record format changed" };
  }
  return { status: "valid", record: parsed };
}

/** @param {unknown} value */
function isCacheRecord(value) {
  if (typeof value !== "object" || value === null) return false;
  const record = /** @type {Partial<CacheRecord>} */ (value);
  return (
    record.schemaVersion === CACHE_SCHEMA_VERSION &&
    typeof record.cacheKey === "string" &&
    typeof record.inputFingerprint === "string" &&
    typeof record.outputFingerprint === "string"
  );
}

/**
 * @param {string} cacheFile
 * @param {CacheRecord} record
 */
function writeCacheRecord(cacheFile, record) {
  mkdirSync(dirname(cacheFile), { recursive: true });
  const temporaryFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporaryFile, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  renameSync(temporaryFile, cacheFile);
}

/**
 * @param {string} root
 * @param {string} filePath
 */
function toRelativePath(root, filePath) {
  const relativePath = relative(resolve(root), resolve(filePath));
  if (
    !relativePath ||
    relativePath.startsWith("..") ||
    isAbsolute(relativePath)
  ) {
    throw new Error(
      `Cached path must stay within the project root: ${filePath}`,
    );
  }
  return relativePath.replaceAll("\\", "/");
}

function platformFingerprintSalt() {
  return `${process.platform}/${process.arch}/node-${process.versions.node}`;
}

/** @param {string} root @param {string} packageName */
function packageManifest(root, packageName) {
  return join(root, "node_modules", ...packageName.split("/"), "package.json");
}

/** @param {string} parent @param {string} candidate */
function isSameOrDescendant(parent, candidate) {
  const relativePath = relative(resolve(parent), resolve(candidate));
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  );
}

/** @param {string} left @param {string} right */
function comparePaths(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

module.exports = {
  createElectronCompileCacheStep,
  createOnnxRuntimeCacheStep,
  createRendererBundleCacheStep,
  createRuntimeAssetsCacheStep,
  listTreeFiles,
  planCachedBuildStep,
  runCachedBuildStep,
};
