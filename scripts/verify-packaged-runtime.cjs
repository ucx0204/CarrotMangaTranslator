const { deepStrictEqual } = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, join, relative, resolve, sep } = require("node:path");
const {
  WINDOWS_EXECUTABLE_FILENAME,
  assertFastZipPayload,
} = require("./installer-zip-safety.cjs");

const root = join(__dirname, "..");
const unpackedDir = process.argv[2]
  ? resolve(process.argv[2])
  : join(root, "dist", "win-unpacked");
const resourcesDir = join(unpackedDir, "resources");
const rasterFiles = ["carrot_raster.dll"];
for (const rasterFile of rasterFiles)
  deepStrictEqual(
    readFileSync(join(resourcesDir, "app-runtime", rasterFile)),
    readFileSync(join(root, "out", "app-runtime", rasterFile)),
    "Installed raster runtime differs from the tested desktop build",
  );
require("./prepare-seven-zip.cjs").verifySevenZip(resourcesDir);
const asarUnpackedNodeModules = join(
  resourcesDir,
  "app.asar.unpacked",
  "node_modules",
);
const forbiddenPackagedFontRuntimeDirs = [
  join(resourcesDir, "app-runtime", "font-matching"),
  join(resourcesDir, "app-runtime", "font-matching-crossscript-proxy"),
];
const appExecutable = join(unpackedDir, WINDOWS_EXECUTABLE_FILENAME);
const onnxSmokeScript = join(__dirname, "smoke-packaged-onnx-runtime.cjs");
const onnxNodeSmokeScript = join(
  __dirname,
  "smoke-packaged-onnx-node-runtime.cjs",
);
const imageSmokeScript = join(__dirname, "smoke-packaged-image-runtime.cjs");
const imageRuntimePath = join(
  resourcesDir,
  "app-runtime",
  "simple-page-translate.cjs",
);
const ffmpegPath = join(resourcesDir, "tools", "ffmpeg", "ffmpeg.exe");
const importSourceRunnerPath = join(
  resourcesDir,
  "tools",
  "mgt-import-source-runner",
  "mgt-import-source-runner.exe",
);
const forbiddenFluxCpuRunnerPaths = [
  join(resourcesDir, "tools", "mgt-flux-klein-cpu"),
  join(resourcesDir, "tools", "mgt-flux-klein-cpu-r1"),
];
const onnxRuntimeEntryPath = join(
  resourcesDir,
  "app.asar",
  "node_modules",
  "onnxruntime-web",
  "dist",
  "ort.node.min.js",
);
const onnxNodeRuntimeEntryPath = join(resourcesDir, "o", "index.js");
const packagedNativeOrtModule = join(
  resourcesDir,
  "app.asar",
  "out",
  "main",
  "runtimeSupport",
  "nativeOnnxRuntime.js",
);
const packagedFontCrossScriptProxyModule = join(
  resourcesDir,
  "app.asar",
  "out",
  "main",
  "pipeline",
  "fontMatchingCrossScriptProxyRuntime.js",
);
const PACKAGED_MAIN_RUNTIME_SMOKE_TOKEN =
  "--mgt-packaged-main-runtime-smoke=module-graph-v1";
