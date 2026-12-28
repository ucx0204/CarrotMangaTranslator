import { createHash } from "node:crypto";
import {
  createNativeRuntimeDigest,
  nativeRuntimeInventory,
  validNativeRuntimeFile,
  type NativeRuntimeFile,
} from "./nativeRuntimeDigest";
import {
  assertIdeogramDownloadPath,
  assertIdeogramPlatform,
  checkInstalledEntries,
  matchesPinnedInventory,
  type IdeogramRuntimeCatalog,
} from "./ideogramRuntime";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  resolve,
  toNamespacedPath,
} from "node:path";
import {
  assertRuntimeFunctions,
  loadAppRuntimeModule,
} from "../runtimeModuleLoader";
import {
  ensureRemoteFile,
  formatDownloadLabel,
  type RuntimeAssetProgress,
} from "./modelDownloads";
import {
  nativeInferencePlan,
  type NativeInferenceBackend,
  type NativeInferenceEngine,
} from "./nativeInferencePlan";
import {
  createRuntimeStagingDirectory,
  replaceDirectoryWithRollback,
} from "./runtimeDirectoryPublish";

type Options = {
  runtimeDir: string;
  engine: NativeInferenceEngine;
  backend: NativeInferenceBackend;
  rocmTarget?: string;
  qwenRocmProbe?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: RuntimeAssetProgress) => void;
};
type Receipt = {
  fingerprint: string;
  files: NativeRuntimeFile[];
};
type Extractor = (
  archive: string,
  output: string,
  select: (name: string, path: string) => boolean,
  options: {
    abortSignal?: AbortSignal;
    preserveRelativePaths?: boolean;
    limits?: { maximumEntryBytes: number };
  },
) => Promise<void>;
const pending = new Map<string, Promise<void>>();
type Digest = ReturnType<typeof createNativeRuntimeDigest>;

// The pinned Windows rocBLAS opens lazy Tensile files via std::ifstream.
// A readable index can still crash the process when a child exceeds MAX_PATH.
// The 42 pinned Windows device archives have up to 164-byte relative paths.
// Leave room for the SDK's extra separators and the terminating NUL.
const ROCM_RUNTIME_PATH_BUDGET = 260 - 164 - 8;

function rocmRuntimeDirectory(
  root: string,
  version: string,
  fingerprint: string,
) {
  const fits = (directory: string) =>
    Buffer.byteLength(directory) <= ROCM_RUNTIME_PATH_BUDGET;
  const original = resolve(root, version);
  if (fits(original)) return original;
  const compact = resolve(root, "r-" + fingerprint.slice(0, 16));
  if (fits(compact)) return compact;

  // Keep archives under the configured data root, even when only a per-user
  // managed runtime directory is short enough. Never share across data roots.
  const local = process.env.LOCALAPPDATA;
  if (local && isAbsolute(local)) {
    const key = createHash("sha256")
      .update(resolve(root))
      .update(fingerprint)
      .digest("hex")
      .slice(0, 20);
    const fallback = resolve(local, "MGT", "r-" + key);
    if (fits(fallback)) return fallback;
  }
  throw new Error(
    "Windows ROCm 런타임 경로가 너무 길어 AMD 커널 파일을 열 수 없습니다. 데이터 폴더 경로를 줄이거나 Vulkan을 선택하세요.",
  );
}

