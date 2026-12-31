const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { copyFile, writeFile } = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const asar = require("@electron/asar");
const {
  isForbiddenRepositoryPath,
  isPackagedAppPath,
} = require("./scripts/private-workspace-policy.cjs");
const {
  WINDOWS_EXECUTABLE_BASENAME,
  assertFastZipPayload,
} = require("./scripts/installer-zip-safety.cjs");

const thinInstaller = process.env.MGT_THIN_INSTALLER === "1";
const bundleFluxNvidiaRunners =
  process.env.MGT_BUNDLE_FLUX_NVIDIA_RUNNERS === "1";
const isMacBuild =
  process.platform === "darwin" || process.env.MGT_TARGET_PLATFORM === "darwin";
const requestedBuildChannel = String(
  process.env.MANGA_TRANSLATOR_BUILD_CHANNEL ||
    process.env.MGT_RELEASE_CHANNEL ||
    "",
).trim();
const macBuildChannel =
  requestedBuildChannel === "stable" ? "stable" : "mac-alpha";
const macArtifactName =
  macBuildChannel === "stable"
    ? "CarrotMangaTranslator-${version}-macOS-arm64.${ext}"
    : "CarrotMangaTranslator-${version}-macOS-arm64-alpha.${ext}";
// APFS stores Korean filenames in a decomposed Unicode form. Electron 43
// compares launched Helper paths byte-for-byte against paths derived from
// CFBundleName, so a Korean macOS product name makes the comparison fail and
// aborts before app.whenReady(). Keep bundle/helper names ASCII on macOS while
// preserving the user-facing Korean display name below.
const productName = isMacBuild ? "CarrotMangaTranslator" : "당근망가번역기";
const macDeveloperSigning = process.env.MGT_MAC_SIGNING_MODE === "developer-id";
const macRuntimeRoot =
  process.env.MGT_MAC_RUNTIME_ROOT || join(__dirname, ".tmp", "mac-runtime");
const stagedMacTools = join(macRuntimeRoot, "tools");
const onnxRuntimeWebVersion = "1.31.1";
const onnxWasmModuleFile = "ort-wasm-simd-threaded.mjs";
const onnxWasmBinaryFile = "ort-wasm-simd-threaded.wasm";
const extraResources = [
  {
    from: "out/app-runtime",
    to: "app-runtime",
    // Font matching models and trust files are all external runtime assets.
    // Development staging still contains complete local bundles, but neither
    // the R33 runtime nor the cross-script proxy may enter an installer.
    filter: [
      "**/*",
      "!o{,/**/*}",
      "!font-matching{,/**/*}",
      "!font-matching-crossscript-proxy{,/**/*}",
    ],
  },
  {
    from: `node_modules/onnxruntime-web/dist/${onnxWasmModuleFile}`,
    to: `app-runtime/onnxruntime-web/${onnxRuntimeWebVersion}/${onnxWasmModuleFile}`,
  },
  // The 13 MiB ort-wasm-simd-threaded.wasm binary must be packaged alongside
  // the .mjs glue. Font matching and the isolated macOS bubble detector both
  // resolve these sealed assets from runtimeRoot on a fresh installation.
  {
    from: `node_modules/onnxruntime-web/dist/${onnxWasmBinaryFile}`,
    to: `app-runtime/onnxruntime-web/${onnxRuntimeWebVersion}/${onnxWasmBinaryFile}`,
  },
  // The normal app.asar.unpacked/node_modules path exceeds this project's
  // NSIS Fast ZIP safety limit. Stage the native runtime under the short `o`
  // resource root and load it explicitly from runtimeSupport/nativeOnnxRuntime.
  {
    from: "out/app-runtime/o",
    to: "o",
    filter: ["**/*"],
  },
];
/** @type {import("electron-builder").FileSet[]} */
const windowsExtraResources = [
  {
    from: "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
    to: "app-runtime/koffi.node",
  },
];
const macExtraResources = [
  {
    from: "node_modules/@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node",
    to: "app-runtime/koffi.node",
  },
];

