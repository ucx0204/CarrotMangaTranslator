import { basename, join } from "node:path";
import { DEFAULT_INPAINTING_MODEL } from "../../shared/inpaintingSettingsTypes";
import {
  isIdeogramModel,
  ideogramVariant,
  type IdeogramVariant,
} from "../../shared/ideogramModels";
import type { AppSettings } from "../../shared/settingsTypes";
import {
  FLUX_MODEL_FILE,
  FLUX_MODEL_SHA256,
  FLUX_SDCPP_LLM_FILE,
  FLUX_SDCPP_LLM_SHA256,
  FLUX_VAE_FILE,
  FLUX_VAE_SHA256,
  FLUX_DIFFUSERS_MODEL_ID,
} from "../inpainting/fluxAssets/constants";
import {
  AOT_MODEL_SHA256,
  LAMA_MODEL_SHA256,
  resolveKoharuModelFiles,
} from "../inpainting/koharuAssets";
import { qwenImageModelAssets } from "../inpainting/qwenImageAssets";
import {
  ideogramModelAssets,
  ideogramWeightsDirectory,
} from "../inpainting/ideogramAssets";
import type { ModelFileIndex } from "./modelFiles";

const qwenLabels = {
  diffusion: ["Qwen Image 2.1 · Q8_0", "erase"],
  text: ["Qwen3-VL 8B · Q4_K_M", "eraseSharedInstructions"],
  vision: ["Qwen3-VL 8B · mmproj", "eraseVision"],
  vae: ["Qwen Image 2.1 · VAE", "eraseDecoder"],
  control: ["Qwen Image 2.1 · ControlNet", "eraseControl"],
  prior: ["Qwen Image 2.1 · LaMa", "erase"],
  turbo: ["Qwen Image 2.1 · Turbo", "erase"],
  verifier: ["Qwen Image 2.1 · PP-OCRv6", "eraseDetection"],
} as const;

async function qwen(
  index: ModelFileIndex,
  root: string,
  selected: boolean,
  sharedText: boolean,
) {
  const dir = join(root, "qwen-image-2.1");
  for (const key of Object.keys(
    qwenImageModelAssets,
  ) as (keyof typeof qwenLabels)[]) {
    const { file, sha256 } = qwenImageModelAssets[key];
    const [name, role] = qwenLabels[key];
    index.add(join(dir, basename(file)), {
      name,
      role,
      selected: selected || (key === "text" && sharedText),
      sha256,
    });
  }
  await index.unknownWeights(dir, "erase");
}

async function ideogram(
  index: ModelFileIndex,
  root: string,
  variant?: IdeogramVariant,
) {
  const directory = ideogramWeightsDirectory(root);
  for (const key of ["q8", "q4"] as const) {
    const { file, sha256 } = ideogramModelAssets[key];
    index.add(join(directory, file), {
      name: `Ideogram 4.6 Dev · ${key === "q8" ? "Q8(16GB)" : "Q4(12GB) / Q4(8GB)"}`,
      role: "eraseLettering",
      selected: variant === key,
      sha256,
    });
  }
  const { file, sha256 } = ideogramModelAssets.vae;
  index.add(join(directory, basename(file)), {
    name: "Ideogram 4.6 Dev · FLUX.2 VAE",
    role: "eraseLetteringDecoder",
    selected: variant !== undefined,
    sha256,
  });
  await index.unknownWeights(directory, "eraseLettering");
}

async function koharu(index: ModelFileIndex, root: string, model: string) {
  for (const id of ["lama-manga", "aot-inpainting"] as const) {
    const dir = join(root, id);
    const file = resolveKoharuModelFiles(id).files.find((name) =>
      name.endsWith(".safetensors"),
    );
    if (!file) continue;
    const lama = id === "lama-manga";
    index.add(join(dir, file), {
      name: lama ? "LaMa Manga" : "AOT",
      role: "erase",
      selected: model === id,
      sha256: lama ? LAMA_MODEL_SHA256 : AOT_MODEL_SHA256,
    });
    await index.unknownWeights(dir, "erase");
  }
  index.add(join(root, "lama-manga-onnx", "lama-manga.onnx"), {
    name: "LaMa Manga · ONNX",
    role: "erase",
    legacy: true,
    sha256: qwenImageModelAssets.prior.sha256,
  });
}

async function flux(index: ModelFileIndex, root: string, selected: boolean) {
  const dir = join(root, "flux-klein-4b");
  index.add(join(dir, FLUX_MODEL_FILE), {
    name: "FLUX.2 Klein 4B · Q4_K_M",
    role: "erase",
    selected,
    sha256: FLUX_MODEL_SHA256,
  });
  index.add(join(dir, FLUX_VAE_FILE), {
    name: "FLUX.2 Klein · VAE",
    role: "eraseDecoder",
    selected,
    sha256: FLUX_VAE_SHA256,
  });
  index.add(join(dir, FLUX_SDCPP_LLM_FILE), {
    name: "FLUX.2 Klein · Qwen3 4B",
    role: "eraseText",
    selected,
    sha256: FLUX_SDCPP_LLM_SHA256,
  });
  index.add(join(dir, "diffusion_pytorch_model.safetensors"), {
    name: "FLUX.2 Klein · VAE",
    role: "eraseDecoder",
    legacy: true,
    sha256: "d8d52ba036475f5fb07c8b435e176d3d97ebfa82f0d1a1c317f9cc1e25bd013b",
  });
  await index.unknownWeights(dir, "erase");
  await index.unknownWeights(join(dir, "vae"), "eraseDecoder");
  await index.unknownWeights(join(root, "flux-klein-4b-sdcpp"), "erase", true);
  const snapshots = join(
    dir,
    "hub",
    "models--" + FLUX_DIFFUSERS_MODEL_ID.replace("/", "--"),
    "snapshots",
  );
  for (const revision of await index.names(snapshots)) {
    for (const group of ["text_encoder", "transformer", "vae"]) {
      await index.unknownWeights(join(snapshots, revision, group), "erase");
    }
  }
}

export async function addInpaintingModels(
  index: ModelFileIndex,
  models: string,
  settings: AppSettings,
) {
  const root = join(models, "inpainting");
  const model = settings.inpainting?.model ?? DEFAULT_INPAINTING_MODEL;
  const variant = isIdeogramModel(model) ? ideogramVariant(model) : undefined;
  await qwen(index, root, model === "qwen-image-2.1", variant !== undefined);
  await ideogram(index, root, variant);
  await koharu(index, root, model);
  await flux(index, root, model === "flux-klein");
}
