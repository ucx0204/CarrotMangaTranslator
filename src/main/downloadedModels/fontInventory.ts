import { join } from "node:path";
import release from "../pipeline/editorialFontRelease.json";
import chapter from "../pipeline/fontChapterReleaseManifest.json";
import {
  FONT_MATCHING_RUNTIME_FILES,
  SHARED_CACHE_VERSIONS,
} from "../pipeline/fontMatchingRuntimeAssets";
import { FONT_MATCHING_RUNTIME_BUNDLE_VERSION } from "../pipeline/fontMatchingRuntimePaths";
import { CROSS_SCRIPT_PROXY_RUNTIME_VERSION } from "../pipeline/fontMatchingCrossScriptProxyPaths";
import type { ModelFileIndex } from "./modelFiles";

const retiredRankers = new Map([
  [
    "active21-v8-r3h-manual-v2-release-v1",
    "dfa42ae17f340768cae30f2219973eae1ff62a4c3c1544496502621e6e710c78",
  ],
  [
    "active21-r5-e1-release-v1",
    "340a4aee2d223c8a3d1f7a9725118a81cd43bee745fbae7b50fb7e4ec3f489f5",
  ],
]);

/** List only weights. Chapter archives also contain fonts, tools and scripts. */
export async function addFontModels(index: ModelFileIndex, dataRoot: string) {
  const models = join(dataRoot, "models");
  for (const version of [
    FONT_MATCHING_RUNTIME_BUNDLE_VERSION,
    ...SHARED_CACHE_VERSIONS,
  ]) {
    const legacy = version !== FONT_MATCHING_RUNTIME_BUNDLE_VERSION;
    for (const asset of FONT_MATCHING_RUNTIME_FILES) {
      if (!/\.(onnx|f32)$/.test(asset.fileName)) continue;
      const ranker = asset.fileName === "ranker.onnx";
      index.add(join(models, "font-matching", version, asset.fileName), {
        name:
          "Active21 · " +
          version.replace(/^active21-/, "").replace(/-release-v\d+$/, "") +
          " · " +
          asset.fileName,
        role: "font",
        legacy,
        sha256: legacy && ranker ? retiredRankers.get(version) : asset.sha256,
        protection: legacy ? undefined : "required",
      });
    }
  }
  for (const version of ["r1", "r2"]) {
    index.add(
      join(models, "font-glyph-ppocr-v02-" + version, "manga_rec_v0.2.onnx"),
      {
        name: "PP-OCRv6 Manga · " + version,
        role: "glyph",
        legacy: version === "r1",
        sha256:
          "de12c84c63e62c80339e882e675983d886670dcb6f0147e1ed041afd6fa81888",
        protection: version === "r2" ? "required" : undefined,
      },
    );
  }
  await index.unknownWeights(
    join(
      models,
      "font-matching-crossscript-proxy",
      CROSS_SCRIPT_PROXY_RUNTIME_VERSION,
    ),
    "font",
  );
  const editorial = join(models, "font-editorial");
  for (const id of ["v9-r1", "v9-r2", "v9-r2-macos-arm64", release.tag]) {
    await index.unknownWeights(
      join(editorial, id, "model"),
      "font",
      id === "v9-r1",
    );
  }
  await index.unknownWeights(join(editorial, release.tag), "font");
  for (const releaseRoot of [
    chapter.assetRoot,
    chapter.windowsPython312.assetRoot,
  ]) {
    const dir = join(
      dataRoot,
      releaseRoot,
      process.platform + "-" + process.arch,
    );
    for (const stage of ["source-metric", "source-region"])
      index.add(join(dir, stage, "model.onnx"), {
        name: "C23 · " + stage,
        role: "font",
        protection: "required",
      });
  }
}