const editorialEdition = "font-editorial/v9-r2";
const editorialSource = join(
  __dirname,
  "models",
  isMacBuild ? "font-editorial/v9-r2-macos-arm64" : editorialEdition,
);
const editorialManifest = join(editorialSource, "edition.json");
const editorialMode = process.env.MGT_BUNDLE_EDITORIAL_FONT;
const bundleEditorialModels = editorialMode === "1";
if (
  editorialMode !== "0" &&
  (existsSync(editorialManifest) ||
    bundleEditorialModels ||
    editorialMode === "remote")
) {
  const edition = JSON.parse(readFileSync(editorialManifest, "utf8"));
  const names = Object.keys(edition.files);
  const hasNativeLibraries = isMacBuild
    ? names.some((name) =>
        /^site\/onnxruntime\/capi\/onnxruntime_pybind11_state[\w.-]*\.so$/.test(
          name,
        ),
      )
    : edition.files["python/python.exe"] &&
      edition.files["site/blas.bin"] &&
      edition.files["site/blas.bin"] === edition.blas?.sha256;
  if (
    edition.platform !== (isMacBuild ? "darwin" : "win32") ||
    edition.architecture !== (isMacBuild ? "arm64" : "x64") ||
    edition.version !== "v9-r2" ||
    !hasNativeLibraries ||
    !edition.files["model/reletter-manifest.json"] ||
    !edition.files["site/extras.zip"] ||
    !names.every(
      (name) =>
        /^(?:(?:python|model)\/[\w-][\w.-]*|site\/(?:(?:[\w-]+|\.dylibs)\/)*[\w-][\w.-]*)$/.test(
          name,
        ) &&
        /^[0-9a-f]{64}$/.test(edition.files[name]) &&
        existsSync(join(editorialSource, name)),
    )
  ) {
    throw new Error("Invalid editorial font edition inventory.");
  }
  (isMacBuild ? macExtraResources : windowsExtraResources).push(
    {
      from: editorialSource,
      to: editorialEdition,
      filter: [
        "edition.json",
        ...names.filter(
          (name) =>
            name.startsWith("python/") ||
            (bundleEditorialModels && name.startsWith("model/")),
        ),
      ],
    },
    {
      from: join(editorialSource, "site"),
      to: "f9",
      filter: names
        .filter((name) => name.startsWith("site/"))
        .map((name) => name.slice(5)),
    },
    {
      from: "scripts/font-editorial",
      to: "font-editorial-worker",
      filter: [
        "installed_worker.py",
        "app_worker.py",
        "chapter_print_cache.py",
        "printed_series.py",
        "print-sketch.npz",
        "paired_impressions.py",
        "paired-impressions.npz",
        "contrasting_letters.py",
        "contrasting-letters.npz",
        "caption_evidence.py",
        "caption-outlines.npz",
        "explanation_context.py",
        "explanation-layout.npz",
        "explanation-strokes.onnx",
        "ZenKakuGothicNew-Regular.ttf",
        "ZenKakuGothicNew-OFL.txt",
        "short_printed_lines.py",
        "short-printed-lines.npz",
        "chart_headings.py",
        "chart-headings.npz",
        "confirmed_types.py",
        "rehearsed_types.py",
        "series_print_palette.py",
        "reviewed_print.py",
        "representative_chapter.py",
        "match_chapter.py",
        "patches.py",
        "aligned.py",
        "editorial_raster.py",
        "rank.py",
        "imprint.py",
        "inference_options.py",
        "thread_tuning.py",
        "print_sampling.py",
        "print_style.py",
        "sequence_style.py",
        "vision_style.py",
        "series_style.py",
        "palette_style.py",
        "optical_style.py",
        "impression_style.py",
        "reletter_style.py",
      ].filter((name) => bundleEditorialModels || name.endsWith(".py")),
    },
  );
  const printAssets = {
    "series-print-v1.npz":
      "3ab5ab1fb86835a163b22e0931c09155d6a2820e53febb6bde1f9b84c5224181",
    "ppocrv6-print-v1.onnx":
      "91b315c958c9a4dc6b52f44b8d3b3e2cf71ae31c4067fa3b36082da2fa468940",
  };
  const fontAssets = join(__dirname, "models", "font-editorial");
  if (
    bundleEditorialModels &&
    existsSync(join(fontAssets, "series-print-v1.npz"))
  ) {
    for (const [name, sha256] of Object.entries(printAssets)) {
      const from = join(fontAssets, name);
      if (
        createHash("sha256").update(readFileSync(from)).digest("hex") !== sha256
      )
        throw new Error(`Invalid earlier print asset: ${name}`);
      (isMacBuild ? macExtraResources : windowsExtraResources).push({
        from,
        to: `font-editorial/${name}`,
      });
    }
  }
}

