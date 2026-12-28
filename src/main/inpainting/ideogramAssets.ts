import { basename, dirname, join } from "node:path";
import type { IdeogramVariant } from "../../shared/ideogramModels";
import {
  assertIdeogramDirectory,
  isVerifiedSharedIdeogramWeight,
  assertIdeogramPlatform,
} from "../runtimeSupport/ideogramRuntime";
import {
  ensureRemoteFile,
  hfResolveUrl,
} from "../runtimeSupport/modelDownloads";
import { prepareNativeInferenceLaunch } from "../runtimeSupport/nativeInferenceLaunch";
import { createSequentialDownloadProgress } from "./fluxAssets/progress";
import type {
  IdeogramAssetRequest,
  PreparedIdeogramAssets,
} from "./ideogramEngine";
import { qwenImageModelAssets } from "./qwenImageAssets";

const source = {
  repo: "leejet/Ideogram-4.6-dev-GGUF",
  revision: "b04f25e3dbe125cfbcd83d4eeea372eef9ebd70b",
};
export const ideogramModelAssets = {
  q8: {
    ...source,
    file: "ideogram_4.6-Q8_0.gguf",
    bytes: 10_140_666_976,
    sha256: "84dd83b70bbec8537c59dfc98017f4137f75344d1d36ee6898023182319e6c24",
  },
  q4: {
    ...source,
    file: "ideogram_4.6-Q4_K_M.gguf",
    bytes: 5_808_999_520,
    sha256: "9eab2ae11245f83db74bae76af1a6fae24d68f5de6fdcfb90ff8bd84a4323f0e",
  },
  vae: {
    repo: "Comfy-Org/Flux-2-Klein-4B",
    revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
    file: "split_files/vae/flux2-vae.safetensors",
    bytes: 336_211_292,
    sha256: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
  },
  text: qwenImageModelAssets.text,
} as const;

export function ideogramWeightsDirectory(inpaintingRoot: string) {
  return join(inpaintingRoot, "ideogram-4.6");
}

function weightFiles(root: string, variant: IdeogramVariant) {
  if (variant !== "q8" && variant !== "q4")
    throw new Error("지원하지 않는 Ideogram 모델입니다.");
  const folder = ideogramWeightsDirectory(root);
  const { text, vae } = ideogramModelAssets;
  const diffusion = ideogramModelAssets[variant];
  return {
    diffusion: { asset: diffusion, path: join(folder, diffusion.file) },
    vae: { asset: vae, path: join(folder, basename(vae.file)) },
    text: { asset: text, path: join(root, "qwen-image-2.1", text.file) },
  };
}

export async function prepareIdeogramAssets(
  request: IdeogramAssetRequest,
): Promise<PreparedIdeogramAssets> {
  const { appPaths, variant, backend, signal, onProgress } = request;
  signal?.throwIfAborted();
  assertIdeogramPlatform(backend);
  const root = join(appPaths.dataRoot, "models", "inpainting");
  const runtimeDir = join(root, "ideogram-runtime");
  const files = weightFiles(root, variant);
  assertIdeogramDirectory(appPaths.dataRoot, runtimeDir);
  for (const { path, asset } of Object.values(files))
    await isVerifiedSharedIdeogramWeight(
      appPaths.dataRoot,
      path,
      asset,
      signal,
    );
  signal?.throwIfAborted();
  const runtime = await prepareNativeInferenceLaunch({
    engine: "ideogram",
    backend,
    runtimeDir,
    signal,
    onProgress,
    computeGpuIndex: request.computeGpuIndex,
  });
  const models = await ensureWeights(files, request);
  signal?.throwIfAborted();
  return { variant, backend, models, runtime };
}

async function ensureWeights(
  files: ReturnType<typeof weightFiles>,
  { appPaths, signal, onProgress }: IdeogramAssetRequest,
) {
  const download = createSequentialDownloadProgress(
    onProgress,
    "Ideogram 4.6",
    Object.values(files).reduce((sum, file) => sum + file.asset.bytes, 0),
  );
  async function ensure(key: keyof typeof files) {
    signal?.throwIfAborted();
    const { asset, path } = files[key];
    return download(asset.bytes, async (report) => {
      if (
        await isVerifiedSharedIdeogramWeight(
          appPaths.dataRoot,
          path,
          asset,
          signal,
        )
      ) {
        return path;
      }
      signal?.throwIfAborted();
      const url = hfResolveUrl(
        asset.repo,
        asset.file,
        asset.revision,
      ).replaceAll("%2F", "/");
      const result = await ensureRemoteFile({
        modelDir: dirname(path),
        fileName: basename(path),
        url,
        label: `Ideogram 4.6 ${key}`,
        expectedSha256: asset.sha256,
        minimumBytes: asset.bytes,
        maximumBytes: asset.bytes,
        expectedTotalBytes: asset.bytes,
        signal,
        onProgress: report,
      });
      signal?.throwIfAborted();
      return result;
    });
  }
  return {
    diffusion: await ensure("diffusion"),
    text: await ensure("text"),
    vae: await ensure("vae"),
  };
}