const PACKAGED_MAIN_RUNTIME_SMOKE_MARKER = "packaged-main-runtime-smoke.json";
const onnxNodeResourceRoot = join(resourcesDir, "o");
const onnxNodeResourceBinDir = join(onnxNodeResourceRoot, "b");
const onnxNodeStagedRoot = join(root, "out", "app-runtime", "o");
// onnxruntime-node 1.31.1 ships these four binaries for Windows x64.
const expectedOnnxNodeBinaries = [
  "DirectML.dll",
  "dxcompiler.dll",
  "onnxruntime.dll",
  "onnxruntime_binding.node",
];
const onnxWasmModulePath = join(
  resourcesDir,
  "app-runtime",
  "onnxruntime-web",
  "1.31.1",
  "ort-wasm-simd-threaded.mjs",
);
const onnxWasmBinaryPath = join(
  resourcesDir,
  "app-runtime",
  "onnxruntime-web",
  "1.31.1",
  "ort-wasm-simd-threaded.wasm",
);
const onnxWasmBinaryFixturePath = join(
  root,
  "node_modules",
  "onnxruntime-web",
  "dist",
  "ort-wasm-simd-threaded.wasm",
);
// Must match ONNXRUNTIME_WEB_WASM_BINARY_BYTES in bubbleLayout/constants.ts.
const expectedOnnxWasmBinaryBytes = 14_848_852;
const allowedElectronLocales = new Set([
  "en-GB.pak",
  "en-US.pak",
  "ja.pak",
  "ko.pak",
  "zh-CN.pak",
  "zh-TW.pak",
]);
// The clean v1.7.0 thin payload was 217 files after development-only runtime
// artifacts were omitted. v1.10.1 intentionally adds runtime integrity
// manifests and hash-complete dependency locks. Every font runtime asset is
// now external; explicit checks below reject either font runtime directory in
// the packaged payload. The runtime hardening pass adds the shared retry scheduler and the
// pinned BeeLlama archive policy as two small production modules. The
// production cleanup then adds the semantic-OCR geometry leaf and the sealed
// download-contract leaf. KoharuLayout adds one short-path native ORT runtime,
// and managed Python adds one shared pip-isolation leaf plus the explicit
// main-process copy that consumes it before app-runtime is available. Glossary
// omission adds one model-prompt runtime leaf. Fixed-block recovery adds the
// partial-response parser and bounded repair loop as two production runtime
// leaves. Gemma speed routing and MTP fitting add three model leaves plus one
// transport calibration flow. HayaiOCR and reviewed sound-effect translation
// add the detector, engine contract, four pinned environment locks, isolated
// import/path helpers, shell argument parser, and sound-effect request contract.
// Provider-compatible structured responses add the shared Responses and
// structured-completion transport leaves. C23 adds its 13 pinned algorithm
// scripts, and API request pacing adds one transport leaf. v2.6.3 adds
// font-chapter-c18/hayai-pool.py for the reusable CPU OCR pool. Keep the
// resulting thin payload ceiling exact so unrelated growth fails closed.
// CLI runtimes are downloaded from pinned official assets on first use.
// Remove their former 49-file / 615 MiB allowance from the payload ceiling.
// In-app NSIS updates restore the single required resources/elevate.exe helper.
// Local Gemma streaming adds resources/app-runtime/transport/gemma-chat-stream.cjs.
// Qwen ships its crop worker, 43 drawing-restoration modules, the native
// session and its small FFI binding. Weights and accelerators are on demand.
// Includes the sparse layout manifest, CUDA worker and persistent print worker.
// Hayai ships its Intel XPU lock and shared CUDA library discovery module.
// NSIS adds two verified updater files to the unpacked app.
// ORT 1.31.1 adds two LoRA adapter modules and drops its own dxil.dll.
// Qwen portable extraction adds the verified 7zr executable and its notice.
const MAX_PACKAGED_FILES = 384;
const MAX_PACKAGED_BYTES = 1080 * 1024 * 1024;

for (const name of ["c", "claude"]) {
  if (existsSync(join(resourcesDir, name)))
    throw new Error("CLI runtimes must be downloaded on demand: " + name);
}
if (existsSync(asarUnpackedNodeModules)) {
  throw new Error(
    `Unexpected unpacked node_modules payload: ${asarUnpackedNodeModules}`,
  );
}
for (const fontRuntimeDir of forbiddenPackagedFontRuntimeDirs) {
  if (existsSync(fontRuntimeDir)) {
    throw new Error(
      `Font matching runtime must not be packaged: ${fontRuntimeDir}`,
    );
  }
}
assertPackagedOnnxNodeInventory();
const intelOcrLock = "ocr/requirements-hayai-xpu-win.lock";
if (
  !readFileSync(join(resourcesDir, "app-runtime", intelOcrLock)).equals(
    readFileSync(join(root, "src", "main", "runtime", intelOcrLock)),
  )
)
  throw new Error("Packaged Hayai XPU dependency lock differs from its source");