if (!thinInstaller && existsSync(join(__dirname, "tools", "python"))) {
  windowsExtraResources.push({
    from: "tools/python",
    to: "tools/python",
    // Exclude regenerable Python bytecode caches. Running tools/python at
    // runtime (OCR/translation) writes __pycache__/*.cpython-3XY.pyc into the
    // source tree; packaging them both bloats the installer and can exceed the
    // NSIS Fast ZIP 79-char path budget (e.g. packaging/__pycache__/…cpython-312
    // .pyc is 85 chars). extraResources does not apply the default __pycache__
    // / .pyc ignores, so they must be excluded explicitly. Python regenerates
    // the caches on first use, matching the pre-existing installed layout.
    // Also exclude the Python packaging toolchain (pip, setuptools, wheel,
    // packaging + dist-info + the setuptools distutils shim). These are package
    // *installers*, not runtime dependencies — OCR/translation uses torch/cv2/
    // numpy, never pip — and their deep site-packages paths (pip/_internal/
    // metadata/importlib/__init__.py is 85 chars) exceed the Fast ZIP 79-char
    // budget. The previously-installed app carried none of these; excluding
    // them reproduces that known-good payload and unblocks the build.
    filter: [
      "**/*",
      "!**/__pycache__/**",
      "!**/*.pyc",
      "!**/*.pyo",
      "!**/site-packages/pip/**",
      "!**/site-packages/pip-*.dist-info/**",
      "!**/site-packages/setuptools/**",
      "!**/site-packages/setuptools-*.dist-info/**",
      "!**/site-packages/pkg_resources/**",
      "!**/site-packages/wheel/**",
      "!**/site-packages/wheel-*.dist-info/**",
      "!**/site-packages/packaging/**",
      "!**/site-packages/packaging-*.dist-info/**",
      "!**/site-packages/_distutils_hack/**",
      "!**/site-packages/distutils-precedence.pth",
      "!**/Scripts/pip*.exe",
      "!**/Scripts/wheel.exe",
    ],
  });
}

windowsExtraResources.push({
  from: "tools/7zip",
  to: "tools/7zip",
  filter: ["7zr.exe", "License.txt"],
});

windowsExtraResources.push({
  from: "tools/ffmpeg",
  to: "tools/ffmpeg",
});

const fluxKleinRunnerPath = join(
  __dirname,
  "tools",
  "mgt-flux-klein",
  "mgt-flux-klein.exe",
);
if (existsSync(fluxKleinRunnerPath)) {
  windowsExtraResources.push({
    from: "tools/mgt-flux-klein",
    to: "tools/mgt-flux-klein",
  });
} else if (
  !isMacBuild &&
  !thinInstaller &&
  process.env.MGT_ALLOW_MISSING_FLUX_RUNNER !== "1"
) {
  throw new Error(
    `Missing ${fluxKleinRunnerPath}. Run node scripts/prepare-flux-klein-runner.cjs before packaging.`,
  );
}

if (bundleFluxNvidiaRunners) {
  for (const computeCap of ["75", "80", "86", "89", "90", "120"]) {
    const runnerDir = `mgt-flux-klein-sm${computeCap}`;
    if (existsSync(join(__dirname, "tools", runnerDir, "mgt-flux-klein.exe"))) {
      windowsExtraResources.push({
        from: `tools/${runnerDir}`,
        to: `tools/${runnerDir}`,
      });
    }
  }
}

const koharuRunnerPath = join(
  __dirname,
  "tools",
  "mgt-koharu-inpaint-runner",
  "mgt-koharu-inpaint-runner.exe",
);
if (existsSync(koharuRunnerPath)) {
  windowsExtraResources.push({
    from: "tools/mgt-koharu-inpaint-runner/mgt-koharu-inpaint-runner.exe",
    to: "tools/mgt-koharu-inpaint-runner/mgt-koharu-inpaint-runner.exe",
  });
}