// The trusted release catalog stays separate from caller-supplied options.
export async function ensureNativeInferenceRuntime(
  options: Options,
  ideogramCatalog?: IdeogramRuntimeCatalog,
): Promise<{
  directory: string;
  manifest: string;
  pathDirectories: string[];
  executable?: string;
}> {
  options.signal?.throwIfAborted();
  if (options.engine === "ideogram") assertIdeogramPlatform(options.backend);
  const plan = nativeInferencePlan(
    { ...options, platform: process.platform, arch: process.arch },
    ideogramCatalog,
  );
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(plan))
    .digest("hex");
  const windowsRocm =
    process.platform === "win32" && options.backend === "rocm";
  const runtimeRoot = windowsRocm
    ? toNamespacedPath(resolve(options.runtimeDir))
    : options.runtimeDir;
  const directory =
    windowsRocm && options.engine !== "rocm-probe"
      ? toNamespacedPath(
          rocmRuntimeDirectory(options.runtimeDir, plan.version, fingerprint),
        )
      : resolve(runtimeRoot, plan.version);
  const prior = pending.get(directory);
  if (prior) {
    await waitForPriorInstall(prior, options.signal);
    return ensureNativeInferenceRuntime(options, ideogramCatalog);
  }
  const installation = installRuntime(
    { ...options, runtimeDir: runtimeRoot },
    plan,
    directory,
    fingerprint,
  );
  pending.set(directory, installation);
  try {
    await installation;
  } finally {
    pending.delete(directory);
  }
  options.signal?.throwIfAborted();
  const manifest = join(directory, options.engine + "-runtime.json");
  if (plan.expectedFiles)
    await assertIdeogramDownloadPath(runtimeRoot, manifest);
  await writeFile(
    manifest,
    JSON.stringify({
      schema: 1,
      engine: options.engine,
      backend: options.backend,
      libraries: plan.libraries.map((name) => join(directory, name)),
    }),
  );
  return {
    directory,
    manifest,
    ...(plan.executable
      ? { executable: join(directory, plan.executable) }
      : {}),
    pathDirectories: plan.pathDirectories.map((part) => join(directory, part)),
  };
}

async function waitForPriorInstall(
  prior: Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolveWait, reject) => {
    const abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const finished = () => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(signal.reason);
      else resolveWait();
    };
    // An independent waiter retries the install after the owner reports its error.
    void prior.then(finished, finished);
  });
}

// The Qwen ROCm DLL exceeds 1 GiB. Check the archive itself before using
// the measured entry limit from the pinned manifest, even on cache hits.
async function verifiedEntryLimits(
  archive: string,
  asset: ReturnType<typeof nativeInferencePlan>["packages"][number],
  digest: Digest,
): Promise<{ maximumEntryBytes: number } | undefined> {
  const { maximumEntryBytes } = asset;
  if (maximumEntryBytes === undefined) return undefined;
  const metadata = await lstat(archive);
  if (
    !metadata.isFile() ||
    metadata.size !== asset.bytes ||
    (await digest(archive, metadata)) !== asset.sha256
  ) {
    throw new Error(
      `런타임 압축 파일의 크기 또는 해시가 일치하지 않습니다. ${asset.id}`,
    );
  }
  return { maximumEntryBytes };
}

function requiredRuntimeFiles(plan: ReturnType<typeof nativeInferencePlan>) {
  return [...plan.libraries, ...(plan.executable ? [plan.executable] : [])];
}

async function reuseRuntime(
  options: Options,
  plan: ReturnType<typeof nativeInferencePlan>,
  directory: string,
  fingerprint: string,
  digest: Digest,
): Promise<boolean> {
  const requiredFiles = requiredRuntimeFiles(plan);
  const valid = (path: string) =>
    validReceipt(
      path,
      fingerprint,
      requiredFiles,
      digest,
      options.signal,
      plan.expectedFiles,
    );
  if (await valid(directory)) return true;
  const previous = resolve(options.runtimeDir, plan.version);
  if (previous === directory || !(await valid(previous))) return false;
  // Reuse the verified multi-GB installation with one same-volume rename.
  // A locked directory or a different drive leaves the old install intact.
  try {
    if (!(await lstat(previous)).isDirectory()) return false;
    await mkdir(dirname(directory), { recursive: true });
    options.signal?.throwIfAborted();
    await rename(previous, directory);
    return true;
  } catch (_error) {
    // A normal verified install can recover from an unavailable move.
    options.signal?.throwIfAborted();
    return false;
  }
}

