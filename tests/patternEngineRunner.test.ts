import { describe, expect, it, vi } from "vitest";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";

describe("runPatternInpaintingEngine", () => {
  it("requires an engine only when a real page window needs work", async () => {
    const maskContext = createEmptyPatternMaskContext(32, 32);
    const request = {
      maskContext,
      bitmap: Buffer.alloc(32 * 32 * 4),
      width: 32,
      height: 32,
    };
    await expect(runPatternInpaintingEngine(request)).resolves.toBeUndefined();
    maskContext.inpaintWindows.push({ x: 0, y: 0, w: 32, h: 32 });
    await expect(runPatternInpaintingEngine(request)).rejects.toThrow("엔진");
  });
  it.each(["flux-klein", "qwen-image-2.1", "codex"] as const)(
    "keeps %s windows aligned with their owned masks",
    async (model) => {
      const inpaint = vi.fn().mockResolvedValue(undefined);
      const engine: InpaintingEngine = {
        model,
        backend: "cuda-native",
        runtimePath: "/tmp/runtime",
        runRootDir: "/tmp/run",
        inpaint,
        async dispose() {},
      };
      const context = createEmptyPatternMaskContext(40, 20);
      const windows = [
        { x: 0, y: 0, w: 20, h: 20 },
        { x: 20, y: 0, w: 20, h: 20 },
      ];
      const masks = windows.map((bounds) => ({
        bounds,
        data: new Uint8Array(bounds.w * bounds.h).fill(1),
      }));
      context.inpaintWindows = windows;
      context.inpaintWindowMasks = masks;
      context.inpaintCompositeMasks = masks;
      context.inpaintCompositeFeatherPx = [0, 0];
      context.inpaintWindowConstraints = [null, null];
      context.inpaintWindowGroupIds = [[], []];
      context.inpaintSpeechBubbleWindows = [true, false];

      const decodeFallback = async () => null;
      await runPatternInpaintingEngine({
        sourceImagePath: "original.png",
        inputImagePath: "derived.png",
        decodeFallback,
        bitmap: Buffer.alloc(40 * 20 * 4),
        engine,
        height: 20,
        maskContext: context,
        width: 40,
      });

      expect(inpaint).toHaveBeenCalledOnce();
      const passedWindows = inpaint.mock.calls[0]?.[4];
      const runOptions = inpaint.mock.calls[0]?.[5];
      expect(runOptions).toMatchObject({
        sourceImagePath: "original.png",
        inputImagePath: "derived.png",
        decodeFallback,
        requirePixelChange: false,
      });
      expect(passedWindows).toEqual(windows);
      expect(passedWindows).toHaveLength(runOptions.windowMasks.length);
      expect(runOptions.codexMaskMode).toBe(
        model === "codex" ? "region" : undefined,
      );
      expect(runOptions.compositeMasks).toEqual(
        model === "codex" ? undefined : masks,
      );
      expect(runOptions.compositeConstraints).toBeUndefined();
      expect(runOptions.recordCompositeChanges).toBe(
        model === "codex" ? undefined : true,
      );
      expect(runOptions.speechBubbleWindows).toEqual(
        model === "codex" ? undefined : [true, false],
      );
    },
  );
});