const importSourceRunnerPath = join(
  __dirname,
  "tools",
  "mgt-import-source-runner",
  "mgt-import-source-runner.exe",
);
if (!isMacBuild) {
  windowsExtraResources.push({
    from: "tools/mgt-import-source-runner/mgt-import-source-runner.exe",
    to: "tools/mgt-import-source-runner/mgt-import-source-runner.exe",
  });
}

if (isMacBuild) {
  macExtraResources.push({
    from: stagedMacTools,
    to: "tools",
  });
}

/**
 * Keep the configuration importable by checks running from a clean checkout.
 * Generated native inputs must still exist before electron-builder starts a
 * real package.
 *
 * @param {import("app-builder-lib").PackContext} context
 */
function verifyBuildRuntimeReady(context) {
  if (!isMacBuild && context.electronPlatformName === "win32") {
    if (!existsSync(join(__dirname, "tools", "ffmpeg", "ffmpeg.exe"))) {
      throw new Error(
        "Missing app-local FFmpeg. Run npm run prepare:ffmpeg before packaging.",
      );
    }
    require("./scripts/prepare-seven-zip.cjs").verifySevenZip(__dirname);
    if (!existsSync(importSourceRunnerPath)) {
      throw new Error(
        `Missing ${importSourceRunnerPath}. Run npm run build:import-source-runner before packaging.`,
      );
    }
    return;
  }
  if (context.electronPlatformName !== "darwin") return;
  if (!existsSync(stagedMacTools)) {
    throw new Error(
      `Missing staged Apple Silicon runtime: ${stagedMacTools}. Run npm run prepare:mac:runtime first.`,
    );
  }
}

/**
 * @param {import("app-builder-lib").AfterPackContext} context
 */
async function verifyFastZipPayload(context) {
  if (context.electronPlatformName !== "win32") {
    return;
  }
  const result = assertFastZipPayload(context.appOutDir);
  console.log(
    `[installer] verified ${result.entries} ASCII payload entries; longest relative path ${result.maxRelativePathLength} chars`,
  );
}

/**
 * Keep accidental Windows payloads out of the Apple Silicon app before code
 * signing. The post-package verifier performs the Mach-O and signature checks.
 *
 * @param {import("app-builder-lib").AfterPackContext} context
 */
async function verifyPlatformPayload(context) {
  if (
    context.electronPlatformName === "win32" &&
    context.targets.every((target) => target.name === "dir")
  ) {
    // NSIS adds these when sealing the installer. Directory builds invoke the
    // same in-app updater but have no installer target to supply its resources.
    const {
      getAppUpdatePublishConfiguration,
    } = require("app-builder-lib/out/publish/PublishManager");
    const {
      getNsisElevatePath,
    } = require("app-builder-lib/out/toolsets/windows");
    const { stringify } = require("yaml");
    const { packager, arch } = context;
    const feed = await getAppUpdatePublishConfiguration(
      packager,
      null,
      arch,
      true,
    );
    if (!feed)
      throw new Error("A Windows directory build requires an update feed");
    const resources = packager.getResourcesDir(context.appOutDir);
    const helper = await getNsisElevatePath(
      packager.config.toolsets?.nsis,
      packager.config.nsis?.customNsisBinary,
    );
    await copyFile(helper, join(resources, "elevate.exe"));
    await writeFile(join(resources, "app-update.yml"), stringify(feed));
  }
  await verifyFastZipPayload(context);
  const resourcesDir =
    context.electronPlatformName === "darwin"
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Resources",
        )
      : join(context.appOutDir, "resources");
  if (context.electronPlatformName === "darwin") {
    const forbidden = listFilesRecursively(resourcesDir).filter((filePath) =>
      /\.(?:exe|dll)$/i.test(filePath),
    );
    if (forbidden.length > 0) {
      throw new Error(
        `Windows binaries leaked into the macOS app: ${forbidden.join(", ")}`,
      );
    }
  }
  const appAsarPath = join(resourcesDir, "app.asar");
  const forbiddenArchiveEntries = asar
    .listPackage(appAsarPath, { isPack: false })
    .map((path) => path.replace(/^[/\\]+/, ""))
    .filter(
      (path) => isForbiddenRepositoryPath(path) || !isPackagedAppPath(path),
    );
  if (forbiddenArchiveEntries.length > 0) {
    throw new Error(
      `Private workspace files leaked into app.asar: ${forbiddenArchiveEntries.join(", ")}`,
    );
  }
}

