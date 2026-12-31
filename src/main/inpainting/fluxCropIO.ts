import {
  tryFrameOpacity,
  tryFrameStencil,
} from "../runtimeSupport/nativeModelFrame";
import { restoreMirroredFrameCorner } from "./qwenFrameCorner";
import { matchCoverStock } from "./qwenCoverStock";
import type { FluxWindowProcessArgs } from "./fluxEngineRunnerTypes";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { nativeImage } from "electron";
import { setImmediate as yieldToMain } from "node:timers/promises";
import type { FluxCropInput, FluxPreparedCrop } from "./fluxCropTiling";
import {
  maskBoundsInRect,
  nativeImageFromMask,
  readGeneratedBitmap,
  writePngFromBitmap,
  writePngFromMask,
} from "./imageRaster";
import { suppressInventedFluxBalloon } from "./fluxInventedBalloon";
import { restoreFluxFlatBackground } from "./fluxFlatBackground";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { constrainPrintChroma, measurePrintChroma } from "./qwenPrintChroma";
import { unsupportedQwenPrediction } from "./qwenSourceContinuation";
import { recoverQwenPaperInsideBorder } from "./qwenBalloonPaper";

export async function readNativeCropInputs(
  inputPath: string,
  maskPath: string,
) {
  const source = nativeImage.createFromBuffer(await readFile(inputPath));
  const mask = nativeImage.createFromBuffer(await readFile(maskPath));
  return validateNativeCrop(source, mask);
}

/** An opaque, unscaled native crop has no premultiplied alpha to round-trip.
 * Retain the same image builders, size checks and private bitmap snapshots. */
export async function prepareOpaqueCropInputs(
  crop: FluxCropInput,
  bitmap: Buffer,
) {
  const {
    paddedBounds: { w, h },
    processSize,
    localMask,
  } = crop;
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w <= 0 ||
    h <= 0 ||
    w !== processSize.width ||
    h !== processSize.height ||
    bitmap.length !== 4 * w * h ||
    localMask.length !== w * h
  )
    return;
  if (!opaquePixels(bitmap)) return;
  const source = nativeImage.createFromBitmap(bitmap, { width: w, height: h });
  if (source.isEmpty()) return;
  const mask = await nativeImageFromMask(localMask, w, h, processSize);
  // Let the caller observe cancellation before starting inference, as it
  // would after waiting for the file writes.
  await yieldToMain();
  return validateNativeCrop(source, mask);
}

function opaquePixels(bitmap: Buffer) {
  const native = tryFrameOpacity(bitmap);
  if (native !== undefined) return native;
  for (let p = 3; p < bitmap.length; p += 4)
    if (bitmap[p] !== 255) return false;
  return true;
}
function validateNativeCrop(
  source: Electron.NativeImage,
  mask: Electron.NativeImage,
) {
  const { width, height } = source.getSize();
  if (
    source.isEmpty() ||
    mask.isEmpty() ||
    width !== mask.getSize().width ||
    height !== mask.getSize().height
  )
    throw new Error("Qwen 원본과 지우기 마스크의 크기가 일치하지 않습니다.");
  const bitmap = mask.toBitmap();
  const stencil = new Uint8Array(width * height);
  if (!tryFrameStencil(bitmap, width, stencil)) {
    for (let i = 0; i < stencil.length; i++)
      stencil[i] = bitmap[i * 4] > 127 ? 255 : 0;
  }
  return withNativeCropStencil(
    { source, width, height, original: source.toBitmap() },
    stencil,
  );
}

export function withNativeCropStencil(
  crop: {
    source: Electron.NativeImage;
    width: number;
    height: number;
    original: Buffer;
  },
  stencil: Uint8Array,
) {
  const inkBounds = maskBoundsInRect(stencil, crop.width, {
    x: 0,
    y: 0,
    w: crop.width,
    h: crop.height,
  });
  return { ...crop, stencil, inkBounds };
}

