import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { AppPaths } from "../appPaths";
import { installFontChapterAssets } from "./fontChapterAssetInstaller";
import release from "./editorialFontRelease.json";
import type { FontChapterC18Page } from "./fontChapterC18Types";
import { editorialFontThreadEnvironment } from "./fontMatchingThreads";
import { resolveFontMatchingExecutionBackend } from "./fontMatchingPagePixelInference";

export class EditorialDeviceError extends Error {
  static fromExit(code: number | null, detail: string): Error {
    const message = `Editorial font worker exited (${code}): ${detail}`;
    // Windows can report STATUS_ACCESS_VIOLATION before the worker can send retryOnCpu.
    return code === 0xc0000005 || code === -1073741819
      ? new EditorialDeviceError(message)
      : new Error(message);
  }
}

/** Resolve the matching edition installed with the app, or an explicit development experiment. */
export function resolveEditorialFontRuntime(
  paths: AppPaths,
  host: Pick<NodeJS.Process, "platform" | "arch"> = process,
) {
  const python = process.env.MGT_EDITORIAL_FONT_PYTHON;
  const assets = process.env.MGT_EDITORIAL_FONT_ASSETS;
  const scriptDir = paths.isPackaged
    ? join(paths.resourcesDir, "font-editorial-worker")
    : join(paths.repoRoot, "scripts", "font-editorial");
  if (!paths.isPackaged && (python !== undefined || assets !== undefined)) {
    if (!python || !assets) return undefined;
    if (!isAbsolute(python) || !isAbsolute(assets))
      throw new Error("Editorial font paths must be absolute.");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...editorialFontThreadEnvironment(),
    };
    return {
      installed: false,
      needsRemoteAssets: false,
      python,
      args: ["-E", "-s", "-B", "-u", join(scriptDir, "app_worker.py"), assets],
      env,
      pageSounds:
        process.env.MGT_EDITORIAL_FONT_REPRESENTATIVES === "1" ||
        process.env.MGT_EDITORIAL_FONT_PAGE_SOUNDS === "1",
    };
  }

  return installedRuntime(paths, scriptDir, host);
}

function installedPython(paths: AppPaths, edition: string, apple: boolean) {
  if (!apple) return join(edition, "python", "python.exe");
  const root = paths.isPackaged
    ? paths.resourcesDir
    : process.env.MGT_MAC_RUNTIME_ROOT ||
      join(paths.repoRoot, ".tmp", "mac-runtime");
  return join(root, "tools", "python", "bin", "python3");
}

function installedRuntime(
  paths: AppPaths,
  scriptDir: string,
  host: Pick<NodeJS.Process, "platform" | "arch">,
) {
  const platform = `${host.platform}-${host.arch}`;
  const apple = platform === "darwin-arm64";
  if (!apple && platform !== "win32-x64") return undefined;
  const edition = join(
    paths.isPackaged ? paths.resourcesDir : join(paths.repoRoot, "models"),
    "font-editorial",
    apple && !paths.isPackaged ? "v9-r2-macos-arm64" : "v9-r2",
  );
  if (!existsSync(join(edition, "edition.json"))) return undefined;
  const backend = resolveFontMatchingExecutionBackend(
    process.env,
    host.platform,
  );
  const cpu = apple || ["cpu", "wasm"].includes(backend);
  // The embedded interpreter isolates its module path. Load the trusted app code explicitly.
  const entry =
    "import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module('installed_worker',run_name='__main__')";
  return {
    installed: true,
    needsRemoteAssets:
      paths.isPackaged &&
      !existsSync(join(edition, "model", "reletter-manifest.json")),
    python: installedPython(paths, edition, apple),
    args: [
      "-I",
      ...(apple ? ["-S"] : []),
      "-B",
      "-u",
      "-c",
      entry,
      scriptDir,
      edition,
      paths.isPackaged ? join(paths.resourcesDir, "f9") : join(edition, "site"),
      join(paths.dataRoot, "cache", "font-editorial"),
    ],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.startsWith("MGT_EDITORIAL_FONT_"),
        ),
      ),
      MGT_EDITORIAL_FONT_VISION_DEVICE: cpu ? "cpu" : "auto",
      ...editorialFontThreadEnvironment(),
    },
    pageSounds: true,
  };
}

export async function prepareEditorialFontRuntime(
  runtime: NonNullable<ReturnType<typeof resolveEditorialFontRuntime>>,
  paths: AppPaths,
  entries: readonly FontChapterC18Page[],
  first: { id: string } | undefined,
  signal: AbortSignal,
) {
  if (!first || !runtime.needsRemoteAssets) return runtime;
  const progress = entries.find(({ page }) => page.id === first.id)?.pageOptions
    .onProgress;
  const models = await installFontChapterAssets({
    paths,
    signal,
    onProgress: (event) =>
      progress?.({ ...event, phase: "font_matching_downloading" }),
    label: "Kanana Editorial Font R31",
    archive: release.archive,
    url: `https://github.com/ucx0204/CarrotMangaTranslator/releases/download/${release.tag}/${release.archive.path}`,
    manifest: {
      assetDirectory: `models/font-editorial/${release.tag}`,
      inventoryPath: release.inventory.path,
      files: [release.inventory],
    },
  });
  return { ...runtime, args: [...runtime.args, models] };
}
