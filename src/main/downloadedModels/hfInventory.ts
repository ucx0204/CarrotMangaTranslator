import { basename, join, resolve } from "node:path";
import type { DownloadedModel } from "../../shared/downloadedModelContracts";
import type { AppPaths } from "../appPaths";
import { loadAppRuntimeModule } from "../runtimeModuleLoader";
import { uniquePaths } from "../runtimeSupport/fileProbe";
import type { TranslationOptions } from "../settings/appSettingsTypes";
import type { ModelFileIndex } from "./modelFiles";
import { hayai } from "../runtime/runtime-integrity-manifest.json";
import { ocrRoots } from "./ocrInventory";

type GemmaPin = {
  repo: string;
  file: string;
  expectedSha256: string;
  retired?: boolean;
};
type CachePaths = {
  resolveHubCacheDir(options: TranslationOptions): string | null;
  resolveLlamaCppCacheDir(options: TranslationOptions): string | null;
  repoCacheDir(repo: string, hub: string): string;
  resolveManagedHfFilePath(
    options: { hfHubCacheDir: string },
    repo: string,
    file: string,
  ): string;
  resolveLegacyManagedHfFilePath(
    options: { hfHubCacheDir: string },
    repo: string,
    file: string,
  ): string;
};

function gemmaPins() {
  const runtime = loadAppRuntimeModule("gemmaDownloads") as {
    listPinnedGemmaAssets(): GemmaPin[];
  };
  const pins = runtime.listPinnedGemmaAssets();
  const projector = pins.find(
    ({ file }) => file === "mmproj-gemma-4-12B-it-BF16.gguf",
  );
  if (projector)
    pins.push({
      ...projector,
      // Identical bytes to today's BF16 projector under its old cache key.
      file: projector.file.replace("BF16", "bf16"),
    });
  pins.push({
    repo: "Anbeeld/gemma-4-31B-it-DFlash-GGUF",
    file: "gemma4-31b-it-dflash-IQ4_XS.gguf",
    expectedSha256:
      "3ec6a5cb58d5ec1ee14cb3ce8dc297998a0d69eca9f6377851dcea4365c0d2d4",
    retired: true,
  });
  return pins;
}

// The settings presets label the earlier 12B, 26B and 31B families as previous
// versions even when they have already been migrated to the compact cache.
function earlierGemma(pin: GemmaPin) {
  return (
    !!pin.retired || /-heretic|-dflash-|^mmproj-gemma-4-12b-it-/i.test(pin.file)
  );
}

function gemmaDescription({
  file,
}: GemmaPin): Pick<DownloadedModel, "name" | "role"> {
  const size = file.match(/\d+[bB]/)?.[0].toUpperCase() ?? "";
  const model = "Gemma 4 " + size;
  if (/mtp-|dflash/i.test(file))
    return {
      name:
        model +
        (/mtp-/i.test(file)
          ? " · MTP"
          : " · DFlash " + (file.includes("IQ4_XS") ? "IQ4_XS" : "Q4_K_M")),
      role: "speed",
    };
  const name = model + (/QAT/.test(file) ? " QAT" : "");
  if (/mmproj/i.test(file)) return { name: name + " · mmproj", role: "vision" };
  return {
    name: name + (/IQ3_S/.test(file) ? " · IQ3_S" : " · Q4_K_M"),
    role: "translation",
  };
}

function selectedGemma(options: TranslationOptions, { repo, file }: GemmaPin) {
  if (
    options.modelProvider !== "gemma" ||
    options.modelSource !== "huggingface"
  )
    return false;
  if (options.modelRepo === repo && options.modelFile === file) return true;
  if (
    !options.textOnlyModel &&
    options.mmprojRepo === repo &&
    options.mmprojFile?.toLowerCase() === file.toLowerCase()
  )
    return true;
  return (
    !!options.useDraft &&
    options.draftModelRepo === repo &&
    options.draftModelFile === file
  );
}

