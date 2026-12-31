import { compactJacket } from "../runtimeSupport/nativeModelFrame";
import type { NativeImage } from "electron";
import { createQwenFloatProcess } from "./qwenFloatInference";
import { ensureQwenJacketVerifier } from "./qwenImageAssets";
import { prepareQwenAsset } from "./qwenImageProgress";
import { tryJacketSurvivors } from "../runtimeSupport/nativeArtwork";
import type { PixelRect } from "./maskGeometry";

/** The original selection remains authoritative. Only revisit a line when a
 * text probability region survives in the same place on the edited jacket. */
export class QwenJacketVerifier {
  private readonly inference = createQwenFloatProcess<"jacket">();
  private weights?: Promise<string>;
  constructor(private readonly modelDir: string) {}

  async lines(image: NativeImage, signal: AbortSignal) {
    signal.throwIfAborted();
    this.weights ??= prepareQwenAsset(
      ensureQwenJacketVerifier,
      this.modelDir,
      signal,
    ).catch((error: unknown) => {
      this.weights = undefined;
      throw error;
    });
    const modelPath = await this.weights;
    signal.throwIfAborted();
    const size = image.getSize(),
      scale = 960 / Math.max(size.width, size.height);
    const w = Math.max(32, 32 * Math.round((size.width * scale) / 32)),
      h = Math.max(32, 32 * Math.round((size.height * scale) / 32));
    const raster = image
      .resize({ width: w, height: h, quality: "best" })
      .toBitmap();
    const boxes = await this.inference.run(
      {
        modelPath,
        threads: 2,
        kind: "jacket",
        frame: { width: w, height: h, bitmap: compactJacket(w, raster) },
        target: size,
      },
      signal,
    );
    signal.throwIfAborted();
    return boxes;
  }
  async dispose() {
    this.weights = undefined;
    await this.inference.dispose();
  }
}

export function survivingJacketLines(
  original: PixelRect[],
  edited: PixelRect[],
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  const residual = new Uint8Array(width * height);
  if (
    !original.length ||
    !edited.length ||
    tryJacketSurvivors(width, original, edited, stencil, residual)
  )
    return residual;
  for (const line of edited) {
    if (
      !original.some((b) => {
        const dx = Math.max(
          0,
          Math.min(b.x + b.w, line.x + line.w) - Math.max(b.x, line.x),
        );
        const dy = Math.max(
          0,
          Math.min(b.y + b.h, line.y + line.h) - Math.max(b.y, line.y),
        );
        return dx * dy > 0.48 * Math.min(line.w * line.h, b.w * b.h);
      })
    )
      continue;
    let selected = 0;
    for (let y = line.y; y < line.y + line.h; y++)
      for (let x = line.x; x < line.x + line.w; x++)
        selected += Number(Boolean(stencil[y * width + x]));
    if (selected < 0.48 * line.w * line.h) continue;
    const pad = Math.max(
      2,
      Math.min(8, Math.round(0.14 * Math.min(line.w, line.h))),
    );
    for (
      let y = Math.max(0, line.y - pad);
      y < Math.min(height, line.y + line.h + pad);
      y++
    )
      residual.fill(
        1,
        y * width + Math.max(0, line.x - pad),
        y * width + Math.min(width, line.x + line.w + pad),
      );
  }
  return residual;
}