const runtimeSourceDir = join(root, "src", "main", "runtime");
const qwenWorkers = readdirSync(runtimeSourceDir).filter((file) =>
  /^qwen[-_].*\.py$/u.test(file),
);
if (qwenWorkers.length !== 45) throw new Error("Qwen worker inventory changed");
for (const file of [
  ...qwenWorkers,
  "hayai-bboxes.py",
  "runtime-integrity-manifest.json",
  "qwen-native-session.cjs",
  "koharu-layout-cuda.py",
  "koharu-sparse-model.json",
  "ocr/cuda-library-runtime.cjs",
]) {
  const packaged = readFileSync(join(resourcesDir, "app-runtime", file));
  if (!packaged.equals(readFileSync(join(runtimeSourceDir, file)))) {
    throw new Error(`Packaged runtime file differs from its source: ${file}`);
  }
}
if (
  !readFileSync(join(resourcesDir, "app-runtime", "koffi.node")).equals(
    readFileSync(
      join(
        root,
        "node_modules",
        "@koromix",
        "koffi-win32-x64",
        "win32_x64",
        "koffi.node",
      ),
    ),
  )
)
  throw new Error(
    "Packaged Qwen native binding differs from the Windows x64 dependency",
  );
for (const forbiddenFluxCpuRunnerPath of forbiddenFluxCpuRunnerPaths) {
  if (existsSync(forbiddenFluxCpuRunnerPath)) {
    throw new Error(
      `Flux CPU-only runner must remain an external runtime asset: ${forbiddenFluxCpuRunnerPath}`,
    );
  }
}
if (!existsSync(appExecutable)) {
  throw new Error(`Packaged Electron executable is missing: ${appExecutable}`);
}
if (!existsSync(importSourceRunnerPath)) {
  throw new Error(
    `Packaged import source runner is missing: ${importSourceRunnerPath}`,
  );
}
if (!existsSync(onnxWasmModulePath)) {
  throw new Error(
    `Packaged ONNX module glue is missing: ${onnxWasmModulePath}`,
  );
}
if (!existsSync(onnxWasmBinaryPath)) {
  throw new Error(
    `Packaged ONNX WASM binary is missing: ${onnxWasmBinaryPath}. Font matching pixel inference cannot load without it.`,
  );
}
const packagedOnnxWasmBinaryBytes = statSync(onnxWasmBinaryPath).size;
if (packagedOnnxWasmBinaryBytes !== expectedOnnxWasmBinaryBytes) {
  throw new Error(
    `Packaged ONNX WASM binary size mismatch: ${packagedOnnxWasmBinaryBytes} bytes (expected ${expectedOnnxWasmBinaryBytes}).`,
  );
}
if (!existsSync(onnxWasmBinaryFixturePath)) {
  throw new Error(
    `ONNX smoke WASM fixture is missing: ${onnxWasmBinaryFixturePath}`,
  );
}
const zipSafety = assertFastZipPayload(unpackedDir);
const packagedElectronLocales = new Set(
  readdirSync(join(unpackedDir, "locales")),
);
for (const localeFile of allowedElectronLocales) {
  if (!packagedElectronLocales.has(localeFile)) {
    throw new Error(`Required Electron locale was not packaged: ${localeFile}`);
  }
}
for (const localeFile of packagedElectronLocales) {
  if (!allowedElectronLocales.has(localeFile)) {
    throw new Error(`Unexpected Electron locale was packaged: ${localeFile}`);
  }
}

