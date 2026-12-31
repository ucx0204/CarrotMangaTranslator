import { nativeImage } from "electron";
import { canSkipPenCheck } from "../runtimeSupport/nativeContour";
import { restoreQwenPaper } from "./qwenPaper";
import {
  finishNativeCrop,
  prepareOpaqueCropInputs,
  writeFluxCropInputs,
  type readNativeCropInputs,
} from "./fluxCropIO";
import type {
  FluxWorkerRequest,
  FluxWorkerCropResult,
} from "./fluxWorkerTypes";
import type { FluxInpaintRunnerArgs } from "./fluxEngineRunnerTypes";
import type { InpaintRunOptions } from "./inpaintingEngine";
import type { QwenControlCrop } from "./qwenControlCrop";

type Inputs = Awaited<ReturnType<typeof readNativeCropInputs>>;
export type PreparedDialogue = { inputs: Inputs; write: () => Promise<void> };
export function prepareQwenDialogue(
  worker: {
    inpaint(
      request: FluxWorkerRequest,
      signal: AbortSignal | undefined,
      verify: false,
      prepared: PreparedDialogue,
    ): Promise<FluxWorkerCropResult>;
  },
  runOptions: InpaintRunOptions,
): NonNullable<FluxInpaintRunnerArgs["prepareOpaqueCrop"]> {
  return async (crop, pixels, index) => {
    if (
      runOptions.verifySoundLettering ||
      !runOptions.speechBubbleWindows?.[index] ||
      runOptions.illustratedTitleWindows?.[index]
    )
      return;
    const inputs = await prepareOpaqueCropInputs(crop, pixels);
    if (!inputs) return;
    return {
      inpaint: (request, signal) =>
        worker.inpaint(request, signal, false, {
          inputs,
          write: () =>
            writeFluxCropInputs(
              { inputPath: request.input, maskPath: request.mask },
              crop,
              pixels,
            ),
        }),
    };
  };
}

export function finishedDialogue(
  value: Awaited<ReturnType<typeof restoreQwenDialogue>>,
): value is Exclude<FluxWorkerCropResult, void> {
  return value === "native-paper" || (!!value && "bitmap" in value);
}
export async function restoreQwenDialogue(
  request: FluxWorkerRequest,
  inputs: Inputs,
  control: QwenControlCrop | undefined,
  signal: AbortSignal,
  write?: () => Promise<void>,
) {
  signal.throwIfAborted();
  const { width, height, stencil, original } = inputs;
  const paper = restoreQwenPaper(
    original,
    stencil,
    width,
    height,
    Boolean(request.speechBubble),
    request.illustratedTitle,
  );
  // Only clean paper can finish without files. Defer both input writes
  // until another treatment or the original contour registrar needs them.
  if (!paper) {
    await write?.();
    signal.throwIfAborted();
    return;
  }
  const image = nativeImage.createFromBitmap(paper, { width, height });
  if (
    request.speechBubble &&
    control &&
    (!write || !canSkipPenCheck(width, original, stencil, paper))
  ) {
    await write?.();
    signal.throwIfAborted();
    const interrupted = await control.interruptedDialogue(
      request.input,
      request.mask,
      image,
      signal,
    );
    if (interrupted) return interrupted;
  }
  return finishNativeCrop(request, image, original, signal, true);
}
