import { deserialize, serialize } from "node:v8";
import { assert, describe, expect, it, vi } from "vitest";
import {
  resolveComicDetectionLabel,
  type ComicPageDetection,
  type ComicDetectionBox,
  type NativeLayoutRequest,
} from "../src/main/bubbleLayout/contracts";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { detectWorkflowBlocks } from "../src/main/pageWorkflow/pageWorkflowOcr";
import {
  buildKoharuTypographyCompositeMask,
  nativeKoharuTextInstance,
  trimWindowMask,
} from "../src/main/inpainting/koharuTypographyMask";
import { processDetectedBubbleLayouts } from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import { refineKoharuBubbleMask } from "../src/main/bubbleLayout/koharuMaskRefinement";
import {
  createBubbleMaskOwnershipResolver,
  isMaskOwnedPoint,
} from "../src/main/bubbleLayout/bubbleMaskOwnership";
import type { TranslationOptions } from "../src/main/appSettings";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makePage } from "./koharuTypographyMask.fixture";

const width = 160,
  height = 4800;
const options = { imagePath: "page.png", modelPath: "model.onnx" };
type Band = { y: number; height: number; width: number };

function image(w = width, h = height, gutters = true) {
  function band({ y, height, width }: Band) {
    return {
      getSize: () => ({ width, height }),
      toBitmap() {
        const data = Buffer.alloc(width * height * 4);
        for (let i = 0; i < height; i++) {
          const row = (i + y + 20) % 960;
          if (!gutters || row >= 40) data[(i * width + 10) * 4] = 255;
        }
        data.writeUInt32LE(y);
        return data;
      },
    };
  }
  const source: Partial<Electron.NativeImage> = band({
    y: 0,
    width: w,
    height: h,
  });
  source.crop = vi.fn(
    (rect: Electron.Rectangle) => band(rect) as Electron.NativeImage,
  );
  return source as Electron.NativeImage;
}

function instance(
  labelId: 0 | 1 | 2,
  box: ComicDetectionBox,
  score = 0.98,
  h = 960,
): ComicPageDetection {
  const rows = Math.ceil(h / 10);
  const logits = new Float32Array(16 * rows).fill(-1);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < 16; x++) {
      const px = x * 10 + 5,
        py = ((y + 0.5) * h) / rows;
      if (px >= box[0] && px < box[2] && py >= box[1] && py < box[3])
        logits[y * 16 + x] = 1;
    }
  return {
    labelId,
    label: resolveComicDetectionLabel(labelId),
    box,
    score,
    mask: { width: 16, height: rows, logits },
  };
}

const originals = [
  instance(0, [40, 180, 80, 250]),
  instance(2, [10, 130, 120, 310]),
  instance(1, [100, 520, 140, 570]),
];

function backend(
  source: Electron.NativeImage,
  detect = (_arg: NativeLayoutRequest) => originals,
) {
  return {
    loadImage: vi.fn(async () => source),
    resolveBackend: () => "native" as const,
    runNativeInference: vi.fn(async (input: NativeLayoutRequest) => ({
      imageWidth: input.width,
      imageHeight: input.height,
      executionProvider: "cpu" as const,
      detections: detect(input),
    })),
    prepareImage: vi.fn(),
    runWasmInference: vi.fn(),
  };
}

