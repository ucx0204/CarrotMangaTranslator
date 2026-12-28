import { join, resolve } from "node:path";
import type { AppPaths } from "../appPaths";
import { loadAppRuntimeModule } from "../runtimeModuleLoader";
import {
  HUNYUAN_FILES,
  HUNYUAN_REVISION,
} from "../runtimeSupport/hunyuanAssets";
import { uniquePaths } from "../runtimeSupport/fileProbe";
import type { TranslationOptions } from "../settings/appSettingsTypes";
import type { ModelFileIndex } from "./modelFiles";

// Older app catalogs and the upstream LFS identities are recorded in
// docs/downloaded-model-management-20261226.md. They never become download targets.
const retiredPaddle = new Map([
  [
    "PaddleOCR-VL-1.5",
    "d557c9d8997ae57ed3b1b33bdf347be878cc335687f32ca105341c16973f8958",
  ],
  [
    "PaddleOCR-VL-1.6",
    "85a479d506a11e724e7285d395c551be69f41dbc16b6342d3cacfb189aed71db",
  ],
  [
    "PP-OCRv5_server_det",
    "183146fe9d9910352f68482f623bcbbb9fa7b9e8fa1463b9ad288cef00524d2d",
  ],
  [
    "PP-OCRv5_server_rec",
    "63853f062a5f4089befc16f565a68277618e0da5cb45468b49d11079de0ada77",
  ],
]);

function paddleCatalog(options: TranslationOptions) {
  const defaults = loadAppRuntimeModule("modelDefaults") as {
    PADDLE_OCR_MODEL_PINS: Record<string, { weightsSha256: string }>;
  };
  const runtime = loadAppRuntimeModule("paddleModelAssets") as {
    resolveRequiredPaddleOcrModelDownloads(
      options: TranslationOptions,
    ): { name: string }[];
  };
  const pins = new Map(Object.entries(defaults.PADDLE_OCR_MODEL_PINS));
  for (const [name, weightsSha256] of retiredPaddle)
    pins.set(name, { weightsSha256 });
  const active =
    options.ocrPipeline === "paddle-legacy"
      ? runtime
          .resolveRequiredPaddleOcrModelDownloads(options)
          .map(({ name }) => name)
      : [];
  return { pins, active };
}

export function ocrRoots(paths: AppPaths, options: TranslationOptions) {
  const layout = loadAppRuntimeModule("ocrRuntimeLayout") as {
    resolveOcrRuntimeDir(options: TranslationOptions): string;
    buildWindowsRocmDirCandidates(options: TranslationOptions): string[];
  };
  return uniquePaths([
    join(paths.dataRoot, "ocr-runtime"),
    paths.ocrRuntimeDir,
    layout.resolveOcrRuntimeDir(options),
    ...(process.platform === "win32"
      ? layout.buildWindowsRocmDirCandidates(options)
      : []),
  ]);
}

async function paddle(
  index: ModelFileIndex,
  paths: AppPaths,
  options: TranslationOptions,
) {
  const { pins, active } = paddleCatalog(options);
  const native = join(paths.dataRoot, "ocr-runtime");
  for (const root of ocrRoots(paths, {
    ...options,
    ocrPipeline: "paddle-legacy",
  })) {
    const directory = join(root, "paddlex-cache", "official_models");
    for (const name of await index.names(directory)) {
      if (!/^[\w.-]+$/.test(name)) continue;
      const base = name.replace(/_safetensors$/, "");
      const file =
        name.endsWith("_safetensors") || name.startsWith("PaddleOCR-VL-")
          ? "model.safetensors"
          : "inference.pdiparams";
      index.add(join(directory, name, file), {
        name,
        role: base.endsWith("_det") ? "detection" : "ocr",
        selected: active.includes(base),
        legacy: retiredPaddle.has(name) || name.startsWith("PP-DocLayout"),
        sha256: pins.get(name)?.weightsSha256,
        protection: resolve(root) !== resolve(native) ? "custom" : undefined,
      });
    }
  }
}

function hunyuan(
  index: ModelFileIndex,
  models: string,
  options: TranslationOptions,
) {
  for (const [kind, file] of Object.entries(HUNYUAN_FILES)) {
    index.add(join(models, "hunyuan-ocr", HUNYUAN_REVISION, file.fileName), {
      name: file.fileName.replace(".gguf", ""),
      role: "ocr",
      sha256: file.sha256,
      selected:
        options.ocrPipeline === "hunyuan" &&
        (kind === "vision" || kind === options.hunyuanOcr?.model),
    });
  }
}

export async function addOcrModels(
  index: ModelFileIndex,
  paths: AppPaths,
  options: TranslationOptions,
) {
  const models = join(paths.dataRoot, "models");
  await paddle(index, paths, options);
  hunyuan(index, models, options);
  const layout = join(models, "bubble-layout");
  index.add(
    join(
      layout,
      "koharu-layout-rfdetr-seg-2xl-1152",
      "rfdetr-seg-2xlarge.onnx",
    ),
    {
      name: "Koharu RF-DETR · 1152",
      role: "layout",
      legacy: true,
      sha256:
        "7cc10d4316371946b8441da3512261a8e148b129abcdb0ea6235ed1d1d06d351",
    },
  );
  const current = join(layout, "koharu-layout-rfdetr-highres-1920");
  index.add(join(current, "model.onnx"), {
    name: "Koharu RF-DETR · 1920",
    role: "layout",
    protection: "required",
  });
  await index.unknownWeights(join(current, "cuda-ort-1.30.0"), "layout");
  await index.unknownWeights(
    join(layout, "comic-text-and-bubble-detector"),
    "layout",
  );
  await index.unknownWeights(join(models, "detectors"), "detection");
  index.add(
    join(
      models,
      "text-detection",
      "anime-text-yolo",
      "yolo12n_animetext.safetensors",
    ),
    {
      name: "Anime Text YOLO",
      role: "detection",
      protection: "required",
    },
  );
}