const onnxResult = spawnSync(
  appExecutable,
  [
    onnxSmokeScript,
    onnxRuntimeEntryPath,
    onnxWasmModulePath,
    onnxWasmBinaryFixturePath,
  ],
  {
    encoding: "utf8",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    },
    timeout: 30_000,
    windowsHide: true,
  },
);
assertSmokeSucceeded(onnxResult, "Packaged ONNX runtime");
const onnxNodeResult = spawnSync(
  appExecutable,
  [
    onnxNodeSmokeScript,
    onnxNodeRuntimeEntryPath,
    packagedNativeOrtModule,
    packagedFontCrossScriptProxyModule,
  ],
  {
    encoding: "utf8",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    },
    timeout: 30_000,
    windowsHide: true,
  },
);
assertSmokeSucceeded(onnxNodeResult, "Packaged native ONNX runtime");
const maskWorkerSmoke = spawnSync(
  appExecutable,
  [
    "-e",
    `const { Worker } = require("node:worker_threads");
  const worker = new Worker(process.argv[1], { workerData: {
    kind: "pattern-page-mask", options: { page: {blocks:[],width:2,height:2}, width:2, height:2, bitmap:Buffer.alloc(16,255), mode:"flux-region", conditionOnTypography:true }
  }});
  worker.once("message", value => {
    if(value.pageMask.length !== 4 || value.blocksErased !== 0) throw Error("Invalid mask worker response");
    console.log("packaged-pattern-mask-worker-ok");
  });`,
    join(
      resourcesDir,
      "app.asar",
      "out",
      "main",
      "inpainting",
      "patternMaskWorker.js",
    ),
  ],
  {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 30_000,
    windowsHide: true,
  },
);
assertSmokeSucceeded(maskWorkerSmoke, "Packaged original erasure mask worker");
if (!maskWorkerSmoke.stdout.includes("packaged-pattern-mask-worker-ok"))
  throw Error("Mask worker exited before returning its result");
const mainRuntimeSmokeMessage = runPackagedMainRuntimeSmoke();
const imageResult = spawnSync(
  appExecutable,
  [imageSmokeScript, imageRuntimePath, ffmpegPath],
  {
    encoding: "utf8",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    },
    timeout: 60_000,
    windowsHide: true,
  },
);
assertSmokeSucceeded(imageResult, "Packaged WebP runtime");
const importRunnerResult = spawnSync(importSourceRunnerPath, ["capabilities"], {
  encoding: "utf8",
  timeout: 30_000,
  windowsHide: true,
});
assertSmokeSucceeded(importRunnerResult, "Packaged PDF/RAR import runtime");
const importCapabilities = JSON.parse(importRunnerResult.stdout);
if (
  importCapabilities.version !== 1 ||
  JSON.stringify(importCapabilities.formats) !==
    JSON.stringify(["pdf", "rar", "cbr"])
) {
  throw new Error("Packaged PDF/RAR import capabilities are invalid");
}

const packageStats = countFiles(unpackedDir);
const editorialRuntime = verifyEditorialRuntimeFiles();
const hayaiInference = verifyHayaiInferenceModule();
// Count the byte-verified inference and Rust image modules separately.
// Both still count toward the original size limit.
const fileBudget =
  MAX_PACKAGED_FILES +
  verifyNsisUpdaterFiles() +
  editorialRuntime.files +
  hayaiInference.files +
  rasterFiles.length;
const byteBudget = MAX_PACKAGED_BYTES + editorialRuntime.bytes;
if (packageStats.files > fileBudget) {
  throw new Error(
    `Packaged file-count budget exceeded: ${packageStats.files} > ${fileBudget}`,
  );
}
if (packageStats.bytes > byteBudget) {
  throw new Error(
    `Packaged size budget exceeded: ${(
      packageStats.bytes /
      1024 /
      1024
    ).toFixed(1)} MiB > ${(byteBudget / 1024 / 1024).toFixed(1)} MiB`,
  );
}
console.log(onnxResult.stdout.trim());
console.log(onnxNodeResult.stdout.trim());
console.log(mainRuntimeSmokeMessage);
console.log(imageResult.stdout.trim());
console.log(importRunnerResult.stdout.trim());
console.log(
  `[package] ${packageStats.files} files, ${(
    packageStats.bytes /
    1024 /
    1024
  ).toFixed(1)} MiB unpacked`,
);
console.log(
  `[installer] ${zipSafety.entries} ASCII payload entries, longest relative path ${zipSafety.maxRelativePathLength} chars`,
);