export async function writeNativeCrop(
  output: string,
  image: Electron.NativeImage,
  original: Buffer,
  signal: AbortSignal,
  finish?: (staged: string) => Promise<unknown> | undefined,
) {
  signal.throwIfAborted();
  const staged = output + "." + randomUUID() + ".png";
  try {
    const palette = measurePrintChroma(original);
    const size = image.getSize();
    if (finish) {
      await writeFile(staged, image.toPNG());
      await finish(staged);
      if (palette)
        await constrainFinishedPrint(staged, size, original, palette);
    } else {
      const pixels = palette && image.toBitmap();
      const result =
        pixels && palette && constrainPrintChroma(original, pixels, palette)
          ? nativeImage.createFromBitmap(pixels, size)
          : image;
      await writeFile(staged, result.toPNG());
    }
    signal.throwIfAborted();
    await rename(staged, output);
  } finally {
    await rm(staged, { force: true });
  }
}

async function constrainFinishedPrint(
  staged: string,
  size: { width: number; height: number },
  original: Buffer,
  palette: NonNullable<ReturnType<typeof measurePrintChroma>>,
) {
  const pixels = await readGeneratedBitmap(staged, size.width, size.height);
  if (constrainPrintChroma(original, pixels, palette))
    await writePngFromBitmap(staged, pixels, size.width, size.height, size);
}

export class UnverifiedQwenCropError extends Error {}

// A sound that crosses a balloon rim can have several different backgrounds
// inside its wide guide. The exposed edge of that guide alone may be entirely
// white. An unchanged pixel outside the original lettering also samples
// the background. Keep every edit and every original stroke under the same
// verifier, without changing the compositor's ownership or source stencil.
function supportedByUnchangedMargin(
  inputs: Awaited<ReturnType<typeof readNativeCropInputs>>,
  pixels: Buffer,
  strokes: Uint8Array,
) {
  const { original, stencil } = inputs;
  let owned = 0,
    exposed = 0;
  const active = Uint8Array.from(stencil);
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    owned++;
    if (
      strokes[i] ||
      original.readUInt32LE(i * 4) !== pixels.readUInt32LE(i * 4)
    )
      continue;
    exposed++;
    active[i] = 0;
  }
  return (
    exposed >= Math.max(24, 0.1 * owned) &&
    !unsupportedQwenPrediction(withNativeCropStencil(inputs, active), pixels)
  );
}

export async function verifyQwenCrop(
  output: string,
  inputs: Awaited<ReturnType<typeof readNativeCropInputs>>,
  fallback: () => Promise<Buffer | undefined>,
  signal: AbortSignal,
  ownership?: Uint8Array,
  guidedSoundStencil?: Uint8Array,
) {
  const { width, height, original } = inputs;
  const pixels = await readGeneratedBitmap(output, width, height, {
    width,
    height,
  });
  if (ownership) {
    // The compositor keeps the original outside the owned core. Score the
    // candidate against that same background, including its exposed edges.
    for (let i = 0; i < ownership.length; i++) {
      if (!ownership[i])
        pixels.writeUInt32LE(original.readUInt32LE(4 * i), 4 * i);
    }
  }
  if (!unsupportedQwenPrediction(inputs, pixels)) return;
  if (
    guidedSoundStencil &&
    supportedByUnchangedMargin(inputs, pixels, guidedSoundStencil)
  )
    return;
  let repair = await fallback();
  if (!repair || unsupportedQwenPrediction(inputs, repair))
    repair = recoverQwenPaperInsideBorder(
      original,
      inputs.stencil,
      width,
      height,
    );
  if (!repair)
    throw new UnverifiedQwenCropError(
      "주변 그림과 일치하는 원문 제거 결과를 얻지 못했습니다.",
    );
  const image = nativeImage.createFromBitmap(repair, { width, height });
  await writeNativeCrop(output, image, original, signal);
  return "native-paper" as const;
}