async function installRuntime(
  options: Options,
  plan: ReturnType<typeof nativeInferencePlan>,
  directory: string,
  fingerprint: string,
): Promise<void> {
  const digest = createNativeRuntimeDigest(options.signal);
  if (plan.expectedFiles) {
    await mkdir(options.runtimeDir, { recursive: true });
    await assertIdeogramDownloadPath(
      options.runtimeDir,
      join(directory, ".native-runtime.json"),
    );
  }
  if (await reuseRuntime(options, plan, directory, fingerprint, digest)) return;
  const stage = createRuntimeStagingDirectory(directory);
  await mkdir(stage, { recursive: true });
  try {
    for (const [index, asset] of plan.packages.entries()) {
      const file = {
        ...asset,
        label: runtimePackageLabel(options.engine, index, plan.packages.length),
      };
      await installPackage(options, file, stage, fingerprint, digest);
    }
    for (const name of requiredRuntimeFiles(plan)) {
      if (!(await lstat(join(stage, name))).isFile())
        throw new Error("네이티브 런타임 파일이 없습니다: " + name);
    }
    const files = await nativeRuntimeInventory(stage, digest);
    if (
      plan.expectedFiles &&
      !matchesPinnedInventory(files, plan.expectedFiles)
    )
      throw new Error("Ideogram 실행기 파일이 배포 기록과 일치하지 않습니다.");
    await writeFile(
      join(stage, ".native-runtime.json"),
      JSON.stringify({ fingerprint, files } satisfies Receipt),
    );
    options.signal?.throwIfAborted();
    await replaceDirectoryWithRollback(stage, directory);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function installPackage(
  options: Options,
  asset: ReturnType<typeof nativeInferencePlan>["packages"][number] & {
    label: string;
  },
  stage: string,
  fingerprint: string,
  digest: Digest,
) {
  options.signal?.throwIfAborted();
  const modelDir = join(
    options.runtimeDir,
    ".downloads",
    fingerprint.slice(0, 16),
  );
  const fileName =
    asset.id +
    "-" +
    asset.sha256.slice(0, 12) +
    (asset.format === "zip" ? ".zip" : ".tar.gz");
  if (options.engine === "ideogram")
    await assertIdeogramDownloadPath(
      options.runtimeDir,
      join(modelDir, fileName),
    );
  const archive = await ensureRemoteFile({
    modelDir,
    fileName,
    label: asset.label,
    url: asset.url,
    expectedSha256: asset.sha256,
    minimumBytes: asset.bytes,
    maximumBytes: asset.bytes,
    ...(options.engine === "ideogram"
      ? { expectedTotalBytes: asset.bytes }
      : {}),
    signal: options.signal,
    onProgress: options.onProgress,
  });
  const functionName =
    asset.format === "zip"
      ? "extractSelectedZipEntries"
      : "extractSelectedTarEntries";
  const module = loadAppRuntimeModule(
    asset.format === "zip" ? "zipExtractor" : "tarExtractor",
  );
  assertRuntimeFunctions(module, "native inference archive", [functionName]);
  const extract = module[functionName] as Extractor;
  await extract(
    archive,
    stage,
    (name, entryPath) =>
      asset.only
        ? asset.only.includes(name)
        : asset.id.startsWith("rocm-") || asset.id.startsWith("qwen-rocm-")
          ? entryPath.startsWith("_rocm_sdk_core/") ||
            entryPath.startsWith("_rocm_sdk_libraries/")
          : /\.(dll|dylib)$/i.test(name),
    {
      abortSignal: options.signal,
      preserveRelativePaths: asset.preservePaths,
      limits: await verifiedEntryLimits(archive, asset, digest),
    },
  );
}

function runtimePackageLabel(
  engine: Options["engine"],
  index: number,
  count: number,
) {
  const model =
    engine === "ideogram"
      ? "Ideogram 4.6"
      : engine === "qwen-image"
        ? "Qwen Image 2.1"
        : "Koharu";
  return formatDownloadLabel("runtimeFiles", { model, index, count });
}

async function validReceipt(
  directory: string,
  fingerprint: string,
  libraries: string[],
  digest: Digest,
  signal?: AbortSignal,
  expectedFiles?: Receipt["files"],
): Promise<boolean> {
  try {
    const receipt = JSON.parse(
      await readFile(join(directory, ".native-runtime.json"), "utf8"),
    ) as Receipt;
    if (
      receipt.fingerprint !== fingerprint ||
      !Array.isArray(receipt.files) ||
      receipt.files.length === 0
    )
      return false;
    if (
      expectedFiles &&
      !(await checkInstalledEntries(directory, expectedFiles, receipt.files))
    )
      return false;
    const paths = new Set(receipt.files.map((file) => file.path));
    if (
      paths.size !== receipt.files.length ||
      libraries.some((name) => !paths.has(name))
    )
      return false;
    for (const file of receipt.files) {
      if (!(await validNativeRuntimeFile(directory, file, digest)))
        return false;
    }
    return true;
  } catch (_error) {
    // Missing, malformed or unreadable caches are replaced by a verified install.
    signal?.throwIfAborted();
    return false;
  }
}