async function addHubGemma(
  index: ModelFileIndex,
  options: TranslationOptions,
  cache: CachePaths,
  hub: string,
  pin: GemmaPin,
  research?: TranslationOptions,
) {
  const { repo, file, expectedSha256 } = pin;
  const usedForResearch = !!research && selectedGemma(research, pin);
  const translation = selectedGemma(options, pin);
  const asset = {
    ...gemmaDescription(pin),
    source: repo + "/" + file,
    selected: translation || usedForResearch,
    translation,
    research: usedForResearch,
    sha256: expectedSha256,
    legacy: earlierGemma(pin),
    availableInPreset: !pin.retired,
  };
  const roots = { hfHubCacheDir: hub };
  index.add(cache.resolveManagedHfFilePath(roots, repo, file), asset);
  index.add(cache.resolveLegacyManagedHfFilePath(roots, repo, file), {
    ...asset,
    legacy: true,
  });
  const repoPath = cache.repoCacheDir(repo, hub);
  const shared = { ...asset, protection: "shared" as const };
  index.add(join(repoPath, "blobs", expectedSha256), shared);
  const snapshots = join(repoPath, "snapshots");
  for (const revision of await index.names(snapshots)) {
    if (revision !== "mgt-managed")
      index.add(join(snapshots, revision, file), shared);
  }
}

async function addLlamaCache(
  index: ModelFileIndex,
  cache: string,
  pins: GemmaPin[],
) {
  const children = await index.names(cache);
  for (const dir of [
    cache,
    ...children
      .filter((name) => !name.includes("."))
      .map((name) => join(cache, name)),
  ]) {
    for (const name of await index.names(dir)) {
      const pin = pins.find(({ file }) => file === name);
      if (pin)
        index.add(join(dir, name), {
          ...gemmaDescription(pin),
          protection: "shared",
          legacy: earlierGemma(pin),
        });
    }
  }
}

async function addHayai(
  index: ModelFileIndex,
  hub: string,
  options: TranslationOptions,
  cache: CachePaths,
) {
  for (const pin of [hayai.supernova, hayai.legacy]) {
    const root = cache.repoCacheDir(pin.id, hub);
    const legacy = pin === hayai.legacy;
    const asset = {
      name: legacy ? "Hayai OCR v2" : "Hayai OCR v2.7 Supernova",
      role: "ocr",
      source: pin.id + "/model.safetensors",
      legacy,
      selected: !legacy && options.ocrPipeline === "hayai",
      protection: "shared",
    } as const;
    index.add(
      join(root, "blobs", String(pin.files["model.safetensors"][1])),
      asset,
    );
    const snapshots = join(root, "snapshots");
    for (const revision of await index.names(snapshots))
      index.add(join(snapshots, revision, "model.safetensors"), asset);
  }
}

function addLocalModel(
  index: ModelFileIndex,
  options: TranslationOptions,
  research?: TranslationOptions,
) {
  const translation =
    options.modelSource === "local" && options.modelProvider === "gemma";
  const local = [options.localModelPath, options.localMmprojPath];
  for (const [position, path] of local.entries()) {
    if (!path || !/\.gguf$/i.test(path)) continue;
    const usedForResearch = research?.modelSource === "local" && position === 0;
    index.add(path, {
      name: basename(path),
      role: position === 0 ? "translation" : "vision",
      selected: translation || usedForResearch,
      translation,
      research: usedForResearch,
      protection: "custom",
    });
  }
}

export async function addHfModels(
  index: ModelFileIndex,
  paths: AppPaths,
  options: TranslationOptions,
  research?: TranslationOptions,
) {
  const cache = loadAppRuntimeModule("modelCachePaths") as CachePaths;
  const hub = cache.resolveHubCacheDir(options);
  const llama = cache.resolveLlamaCppCacheDir(options);
  const pins = gemmaPins();
  const packagedHub = join(paths.dataRoot, "hf-cache", "hub");
  if (paths.isPackaged && (!hub || resolve(hub) !== resolve(packagedHub))) {
    index.incomplete = true;
    return;
  }
  if (hub) {
    for (const pin of pins)
      await addHubGemma(index, options, cache, hub, pin, research);
    await index.unknownWeights(join(hub, "mgt"));
  }
  if (llama) await addLlamaCache(index, llama, pins);
  const extraHubs = ocrRoots(paths, {
    ...options,
    ocrPipeline: "hayai",
  }).flatMap((root) => [join(root, "hf-cache", "hub"), join(root, "h", "hub")]);
  for (const root of uniquePaths([hub, ...extraHubs]))
    await addHayai(index, root, options, cache);
  addLocalModel(index, options, research);
}
