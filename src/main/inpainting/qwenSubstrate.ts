import {
  packPriorMask,
  applyPriorMask,
} from "../runtimeSupport/nativeModelFrame";
import { substrateSide as side } from "./qwenFloatPixels";
import { restoreNativePrintWindow } from "./qwenRuledShadow";
import { restoreOverlayStock } from "./qwenOverlayStock";
import { nativeImage, type NativeImage } from "electron";
import type { PixelRect } from "./maskGeometry";
import { availableParallelism } from "node:os";
import { compactSoundCondition } from "./qwenPrintedReference";
import { restoreLightEffectGradient } from "./qwenPaperBank";
import type { IllustratedTitleHint } from "./fluxWorkerTypes";
import {
  controlConditionMask,
  nativeQwenCondition,
} from "./qwenControlReferences";
import { createQwenFloatProcess } from "./qwenFloatInference";

import { restoreUniformQwenScreen } from "./qwenUniformScreen";
import { soundPaperBoundary } from "./qwenSoundPen";

function priorFrame(
  source: NativeImage,
  mask: NativeImage,
  nativeScale: boolean,
) {
  const original = source.getSize();
  const fit = side / Math.max(original.width, original.height);
  const scale = nativeScale ? Math.min(1, fit) : fit;
  const size = {
    width: Math.max(1, Math.round(original.width * scale)),
    height: Math.max(1, Math.round(original.height * scale)),
  };
  const rgb = source.resize({ ...size, quality: "best" }).toBitmap();
  const ink = mask.resize({ ...size, quality: "best" }).toBitmap();
  packPriorMask(size.width, rgb, ink);
  return { ...size, bitmap: rgb };
}

export class QwenSubstrate {
  private readonly inference = createQwenFloatProcess<"prior">();
  constructor(private readonly weights: string) {}

  uniformPrint(input: {
    inkBounds: PixelRect | null;
    original: Buffer;
    stencil: Uint8Array;
    width: number;
    height: number;
  }) {
    const pixels = restoreUniformQwenScreen(
      input.original,
      input.stencil,
      input.width,
      input.height,
      input.inkBounds,
    );
    if (pixels)
      return nativeImage.createFromBitmap(pixels, {
        width: input.width,
        height: input.height,
      });
  }

  async restore(
    source: NativeImage,
    mask: NativeImage,
    signal: AbortSignal,
    nativeScale = false,
  ) {
    signal.throwIfAborted();
    const frame = priorFrame(source, mask, nativeScale);
    const prediction = await this.inference.run(
      {
        modelPath: this.weights,
        threads: Math.max(
          1,
          Math.min(8, Math.floor(availableParallelism() / 2)),
        ),
        kind: "prior",
        frame,
      },
      signal,
    );
    signal.throwIfAborted();
    const size = source.getSize();
    const restored = Buffer.from(
      prediction.buffer,
      prediction.byteOffset,
      prediction.byteLength,
    );
    const rgb = nativeImage
      .createFromBitmap(restored, { width: frame.width, height: frame.height })
      .resize({ ...size, quality: "best" })
      .toBitmap();
    const original = source.toBitmap();
    const stencil = mask.toBitmap();
    applyPriorMask(size.width, stencil, rgb, original);
    return nativeImage.createFromBitmap(original, size);
  }

  async restoreStencil(
    source: NativeImage,
    condition: Uint8Array,
    _prefix: string,
    signal: AbortSignal,
  ) {
    const mask = await nativeQwenCondition(condition, source.getSize());
    return this.restore(source, mask, signal);
  }

  async restoreSoundBoundary(
    hint: IllustratedTitleHint | undefined,
    inputs: Parameters<QwenSubstrate["uniformPrint"]>[0] & {
      source: NativeImage;
    },
    signal: AbortSignal,
    unlabelled = false,
  ) {
    if (!unlabelled && (typeof hint !== "string" || !hint.startsWith("sound:")))
      return;
    const boundary = soundPaperBoundary(inputs, inputs.stencil, unlabelled);
    if (!boundary) return;
    const mask = await nativeQwenCondition(
      boundary.condition,
      inputs.source.getSize(),
    );
    const prediction = await this.restore(inputs.source, mask, signal, true);
    if (boundary.confirms(prediction.toBitmap())) return prediction;
  }

  async dispose() {
    await this.inference.dispose();
  }

  restoreSelectedStock(
    hint: IllustratedTitleHint | undefined,
    source: NativeImage,
    stencil: Uint8Array,
    prefix: string,
    signal: AbortSignal,
  ) {
    const size = source.getSize();
    if (hint === "ruled-sound-shadow" || hint === "balloon-edge-reading")
      return restoreNativePrintWindow(
        source,
        stencil,
        (image, mask) => this.restore(image, mask, signal),
        hint,
      );
    if (hint === "duotone-overlay")
      return restoreOverlayStock(source, stencil, (image, mask) =>
        this.restore(image, mask, signal),
      );
    if (hint === "isolated-title-stock")
      return this.restoreStencil(
        source,
        controlConditionMask(stencil, size, false),
        prefix,
        signal,
      );
    if (typeof hint !== "string" || !hint.startsWith("sound:")) return;
    const condition = compactSoundCondition(source, stencil, true);
    if (!condition) return;
    const restored = restoreLightEffectGradient(
      source.toBitmap(),
      condition,
      size.width,
      signal,
    );
    return restored
      ? Promise.resolve(nativeImage.createFromBitmap(restored, size))
      : this.restoreStencil(source, condition, prefix, signal);
  }
}
