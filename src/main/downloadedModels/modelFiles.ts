import { createHmac, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, statSync, type BigIntStats } from "node:fs";
import { opendir } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import type { DownloadedModel } from "../../shared/downloadedModelContracts";
import { loadAppRuntimeModule } from "../runtimeModuleLoader";
import { isMissingFileError } from "../settings/settingsMutationQueue";

type Asset = Pick<DownloadedModel, "name" | "role" | "source" | "protection"> &
  Partial<
    Pick<
      DownloadedModel,
      "legacy" | "availableInPreset" | "selected" | "research" | "translation"
    >
  > & {
    sha256?: string;
  };

export type ModelFile = {
  item: DownloadedModel;
  sha256?: string;
  stamp: string;
  markers: { path: string; stamp: string }[];
};

const instanceKey = randomBytes(32);
const suffixes = [".mgt-sha256.json", ".mgtmeta.json"];
const weights = /\.(gguf|safetensors|onnx|pdiparams|pth|pt|f32|u8)$/i;

function identity(stat: BigIntStats) {
  return [stat.dev, stat.ino].join("/");
}

export function fileStamp(stat: BigIntStats) {
  return [
    identity(stat),
    stat.nlink,
    stat.size,
    stat.ctimeNs,
    stat.mtimeNs,
    stat.birthtimeNs,
  ].join("/");
}

function optionalStat(path: string) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

/** Check every component, including the configured root itself. Never follow an alias. */
export function plainDirectory(path: string) {
  if (!isAbsolute(path) || path.startsWith("\\\\")) return false;
  const normalized = resolve(path);
  if (normalized.startsWith("\\\\")) return false;
  const root = parse(normalized).root;
  let folder = root;
  for (const segment of normalized.slice(root.length).split(sep)) {
    folder = join(folder, segment);
    const stat = optionalStat(folder);
    if (!stat) return false;
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Unsafe model directory");
  }
  return true;
}

export function activeDownload(path: string) {
  const runtime = loadAppRuntimeModule("downloadUtils") as {
    isHfDownloadActive: (destination: string) => boolean;
  };
  return runtime.isHfDownloadActive(path) || !!optionalStat(path + ".part");
}

function isBoundMetadata(path: string, bytes: number, sha256: string) {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    !value ||
    typeof value !== "object" ||
    !("sha256" in value) ||
    value.sha256 !== sha256
  )
    return false;
  if (path.endsWith(".mgt-sha256.json"))
    return (
      "size" in value &&
      value.size === bytes &&
      "mtimeMs" in value &&
      typeof value.mtimeMs === "number" &&
      Object.keys(value).length === 3
    );
  return isRemoteMarker(value, bytes);
}

function isRemoteMarker(value: object, bytes: number) {
  return (
    "bytes" in value &&
    value.bytes === bytes &&
    "url" in value &&
    typeof value.url === "string" &&
    "downloadedAt" in value &&
    typeof value.downloadedAt === "string" &&
    "mtimeMs" in value &&
    typeof value.mtimeMs === "number" &&
    Object.keys(value).length === 5
  );
}

function boundMarkers(path: string, bytes: number, sha256: string) {
  const markers: ModelFile["markers"] = [];
  for (const suffix of suffixes) {
    const marker = path + suffix;
    const stat = optionalStat(marker);
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8192n) return null;
    try {
      if (!isBoundMetadata(marker, bytes, sha256)) return null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    markers.push({ path: marker, stamp: fileStamp(stat) });
  }
  return markers;
}

function buildFile(
  path: string,
  asset: Asset,
  stat: BigIntStats,
  custom: boolean,
): ModelFile {
  const { sha256, ...info } = asset;
  const bytes = Number(stat.size);
  const item = { legacy: false, selected: false, ...info, id: "", path, bytes };
  if (!sha256 && !item.protection) item.protection = "unverified";
  if (custom) item.protection = "custom";
  if (stat.nlink !== 1n || stat.ino === 0n) item.protection = "shared";
  if (!item.protection && activeDownload(path)) item.protection = "download";
  const markers =
    sha256 && !item.protection ? boundMarkers(path, bytes, sha256) : [];
  if (!markers) item.protection = "unverified";
  const stamp = fileStamp(stat);
  const id = createHmac("sha256", instanceKey)
    .update(
      JSON.stringify([
        path,
        stamp,
        sha256,
        markers,
        item.selected,
        item.protection,
      ]),
    )
    .digest("hex");
  return { item: { ...item, id }, sha256, stamp, markers: markers ?? [] };
}

/** Per-scan cache. Only catalog paths get a pin. Discoveries are always read-only. */
export class ModelFileIndex {
  private readonly files = new Map<string, ModelFile>();
  private readonly directories = new Map<string, string[]>();
  private readonly custom = new Set<string>();
  incomplete = false;

  constructor(customPaths: (string | undefined)[]) {
    for (const path of customPaths) {
      if (!path || !isAbsolute(path) || path.startsWith("\\\\")) continue;
      try {
        this.custom.add(identity(statSync(path, { bigint: true })));
      } catch (error) {
        if (!isMissingFileError(error)) this.incomplete = true;
      }
    }
  }

  get entries() {
    return [...this.files.values()];
  }

  add(path: string, asset: Asset) {
    try {
      if (!plainDirectory(dirname(path))) return;
      const stat = optionalStat(path);
      if (!stat) return;
      if (!stat.isFile()) {
        // HF snapshots normally point to a separately counted shared blob.
        if (stat.isSymbolicLink() && asset.protection !== "shared")
          this.incomplete = true;
        return;
      }
      const key = stat.ino === 0n ? resolve(path) : identity(stat);
      const known = this.files.get(key);
      if (known && !asset.selected) return;
      this.files.set(key, buildFile(path, asset, stat, this.custom.has(key)));
    } catch (_error) {
      this.incomplete = true;
    }
  }

  async names(directory: string): Promise<string[]> {
    const cached = this.directories.get(directory);
    if (cached) return cached;
    const names: string[] = [];
    this.directories.set(directory, names);
    try {
      if (!plainDirectory(directory)) return names;
      const entries = await opendir(directory);
      for await (const entry of entries) {
        if (names.length >= 512) {
          this.incomplete = true;
          break;
        }
        if (!entry.isSymbolicLink()) names.push(entry.name);
      }
    } catch (_error) {
      this.incomplete = true;
    }
    return names.sort();
  }

  async unknownWeights(
    directory: string,
    role: DownloadedModel["role"] = "unknown",
    legacy = false,
  ) {
    for (const name of await this.names(directory)) {
      if (weights.test(name))
        this.add(join(directory, name), { name, role, legacy });
    }
  }
}
