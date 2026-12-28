import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import type {
  ComicDetectionBox,
  NativeLayoutRequest,
} from "../src/main/bubbleLayout/contracts";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import {
  opaquePage,
  prepareComicDetectorImage,
} from "../src/main/bubbleLayout/preprocess";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
import type { TranslationOptions } from "../src/main/appSettings";
import {
  cleanupPipelineTempDirs,
  basePipelineOptions,
} from "./helpers/wholePagePipelineHarness";

afterEach(cleanupPipelineTempDirs);
const box: ComicDetectionBox = [18, 30, 48, 80];
const options = { imagePath: "fixture.png", modelPath: "fixture.onnx" };
function image(w = 110, h = 140, alpha = 255) {
  const toBitmap = vi.fn(() => {
    const bitmap = Buffer.alloc(w * h * 4, 255);
    bitmap[bitmap.length - 1] = alpha;
    return bitmap;
  });
  const source: Partial<Electron.NativeImage> = {
    getSize: () => ({ width: w, height: h }),
    toBitmap,
  };
  source.crop = vi.fn(
    ({ width, height }: Electron.Rectangle) => image(width, height).source,
  );
  return { source: source as Electron.NativeImage, toBitmap };
}
function result(width = 110, height = 140) {
  return {
    imageWidth: width,
    imageHeight: height,
    detections: [],
    letteringHints: [box],
  };
}
function backend(source: Electron.NativeImage, wasm = false) {
  return {
    loadImage: vi.fn(async () => source),
    resolveBackend: () =>
      wasm ? ("wasm-worker" as const) : ("native" as const),
    prepareImage: prepareComicDetectorImage,
    runNativeInference: vi.fn(async (input: NativeLayoutRequest) =>
      result(input.width, input.height),
    ),
    runWasmInference: vi.fn(async () => result()),
  };
}
describe("drawing guides only consume existing page pixels", () => {
  it.each([true, false])(
    "requires a fully opaque, explicitly requested page, wasm path %s",
    async (wasm) => {
      for (const alpha of [255, 254]) {
        const { source, toBitmap } = image(110, 140, alpha);
        const deps = backend(source, wasm);
        const saved = await detectKoharuPageLayout(
          { ...options, reviewLettering: true },
          deps,
        );
        expect(saved.letteringHints).toEqual(alpha === 255 ? [box] : undefined);
        expect(toBitmap).toHaveBeenCalledTimes(1);
        expect(deps.runNativeInference).toHaveBeenCalledTimes(wasm ? 0 : 1);
        expect(deps.runWasmInference).toHaveBeenCalledTimes(wasm ? 1 : 0);
        if (!wasm)
          expect(
            (await detectKoharuPageLayout(options, deps)).letteringHints,
          ).toBeUndefined();
      }
      expect(opaquePage(Buffer.alloc(7), 2, 1)).toBe(false);
    },
  );
  it("leaves long-page and original-crop results unchanged on every band", async () => {
    const { source } = image(160, 4800);
    const deps = backend(source);
    const normal = await detectKoharuPageLayout(options, deps);
    const review = await detectKoharuPageLayout(
      { ...options, reviewLettering: true },
      deps,
    );
    expect(review).toEqual(normal);
    expect(review.letteringHints).toBeUndefined();
    expect(
      (
        await detectKoharuPageLayout(
          { ...options, originalCrop: source, reviewLettering: true },
          deps,
        )
      ).letteringHints,
    ).toBeUndefined();
  });
  it("keeps all normal OCR manifests byte identical and requires Hayai, full-page and Japanese or auto", async () => {
    const input = {
      outputDir: basePipelineOptions([], []).runPaths.runDir,
      ocrPipeline: "hayai",
      sourceLanguage: "auto",
      imageWidth: 110,
      imageHeight: 140,
    } as TranslationOptions;
    const detect = vi.fn<
      NonNullable<Parameters<typeof prepareHayaiRegions>[1]>
    >(async () => result());
    const base = await prepareHayaiRegions(input, detect);
    const bytes = await readFile(base.manifestPath, "utf8");
    expect(base.drawingHints).toBeUndefined();
    for (const changed of [{}, { sourceLanguage: "ja-JP" }]) {
      const next = await prepareHayaiRegions(
        { ...input, ...changed },
        detect,
        true,
      );
      expect(detect.mock.lastCall?.[0].reviewLettering).toBe(true);
      expect(next.drawingHints).toEqual([box]);
      expect(await readFile(next.manifestPath, "utf8")).toBe(bytes);
    }
    for (const changed of [
      { sourceLanguage: "ko" },
      { sourceLanguage: "zh" },
      { sourceLanguage: "en" },
      { regionCropMode: true },
      { soundEffectTranslationMode: true },
      { ocrPipeline: "hunyuan" as const },
    ]) {
      const next = await prepareHayaiRegions(
        { ...input, ...changed },
        detect,
        true,
      );
      expect(next).toEqual(base);
      expect(detect.mock.lastCall?.[0].reviewLettering).toBeUndefined();
      expect(await readFile(next.manifestPath, "utf8")).toBe(bytes);
    }
    const known = await prepareHayaiRegions(
      { ...input, ocrInputKind: "known-block-crop" },
      detect,
      true,
    );
    expect(known.drawingHints).toBeUndefined();
  });
});