function verifyHayaiInferenceModule() {
  const directory = join(resourcesDir, "app-runtime", "ocr");
  const modules = readdirSync(directory).filter((file) => file.endsWith(".py"));
  deepStrictEqual(
    modules,
    ["hayai_supernova.py"],
    "Unexpected packaged OCR modules",
  );
  const source = readFileSync(join(runtimeSourceDir, "ocr", modules[0]));
  const packaged = readFileSync(join(directory, modules[0]));
  if (!source.length || source.length > 32 * 1024 || !packaged.equals(source)) {
    throw new Error(
      "Packaged Hayai inference module is empty, oversized or differs from its source",
    );
  }
  const digest = createHash("sha256").update(packaged).digest("hex");
  console.log(
    `[package] ${modules[0]} ${packaged.length} bytes sha256 ${digest}`,
  );
  return { files: modules.length };
}

function verifyEditorialRuntimeFiles() {
  const { win } = require("../electron-builder.config.cjs");
  const workers = "font-editorial-worker";
  const destinations = new Set(["font-editorial/v9-r2", "f9", workers]);
  let files = 0;
  let bytes = 0;
  let hasRasterWorker = false;
  for (const { from, to, filter } of win.extraResources) {
    if (!to || !destinations.has(to)) continue;
    if (!from || !Array.isArray(filter))
      throw new Error(`Missing explicit editorial runtime inputs for ${to}`);
    const destination = join(resourcesDir, to);
    deepStrictEqual(
      collectRelativeFiles(destination),
      [...filter].sort(),
      `Unexpected packaged editorial runtime inventory in ${to}`,
    );
    for (const name of filter) {
      const packaged = readFileSync(join(destination, name));
      if (!packaged.equals(readFileSync(resolve(root, from, name)))) {
        throw new Error(
          `Packaged editorial runtime differs from its source: ${to}/${name}`,
        );
      }
      if (name.startsWith("model/")) continue;
      if (to === workers && !name.endsWith(".py")) continue;
      if (to === workers && name === "editorial_raster.py")
        hasRasterWorker = true;
      files++;
      bytes += packaged.length;
    }
  }
  // R31 includes 36 interpreter/manifest files, 309 dependencies and 32
  // workers including the Rust raster binding. Model weights stay in the app budget.
  if (files && !hasRasterWorker) throw new Error("Missing editorial_raster.py");
  if (files > 377 || bytes > 248 * 1024 * 1024)
    throw new Error(
      `Editorial runtime budget exceeded: ${files} files, ${bytes} bytes`,
    );
  return { files, bytes };
}

function verifyNsisUpdaterFiles() {
  const configPath = join(resourcesDir, "app-update.yml");
  const helperPath = join(resourcesDir, "elevate.exe");
  const actual = require("yaml").parse(readFileSync(configPath, "utf8"));
  const [expected] = require("../electron-builder.config.cjs").publish;
  deepStrictEqual(
    actual,
    {
      ...expected,
      updaterCacheDirName: `${require("../package.json").name}-updater`,
    },
    "Packaged Windows updater feed differs from the release configuration",
  );
  // elevate.exe from electron-builder's pinned NSIS 3.0.4.1 bundle.
  const helperHash = createHash("sha256")
    .update(readFileSync(helperPath))
    .digest("hex");
  if (
    helperHash !==
    "9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37"
  )
    throw new Error("Unexpected Windows updater elevation helper");
  return 2;
}

/**
 * @param {string} directory
 * @returns {{ files: number; bytes: number }}
 */
function countFiles(directory) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      const child = countFiles(entryPath);
      files += child.files;
      bytes += child.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += statSync(entryPath).size;
    }
  }
  return { files, bytes };
}