/** @param {string} directory @returns {string[]} */
function listFilesRecursively(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursively(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

// Bake identity into the installed package; end-user startup never needs Git.
function readPackagingBuildIdentity() {
  const options = {
    cwd: __dirname,
    encoding: /** @type {const} */ ("utf8"),
    windowsHide: true,
    timeout: 5000,
  };
  const revision = spawnSync("git", ["rev-parse", "HEAD"], options);
  const commit = revision.status === 0 ? revision.stdout.trim() : "";
  if (!/^[a-f0-9]{40}$/u.test(commit)) {
    return { buildCommit: null, buildDirty: null };
  }
  const status = spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=normal"],
    options,
  );
  return {
    buildCommit: commit,
    buildDirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

module.exports = {
  appId: "com.sam40.mangagemma.translator",
  productName,
  extraMetadata: {
    buildChannel: isMacBuild ? macBuildChannel : "stable",
    ...readPackagingBuildIdentity(),
  },
  directories: {
    output: "dist",
  },
  // Generates update metadata (latest.yml + .blockmap) alongside the installer
  // and points update checks at the GitHub Releases for this repo. Publishing
  // itself is still driven by the release workflow, not by `electron-builder`.
  publish: [
    {
      provider: "github",
      owner: "ucx0204",
      repo: "CarrotMangaTranslator",
    },
  ],
  files: [
    "out/**/*",
    "package.json",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "third_party/**/*",
    "!src{,/**/*}",
    "!tests{,/**/*}",
    "!scripts{,/**/*}",
    "!tools{,/**/*}",
    "!models{,/**/*}",
    "!runtime{,/**/*}",
    "!library{,/**/*}",
    "!testProject1{,/**/*}",
    // A developer may use the repository root as the app data root while
    // testing. Never package local works, settings generations, or linked
    // workspace metadata from that data root into a release artifact.
    "!results{,/**/*}",
    "!.settings-pairs{,/**/*}",
    "!.settings-credential-backups{,/**/*}",
    "!settings.commit.json",
    "!settings.secrets.json",
    "!block-library.json",
    "!linked-workspaces.json",
    "!linked-sync-queue.json",
    "!codex{,/**/*}",
    "!grok{,/**/*}",
    "!cli-runtimes{,/**/*}",
    "!.codex-workspace{,/**/*}",
    "!ocr-runtime{,/**/*}",
    "!hf-cache{,/**/*}",
    "!llama.cpp{,/**/*}",
    "!fonts{,/**/*}",
    "!dist{,/**/*}",
    "!artifacts{,/**/*}",
    "!datasets{,/**/*}",
    "!coverage{,/**/*}",
    "!tmp{,/**/*}",
    "!.tmp{,/**/*}",
    "!.tmp-*{,/**/*}",
    "!.pytest_cache{,/**/*}",
    "!.ruff_cache{,/**/*}",
    "!.claude{,/**/*}",
    "!.mgt-instance-lock{,/**/*}",
    "!.mgt-instance-candidate-*{,/**/*}",
    "!.mgt-instance-stale-*{,/**/*}",
    "!.mgt-instance-release-*{,/**/*}",
    "!.venv-glmocr{,/**/*}",
    "!logs{,/**/*}",
    "!settings.json",
    "!panel-window-bounds.json",
    "!recent-dialog-paths.json",
    "!docs{,/**/*}",
    "!AGENTS.md",
    "!.dependency-cruiser.cjs",
    "!.prettierignore",
    "!electron-builder.config.cjs",
    "!eslint.config.mjs",
    "!jsconfig.json",
    "!knip.config.cjs",
    "!knip.exports.json",
    "!README.md",
    "!README.*.md",
    "!settings.example.json",
    "!tsconfig*.json",
    "!vite*.config.ts",
    "!vitest.config.ts",
    "!out/app-runtime{,/**/*}",
    // Font pixel inference and macOS bubble detection use the ORT-Web Node/WASM
    // entry. Windows bubble detection, text segmentation, and the cross-script
    // font proxy use the shared native onnxruntime-node loader.
    "!node_modules/onnxruntime-web/docs{,/**/*}",
    "!node_modules/onnxruntime-web/lib{,/**/*}",
    "!node_modules/onnxruntime-web/dist/!(ort.node.min.js)",
    // Node's module compile cache may be written inside a dependency while
    // the development app is running. It is machine-local transient state,
    // and electron-builder can otherwise auto-unpack the binary cache blobs.
    "!node_modules/**/.v8-cache{,/**/*}",
    // These are browser-only dependencies of onnxruntime-web. The Node entry
    // requires only onnxruntime-common and Node built-ins.
    "!node_modules/{flatbuffers,guid-typescript,long,platform,protobufjs}{,/**/*}",
    "!node_modules/@protobufjs{,/**/*}",
    "!node_modules/@types/node{,/**/*}",
    "!node_modules/undici-types{,/**/*}",
    // A platform-specific copy is staged under the short `resources/o` path.
    "!node_modules/onnxruntime-node{,/**/*}",
    "!node_modules/@koromix{,/**/*}",
    // The selected official native distribution is staged under resources/c.
    // Do not also retain the JS launcher or any optional platform packages in ASAR.
    "!node_modules/@openai/codex{,/**/*}",
    "!node_modules/@openai/codex-*{,/**/*}",
    "!node_modules/@anthropic-ai/claude-agent-sdk-*{,/**/*}",
  ],
  extraResources,
  asar: true,
  win: {
    icon: "icon.ico",
    requestedExecutionLevel: "asInvoker",
    // nsis.useZip extracts with nsisunz, which does not honor UTF-8 ZIP
    // filenames. Keep the payload executable ASCII-only while preserving the
    // Korean product, installer, shortcut, and Control Panel display names.
    executableName: WINDOWS_EXECUTABLE_BASENAME,
    artifactName: "CarrotMangaTranslator-Setup-v${version}.${ext}",
    // Keep only the Chromium locale packs that the app can select. The app's
    // own translations remain bundled by Vite; the other Electron locale
    // packs only add installer bytes and disk writes.
    electronLanguages: ["en-US", "en-GB", "ko", "ja", "zh-CN", "zh-TW"],
    target: [
      {
        target: "nsis",
        arch: ["x64"],
      },
    ],
    extraResources: windowsExtraResources,
  },
  mac: {
    target: [
      {
        target: "dmg",
        arch: ["arm64"],
      },
      {
        target: "zip",
        arch: ["arm64"],
      },
    ],
    icon: "build/icon.icns",
    category: "public.app-category.graphics-design",
    minimumSystemVersion: "14.0",
    executableName: "CarrotMangaTranslator",
    extendInfo: {
      CFBundleDisplayName: "당근망가번역기",
    },
    artifactName: macArtifactName,
    electronLanguages: ["en-US", "en-GB", "ko", "ja", "zh-CN", "zh-TW"],
    identity: macDeveloperSigning ? undefined : "-",
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: macDeveloperSigning
      ? "build/entitlements.mac.plist"
      : "build/entitlements.mac.adhoc.plist",
    entitlementsInherit: macDeveloperSigning
      ? "build/entitlements.mac.plist"
      : "build/entitlements.mac.adhoc.plist",
    notarize: macDeveloperSigning,
    extraResources: macExtraResources,
  },
  dmg: {
    sign: macDeveloperSigning,
    // The bundled OCR/Metal runtimes make the app roughly 2 GB. dmgbuild's
    // automatic HFS+ sizing can silently omit the 191 MB Electron Framework
    // executable when the calculated image is too tight, so reserve explicit
    // headroom before the image is shrunk and compressed.
    size: "3g",
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    allowElevation: true,
    // The updater needs the standard helper when installation requires UAC.
    packElevateHelper: true,
    // In-app updates use the full installer; differential packages stay off.
    // ZIP extracts directly into the
    // install directory and avoids the default 7z temp-extract + full-copy
    // cycle for this large Electron bundle.
    differentialPackage: false,
    useZip: true,
    include: "build/installer.nsh",
  },
  beforePack: verifyBuildRuntimeReady,
  afterPack: verifyPlatformPayload,
};
