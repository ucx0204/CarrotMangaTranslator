import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import { nativeLayoutProcess } from "../src/main/bubbleLayout/session";

describe("KoharuLayout detector backend", () => {
  it("reuses an untouched native CPU result and redetects a changed source crop", async () => {
    const folder = mkdtempDisposableSync(join(tmpdir(), "koharu-cpu-crop-"));
    const modelPath = join(folder.path, "fixture.onnx");
    const bitmap = Buffer.alloc(4 * 3 * 4, 255);
    const originalCrop = {
      getSize: () => ({ width: 4, height: 3 }),
      toBitmap: () => bitmap,
    } as Electron.NativeImage;
    // Use the production routing and cache. Replace just the worker boundary.
    const transport = vi
      .spyOn(nativeLayoutProcess, "run")
      .mockImplementation(async ({ bitmap, width, height }) => ({
        imageWidth: width,
        imageHeight: height,
        executionProvider: "cpu",
        detections: [
          {
            labelId: 0,
            label: "text",
            box: [1, 0, 4, 3],
            score: bitmap[0] / 255,
          },
        ],
      }));
    try {
      vi.stubEnv("MANGA_TRANSLATOR_BUBBLE_LAYOUT_BACKEND", "native");
      writeFileSync(modelPath, "v1");
      const detect = () =>
        detectKoharuPageLayout({
          imagePath: "original.png",
          originalCrop,
          modelPath,
          providerPreference: ["cpu"],
        });
      const first = await detect();
      first.detections[0].box[0] = 3;
      expect((await detect()).detections[0]).toMatchObject({
        box: [1, 0, 4, 3],
        score: 1,
      });
      expect(transport).toHaveBeenCalledTimes(1);
      bitmap[0] = 51;
      expect((await detect()).detections[0].score).toBe(0.2);
      expect(transport).toHaveBeenCalledTimes(2);
    } finally {
      transport.mockRestore();
      vi.unstubAllEnvs();
      folder.remove();
    }
  });
  it("routes the prepared page through the isolated WASM worker", async () => {
    const loadImage = vi.fn(
      async () =>
        ({
          getSize: () => ({ width: 1200, height: 1800 }),
        }) as Electron.NativeImage,
    );
    const prepareImage = vi.fn(() => ({
      imageWidth: 1200,
      imageHeight: 1800,
      rgbChw: new Float32Array(3),
    }));
    const resolveBackend = vi.fn(() => "wasm-worker" as const);
    const runWasmInference = vi.fn(async () => ({
      imageWidth: 1200,
      imageHeight: 1800,
      detections: [],
      executionProvider: "wasm" as const,
    }));
    const signal = new AbortController().signal;
    const result = await detectKoharuPageLayout(
      {
        imagePath: "page.png",
        modelPath: "koharu.onnx",
        signal,
      },
      {
        loadImage,
        prepareImage,
        resolveBackend,
        runWasmInference,
        runNativeInference: vi.fn(),
      },
    );

    expect(loadImage).toHaveBeenCalledWith("page.png", undefined);
    expect(runWasmInference).toHaveBeenCalledWith({
      modelPath: "koharu.onnx",
      imageWidth: 1200,
      imageHeight: 1800,
      rgbChw: expect.any(Float32Array),
      signal,
    });
    expect(result.executionProvider).toBe("wasm");
  });
  it("passes only the original crop pixels and model settings to the native process", async () => {
    const bitmap = Buffer.alloc(32, 91);
    const originalCrop = {
      getSize: () => ({ width: 4, height: 2 }),
      toBitmap: () => bitmap,
    } as Electron.NativeImage;
    const runNativeInference = vi.fn(async () => ({
      imageWidth: 4,
      imageHeight: 2,
      detections: [],
    }));
    const loadImage = vi.fn(),
      prepareImage = vi.fn(),
      runWasmInference = vi.fn();
    const signal = new AbortController().signal;
    const onAssetProgress = vi.fn();
    await detectKoharuPageLayout(
      {
        imagePath: "original.jpg",
        originalCrop,
        onAssetProgress,
        modelPath: "model.onnx",
        directMl: { computeGpuIndex: 1 },
        providerPreference: ["dml", "cpu"],
        signal,
      },
      {
        resolveBackend: () => "native",
        runNativeInference,
        runWasmInference,
        loadImage,
        prepareImage,
      },
    );
    expect(runNativeInference).toHaveBeenCalledWith(
      {
        bitmap,
        width: 4,
        height: 2,
        modelPath: "model.onnx",
        directMl: { computeGpuIndex: 1 },
        providerPreference: ["dml", "cpu"],
      },
      signal,
      onAssetProgress,
    );
    for (const unused of [prepareImage, loadImage, runWasmInference])
      expect(unused).not.toHaveBeenCalled();
  });
});
