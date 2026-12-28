import { release } from "node:os";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileStamp, plainDirectory } from "../downloadedModels/modelFiles";
import { isPathInside, sha256File } from "./fileProbe";
import { isMissingFileError } from "../settings/settingsMutationQueue";
import pinnedCatalog from "./ideogramRuntimeManifest.json";

export type IdeogramRuntimeCatalog = typeof pinnedCatalog;
type File = IdeogramRuntimeCatalog["archives"]["cuda"]["files"][number];

/** The release contains a macOS 26.0 LC_BUILD_VERSION. Darwin 25 is macOS 26. */
export function assertIdeogramPlatform(
  backend: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  kernel = release(),
) {
  if (backend === "metal") {
    if (
      platform === "darwin" &&
      arch === "arm64" &&
      Number(kernel.split(".")[0]) >= 25
    )
      return;
    throw new Error(
      "Ideogram Metal은 Apple Silicon과 macOS 26 이상이 필요합니다.",
    );
  }
  if (
    (backend !== "cuda" && backend !== "vulkan") ||
    platform !== "win32" ||
    arch !== "x64"
  )
    throw new Error("Ideogram CUDA 및 Vulkan은 Windows x64가 필요합니다.");
}

export function ideogramRuntimePlan(
  platform: NodeJS.Platform,
  arch: string,
  backend: string,
  catalog = pinnedCatalog,
) {
  const windows = platform === "win32" && arch === "x64";
  const mac = platform === "darwin" && arch === "arm64";
  const keys: (keyof typeof catalog.archives)[] = [];
  if (windows && backend === "cuda") keys.push("cuda", "cudart");
  else if (windows && backend === "vulkan") keys.push("vulkan");
  else if (mac && backend === "metal") keys.push("metal");
  else throw new Error("지원하지 않는 Ideogram 실행 환경입니다.");
  const expectedFiles = keys.flatMap((key) => catalog.archives[key].files);
  return {
    version: `ideogram-4.6-${catalog.release}-${platform}-${arch}-${backend}`,
    executable: mac ? "sd-cli" : "sd-cli.exe",
    libraries: expectedFiles
      .map((file) => file.path)
      .filter((file) => /\.(dll|dylib)$/i.test(file)),
    pathDirectories: ["."],
    expectedFiles,
    packages: keys.map((key) => {
      const { files, ...source } = catalog.archives[key];
      return {
        ...source,
        id: "ideogram-" + key,
        format: "zip" as const,
        preservePaths: false,
        only: files.map((file) => file.path),
        maximumEntryBytes: Math.max(...files.map((file) => file.bytes)),
      };
    }),
  };
}

// An editable installation receipt alone cannot authorize a new binary.
export function matchesPinnedInventory(actual: File[], expected: File[]) {
  const files = new Map(expected.map((file) => [file.path, file]));
  return (
    actual.length === files.size &&
    actual.every((file) => {
      const pin = files.get(file.path);
      return (
        pin &&
        pin.bytes === file.bytes &&
        pin.sha256 === file.sha256 &&
        files.delete(file.path)
      );
    })
  );
}

export async function checkInstalledEntries(
  directory: string,
  expected: File[],
  actual: File[],
) {
  if (!matchesPinnedInventory(actual, expected)) return false;
  const allowed = new Set([
    ".native-runtime.json",
    "ideogram-runtime.json",
    ...expected.map((file) => file.path),
  ]);
  for (const name of await readdir(directory)) {
    const entry = await lstat(join(directory, name));
    if (!allowed.has(name) || !entry.isFile() || entry.nlink !== 1)
      return false;
  }
  return true;
}

export function assertIdeogramDirectory(root: string, directory: string) {
  if (!isPathInside(directory, root) || !plainDirectory(root))
    throw new Error("Ideogram 데이터 경로가 안전하지 않습니다.");
  // A missing directory can be created. An existing alias throws.
  plainDirectory(directory);
}

export async function assertIdeogramFile(root: string, path: string) {
  assertIdeogramDirectory(root, dirname(path));
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Ideogram 파일 경로가 안전하지 않습니다.");
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
}

/** Guard the managed download destination, partial file and both integrity sidecars. */
export async function assertIdeogramDownloadPath(root: string, file: string) {
  for (const suffix of ["", ".part", ".mgtmeta.json", ".mgt-sha256.json"])
    await assertIdeogramFile(root, file + suffix);
}

// A shared weight is never a download destination. Trust only the pinned
// bytes, and remember the observed file identity only for this process.
const verifiedWeights = new Map<string, string>();

export async function isVerifiedSharedIdeogramWeight(
  root: string,
  file: string,
  asset: Pick<File, "bytes" | "sha256">,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  assertIdeogramDirectory(root, dirname(file));
  const stat = await lstat(file, { bigint: true }).catch((error: unknown) => {
    if (!isMissingFileError(error)) throw error;
  });
  if (!stat || stat.nlink === 1n) {
    await assertIdeogramDownloadPath(root, file);
    return false;
  }
  if (!stat.isFile() || stat.size !== BigInt(asset.bytes))
    throw new Error("Ideogram 모델 파일을 확인해 주세요.");
  for (const suffix of [".part", ".mgtmeta.json", ".mgt-sha256.json"])
    await assertIdeogramFile(root, file + suffix);
  const stamp = fileStamp(stat);
  if (verifiedWeights.get(asset.sha256) !== stamp) {
    const actual = await sha256File(file, signal);
    signal?.throwIfAborted();
    assertIdeogramDirectory(root, dirname(file));
    const current = await lstat(file, { bigint: true });
    if (actual !== asset.sha256 || fileStamp(current) !== stamp)
      throw new Error("Ideogram 모델 파일이 손상되었거나 변경됐습니다.");
    verifiedWeights.set(asset.sha256, stamp);
  }
  return true;
}