function assertPackagedOnnxNodeInventory() {
  if (!existsSync(onnxNodeResourceBinDir)) {
    throw new Error(
      `Packaged onnxruntime-node binaries are missing: ${onnxNodeResourceBinDir}`,
    );
  }
  if (!existsSync(onnxNodeStagedRoot)) {
    throw new Error(
      `Staged onnxruntime-node is missing: ${onnxNodeStagedRoot}`,
    );
  }
  const expectedFiles = collectRelativeFiles(onnxNodeStagedRoot);
  const packagedFiles = collectRelativeFiles(onnxNodeResourceRoot);
  for (const name of ["lora-adapter.js", "lora-adapter-impl.js"]) {
    if (!existsSync(join(onnxNodeResourceRoot, "c", name))) {
      throw new Error(`Packaged onnxruntime-common module is missing: ${name}`);
    }
  }
  if (JSON.stringify(packagedFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error(
      `Unexpected packaged onnxruntime-node inventory: ${packagedFiles.join(", ")}`,
    );
  }
  for (const relativePath of expectedFiles) {
    const packaged = join(onnxNodeResourceRoot, relativePath);
    const fixture = join(onnxNodeStagedRoot, relativePath);
    if (!existsSync(packaged) || !existsSync(fixture)) {
      throw new Error(`onnxruntime-node resource is missing: ${relativePath}`);
    }
    if (statSync(packaged).size !== statSync(fixture).size) {
      throw new Error(
        `onnxruntime-node resource size drifted: ${relativePath}`,
      );
    }
  }
  const binaryFiles = collectRelativeFiles(onnxNodeResourceBinDir).map((path) =>
    basename(path),
  );
  if (
    JSON.stringify(binaryFiles) !==
    JSON.stringify([...expectedOnnxNodeBinaries].sort())
  ) {
    throw new Error(
      `Unexpected onnxruntime-node binary inventory: ${binaryFiles.join(", ")}`,
    );
  }
}

function runPackagedMainRuntimeSmoke() {
  const smokeRoot = mkdtempSync(
    join(tmpdir(), "mgt-packaged-main-runtime-smoke-"),
  );
  const markerPath = join(smokeRoot, PACKAGED_MAIN_RUNTIME_SMOKE_MARKER);
  try {
    const result = spawnSync(
      appExecutable,
      [PACKAGED_MAIN_RUNTIME_SMOKE_TOKEN, "--disable-gpu"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          MANGA_TRANSLATOR_DATA_ROOT: smokeRoot,
          MGT_PACKAGED_MAIN_RUNTIME_SMOKE_MARKER: markerPath,
        },
        timeout: 30_000,
        windowsHide: true,
      },
    );
    assertSmokeSucceeded(result, "Packaged Electron main runtime");
    if (!existsSync(markerPath)) {
      throw new Error(
        `Packaged Electron main runtime smoke marker is missing: ${markerPath}`,
      );
    }
    const marker = JSON.parse(readFileSync(markerPath, "utf8"));
    const valid = [
      marker?.ok === true,
      marker?.stage === "main-module-graph-loaded",
      marker?.platform === "win32",
      marker?.arch === "x64",
      marker?.packaged === true,
    ].every(Boolean);
    if (!valid) {
      throw new Error(
        `Invalid packaged Electron main runtime marker: ${JSON.stringify(marker)}`,
      );
    }
    return "[package-smoke] Electron main module graph loaded";
  } finally {
    rmSync(smokeRoot, { recursive: true, force: true });
  }
}

/**
 * @param {string} directory
 * @returns {string[]}
 */
function collectRelativeFiles(directory) {
  /** @type {string[]} */
  const files = [];
  /** @param {string} current */
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile()) {
        files.push(relative(directory, entryPath).split(sep).join("/"));
      }
    }
  };
  visit(directory);
  return files.sort();
}

/**
 * @param {import("node:child_process").SpawnSyncReturns<string>} result
 * @param {string} label
 */
function assertSmokeSucceeded(result, label) {
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      [
        `${label} smoke failed with exit code ${result.status}.`,
        result.stdout,
        result.stderr,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
}