export function readFluxWindowCandidates(
  input: string | Buffer,
  args: FluxWindowProcessArgs,
  crop: FluxPreparedCrop,
  nativePaper: boolean,
) {
  return readFluxCropCandidates(input, {
    source: args.sourceBitmap,
    crop: crop.paddedBounds,
    expected:
      args.cropStrategy === "worker-resize" ? undefined : crop.processSize,
    nativeFlux: args.cropStrategy !== "worker-resize",
    constraint: args.runOptions.compositeConstraints?.[args.index] ?? null,
    speechBubble: args.runOptions.speechBubbleWindows?.[args.index],
    crossesBalloon:
      args.runOptions.windowMasks?.[args.index]?.ideogramPrint === "balloon",
    registeredLettering:
      args.runOptions.illustratedTitleWindows?.[args.index] === "lettering",
    core: args.compositeMasks?.[args.index],
    nativePaper,
    width: args.width,
    height: args.height,
  });
}

export async function readFluxCropCandidates(
  input: string | Buffer,
  options: {
    source: Buffer;
    crop: FluxPreparedCrop["paddedBounds"];
    constraint: InpaintingWindowMask | null;
    width: number;
    height: number;
    speechBubble?: boolean;
    crossesBalloon?: boolean;
    registeredLettering?: boolean;
    expected?: { width: number; height: number };
    nativeFlux?: boolean;
    core?: InpaintingWindowMask;
    nativePaper?: boolean;
  },
): Promise<{ generated: Buffer; contextGenerated: Buffer }> {
  const contextGenerated =
    typeof input === "string"
      ? await readGeneratedBitmap(
          input,
          options.crop.w,
          options.crop.h,
          options.expected,
        )
      : input;
  // The two sides of a balloon rim are different surfaces. Flattening the
  // verified edit to its dominant interior tone also erases the outline.
  if (options.nativePaper || options.crossesBalloon)
    return { generated: contextGenerated, contextGenerated };
  const generated = options.speechBubble
    ? Buffer.from(contextGenerated)
    : contextGenerated;
  restoreFluxFlatBackground(
    { ...options, generated },
    options.speechBubble ? contextGenerated : undefined,
  );
  return {
    // The illustrated lettering edit has already registered outlines against
    // the original. Its enclosed white shapes can be leaves or garment folds.
    generated: options.registeredLettering
      ? generated
      : suppressInventedFluxBalloon({ ...options, generated }),
    contextGenerated,
  };
}

export function resolveFluxCropPaths(
  runDir: string,
  index: number,
  tileIndex: number,
): { inputPath: string; maskPath: string; outputPath: string } {
  const stem = `${index}-${tileIndex}`;
  return {
    inputPath: join(runDir, `input-${stem}.png`),
    maskPath: join(runDir, `mask-${stem}.png`),
    outputPath: join(runDir, `output-${stem}.png`),
  };
}

export async function writeFluxCropInputs(
  paths: { inputPath: string; maskPath: string },
  crop: FluxCropInput,
  cropBitmap: Buffer,
): Promise<void> {
  await writePngFromBitmap(
    paths.inputPath,
    cropBitmap,
    crop.paddedBounds.w,
    crop.paddedBounds.h,
    crop.processSize,
  );
  await writePngFromMask(
    paths.maskPath,
    crop.localMask,
    crop.paddedBounds.w,
    crop.paddedBounds.h,
    crop.processSize,
  );
}

export function matchIllustratedCrop(
  args: FluxWindowProcessArgs,
  crop: FluxPreparedCrop,
  generated: Buffer,
) {
  const hint = args.runOptions.illustratedTitleWindows?.[args.index];
  const core = args.compositeMasks?.[args.index];
  if (hint === true && core && args.cropStrategy === "worker-resize")
    matchCoverStock(
      args.sourceBitmap,
      args.width,
      generated,
      crop.paddedBounds,
      core,
    );
  if (
    args.cropStrategy === "worker-resize" &&
    !args.runOptions.speechBubbleWindows?.[args.index] &&
    (!hint || (typeof hint === "string" && hint.startsWith("sound:")))
  )
    restoreMirroredFrameCorner({
      source: args.sourceBitmap,
      width: args.width,
      height: args.height,
      crop: crop.paddedBounds,
      selected: crop.localMask,
      generated,
    });
}