describe("vertical strip detector", () => {
  it.each([
    [1200, 2000],
    [2100, 1500],
    [800, 4000],
    [640, 3840],
  ])("keeps one unchanged native inference at %i x %i", async (w, h) => {
    const source = image(w, h);
    const deps = backend(source);
    const result = await detectKoharuPageLayout(options, deps);
    expect(source.crop).not.toHaveBeenCalled();
    expect(result.detections).toBe(originals);
    expect(deps.runNativeInference).toHaveBeenCalledTimes(1);
  });

  it("never splits an explicit second-pass crop", async () => {
    const source = image();
    const deps = backend(source);
    await detectKoharuPageLayout({ ...options, originalCrop: source }, deps);
    expect(deps.loadImage).not.toHaveBeenCalled();
    expect(source.crop).not.toHaveBeenCalled();
  });

  it("does not smear an instance outside the retained mask rows", async () => {
    const result = await detectKoharuPageLayout(options, backend(image()));
    const text = result.detections[3],
      bubble = result.detections[4];
    const original = nativeKoharuTextInstance(text, { width, height });
    const expanded = nativeKoharuTextInstance(
      { ...text, box: [40, 1030, 80, 1300] },
      { width, height },
    );
    assert(original && expanded && bubble.mask);
    expect(expanded.data.filter(Boolean)).toEqual(
      original.data.filter(Boolean),
    );
    const page = { ...makePage(), width, height };
    const composite = buildKoharuTypographyCompositeMask({
      width,
      height,
      page,
      block: page.blocks[0],
      segmentation: result,
      sourceRect: original.bounds,
      featherPx: 2,
      completeOutline: (strokes) => ({ ...strokes, measuredBrush: true }),
    });
    assert(composite);
    expect(composite.core.bounds).toEqual(original.bounds);
    expect(composite.featherEnvelope).toEqual(composite.core);
    expect(() =>
      trimWindowMask({
        ...composite.core,
        data: new Uint8Array(composite.core.data.length),
      }),
    ).toThrow("empty");
    const region = refineKoharuBubbleMask({
      mask: bubble.mask,
      imageWidth: width,
      imageHeight: height,
      bubbleBox: { x: 10, y: 960, w: 110, h: 600 },
      promptBoxes: [{ x: 40, y: 1140, w: 40, h: 70 }],
      fontSizePx: 10,
      outlineWidthPx: 1,
      policy: "balanced",
    });
    assert(region);
    expect(region.regions[0].bounds.y).toBe(1090);
    expect(region.regions[0].bounds.h).toBe(180);
  });

  it("matches independent masks, review IDs, layout and erasure after a job-local spill", async () => {
    const deps = backend(image());
    const result = await detectKoharuPageLayout(options, deps);
    const stored = deserialize(serialize(result)) as typeof result;
    const manifest = buildHayaiRegionManifest(stored);
    const original = buildHayaiRegionManifest({
      imageWidth: width,
      imageHeight: 960,
      detections: originals,
    });
    expect(manifest).toMatchObject({ width, height });
    expect(deps.runNativeInference).toHaveBeenCalledTimes(5);
    expect(manifest.dialogueRegions).toHaveLength(5);
    expect(manifest.effectRegions).toHaveLength(5);
    const native = nativeKoharuTextInstance(originals[0], {
      width,
      height: 960,
    });
    assert(native);
    for (let i = 0; i < 5; i++) {
      const top = i * 960;
      const [x, y, x2, y2] = original.dialogueRegions[0].bbox;
      expect(manifest.dialogueRegions[i]).toMatchObject({
        id: i + 1,
        regionId: "D00" + (i + 1),
        sourceDetectionIds: ["T" + String(i * 3 + 1).padStart(3, "0")],
        bbox: [x, y + top, x2, y2 + top],
      });
      expect(manifest.effectRegions[i]).toMatchObject({
        id: i + 1,
        regionId: "FX00" + (i + 1),
        sourceDetectionIds: ["F" + String(i * 3 + 3).padStart(3, "0")],
      });
      const item = stored.detections[i * 3];
      assert(item.mask && originals[0].mask);
      expect(item.mask.logits.length).toBeLessThan(
        originals[0].mask.logits.length,
      );
      expect(nativeKoharuTextInstance(item, { width, height })).toEqual({
        bounds: { ...native.bounds, y: native.bounds.y + top },
        data: native.data,
      });
    }
    expect(originals[0].mask?.strip).toBeUndefined();
    const page = await detectWorkflowBlocks(
      { ...makePage(), width, height, blocks: [] },
      { ocrPipeline: "hayai" } as TranslationOptions,
      createPageWorkflowPlan(["detect"]),
      async () => ({ manifest, manifestPath: "regions.json" }),
    );
    page.blocks.forEach((b) => {
      b.translatedText = "확인";
    });
    const patches = processDetectedBubbleLayouts({
      ...stored,
      page,
      policy: "balanced",
      pageRevision: "strip",
    });
    expect(patches).toHaveLength(5);
    assert(patches[4].renderBbox && patches[0].renderBbox);
    expect(patches[4].renderBbox.y - patches[0].renderBbox.y).toBeCloseTo(800);
    expect(page.blocks[4].bbox.y - page.blocks[0].bbox.y).toBeCloseTo(800);
    const ownership = createBubbleMaskOwnershipResolver(width, height);
    assert(stored.detections[13].mask);
    const own = ownership(
      stored.detections[13].mask,
      { x: 20, y: 4030, w: 20, h: 20 },
      [{ x: 80, y: 4030, w: 20, h: 20 }],
    );
    assert(own);
    expect(isMaskOwnedPoint(own, 30, 4040, 1)).toBe(true);
    expect(isMaskOwnedPoint(own, 30, 200, 1)).toBeNull();
  });

  it("keeps the complete balloon and text over a higher-scoring clipped edge and preserves unique neighbours", async () => {
    const deps = backend(image(width, height, false), ({ bitmap, height }) => {
      const y = Buffer.from(bitmap).readUInt32LE();
      if (y > 960) return [];
      const end = Math.min(height, 1150 - y);
      return [
        instance(0, [30, 1060 - y, 70, end], y ? 0.81 : 0.99, height),
        instance(2, [20, 1040 - y, 100, end], y ? 0.79 : 0.97, height),
        ...(y ? [instance(0, [110, 1060 - y, 140, end], 0.92, height)] : []),
      ];
    });
    const result = await detectKoharuPageLayout(options, deps);
    expect(result.detections.map((d) => d.box)).toEqual([
      [30, 1060, 70, 1150],
      [20, 1040, 100, 1150],
      [110, 1060, 140, 1150],
    ]);
    expect(buildHayaiRegionManifest(result).dialogueRegions).toHaveLength(2);
  });

  it("keeps WASM serial and cancels before exposing partial detections", async () => {
    const controller = new AbortController();
    const deps = backend(image());
    let pending = false;
    deps.prepareImage.mockImplementation((crop: Electron.NativeImage) => ({
      imageWidth: width,
      imageHeight: crop.getSize().height,
      rgbChw: new Float32Array(3),
    }));
    deps.runWasmInference.mockImplementation(async () => {
      expect(pending).toBe(false);
      pending = true;
      await Promise.resolve();
      pending = false;
      if (deps.runWasmInference.mock.calls.length === 2) controller.abort();
      return { imageWidth: width, imageHeight: 960, detections: originals };
    });
    await expect(
      detectKoharuPageLayout(
        { ...options, signal: controller.signal },
        {
          ...deps,
          resolveBackend: () => "wasm-worker",
        },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(deps.runWasmInference).toHaveBeenCalledTimes(2);
    expect(deps.runNativeInference).not.toHaveBeenCalled();
  });

  it("rejects invalid extents before allocating and stops on a mismatched response", async () => {
    const huge = backend(image(2, Number.MAX_SAFE_INTEGER));
    await expect(detectKoharuPageLayout(options, huge)).rejects.toThrow("한도");
    expect(huge.runNativeInference).not.toHaveBeenCalled();
    const drift = backend(image());
    drift.runNativeInference.mockResolvedValueOnce({
      imageWidth: width + 1,
      imageHeight: 960,
      detections: [],
      executionProvider: "cpu",
    });
    await expect(detectKoharuPageLayout(options, drift)).rejects.toThrow(
      "크기",
    );
    expect(drift.runNativeInference).toHaveBeenCalledTimes(1);
  });
});
