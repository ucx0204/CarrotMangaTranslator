import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { nativeImage } from "electron";
import type {
  FluxWorkerRequest,
  FluxWorkerCropResult,
} from "./fluxWorkerTypes";
import {
  writeNativeCrop,
  withNativeCropStencil,
  verifyQwenCrop,
  type readNativeCropInputs,
} from "./fluxCropIO";
import { restoreQwenPaleDotPaper } from "./qwenPaleDotPaper";
import { restoreQwenPaper } from "./qwenPaper";
import type { QwenControlCrop } from "./qwenControlCrop";
import { controlConditionMask } from "./qwenControlReferences";
import {
  agreesAcrossMasks,
  restorePredictableQwenBackground,
  sampleMaskedBoundary,
  unsupportedQwenPrediction,
  verifiesQwenSubstrate,
} from "./qwenSourceContinuation";
import type { QwenSubstrate } from "./qwenSubstrate";
import { compositeQwenArtwork } from "./qwenTextArtwork";

type Inputs = Awaited<ReturnType<typeof readNativeCropInputs>>;
type Substrate = Pick<QwenSubstrate, "restoreStencil">;

export async function restoreQwenDialogue(
  request: FluxWorkerRequest,
  inputs: Inputs,
  control: QwenControlCrop | undefined,
  signal: AbortSignal,
) {
  const { width, height, stencil, original } = inputs;
  const paper = restoreQwenPaper(
    original,
    stencil,
    width,
    height,
    Boolean(request.speechBubble),
    request.illustratedTitle,
  );
  if (!paper) return;
  const image = nativeImage.createFromBitmap(paper, { width, height });
  const interrupted =
    request.speechBubble &&
    (await control?.interruptedDialogue(
      request.input,
      request.mask,
      image,
      signal,
    ));
  if (interrupted) return interrupted;
  await writeNativeCrop(request.output, image, original, signal);
  return "native-paper" as const;
}

async function maskedSubstrate(
  request: FluxWorkerRequest,
  inputs: Inputs,
  condition: Uint8Array,
  substrate: Substrate | undefined,
  signal: AbortSignal,
) {
  const prior = await substrate?.restoreStencil(
    inputs.source,
    condition,
    request.input,
    signal,
  );
  if (!prior) return;
  const { original, stencil, width, height } = inputs;
  const evidence = prior.toBitmap();
  const weights = Float32Array.from(stencil, (ink, i) =>
    Number(!!ink && original[4 * i + 3] === 255),
  );
  return {
    evidence,
    pixels: compositeQwenArtwork(
      original,
      evidence,
      stencil,
      width,
      height,
      weights,
    ),
  };
}

async function sourceEdit(
  request: FluxWorkerRequest,
  inputs: Inputs,
  substrate: Substrate | undefined,
  signal: AbortSignal,
) {
  const boundary = sampleMaskedBoundary(inputs);
  if (!boundary) return;
  const pixels =
    restoreQwenPaleDotPaper(inputs, boundary) ??
    restorePredictableQwenBackground(inputs, boundary);
  if (pixels) return { pixels, verified: true };
  const prior = await maskedSubstrate(
    request,
    inputs,
    boundary.wide,
    substrate,
    signal,
  );
  if (!prior) return;
  const verified =
    !prior.pixels.equals(inputs.original) &&
    verifiesQwenSubstrate(inputs, prior.evidence, boundary.collar) &&
    !unsupportedQwenPrediction(inputs, prior.pixels);
  const stable =
    verified &&
    substrate &&
    (await confirmsWiderMask(
      request,
      inputs,
      substrate,
      signal,
      prior.evidence,
      boundary,
    ));
  return { pixels: prior.pixels, verified: Boolean(stable) };
}

async function confirmsWiderMask(
  request: FluxWorkerRequest,
  inputs: Inputs,
  substrate: Substrate,
  signal: AbortSignal,
  evidence: Buffer,
  boundary: NonNullable<ReturnType<typeof sampleMaskedBoundary>>,
) {
  // A thin collar alone can be reconstructed by copying its edge even when
  // an entire corner or screentone band disappears deeper under a glyph.
  const broad = sampleMaskedBoundary(inputs, 10);
  if (!broad || broad.collar.length < boundary.collar.length + 32) return false;
  const trial = await substrate.restoreStencil(
    inputs.source,
    broad.wide,
    request.input,
    signal,
  );
  const deeper = trial.toBitmap();
  return (
    verifiesQwenSubstrate(inputs, deeper, broad.collar) &&
    agreesAcrossMasks(evidence, deeper, boundary.active)
  );
}

/** A narrow conditioning mask may omit the printed outline. Use the larger
 * area assigned by the page compositor to locate genuine background. A cheap
 * fill is only allowed to touch the narrower ink when every intervening pixel
 * already agrees with the reconstructed print. */
function predictableOwnedInk(inputs: Inputs, owned: Inputs) {
  const pixels = restorePredictableQwenBackground(owned);
  if (!pixels) return;
  for (let i = 0; i < owned.stencil.length; i++) {
    if (!owned.stencil[i] || inputs.stencil[i]) continue;
    const offset = 4 * i;
    for (let channel = 0; channel < 3; channel++) {
      if (
        Math.abs(pixels[offset + channel] - inputs.original[offset + channel]) >
        12
      )
        return;
    }
    pixels.writeUInt32LE(inputs.original.readUInt32LE(offset), offset);
  }
  return pixels;
}

/** Check the actual composited image before replacing a previously completed crop. */
export async function writeVerifiedQwenEdit(
  request: FluxWorkerRequest,
  inputs: Inputs,
  control: QwenControlCrop | undefined,
  native: Substrate | undefined,
  signal: AbortSignal,
  edit: (staged: FluxWorkerRequest) => Promise<FluxWorkerCropResult>,
) {
  const substrate = control?.substrate ?? native;
  const ownership = request.compositeOwnership;
  const verification = ownership
    ? withNativeCropStencil(inputs, ownership)
    : inputs;
  const source = ownership
    ? { pixels: predictableOwnedInk(inputs, verification), verified: true }
    : await sourceEdit(request, inputs, substrate, signal);
  if (source?.verified && source.pixels) {
    const image = nativeImage.createFromBitmap(
      source.pixels,
      inputs.source.getSize(),
    );
    await writeNativeCrop(request.output, image, inputs.original, signal);
    return "native-paper" as const;
  }
  const fallback = async () =>
    source?.pixels ??
    (
      await maskedSubstrate(
        request,
        verification,
        controlConditionMask(verification.stencil, verification, false),
        substrate,
        signal,
      )
    )?.pixels;
  const staged = {
    ...request,
    output: request.output + "." + randomUUID() + ".png",
  };
  try {
    let result = await edit(staged);
    if (request.illustratedTitle === "brush")
      await control?.registration.applyNativeDetail(
        "qwen-motion-lines.py",
        request.input,
        request.mask,
        staged.output,
        signal,
      );
    if (result !== "native-paper")
      result = await verifyQwenCrop(
        staged.output,
        verification,
        fallback,
        signal,
        ownership,
      );
    signal.throwIfAborted();
    await rename(staged.output, request.output);
    return result;
  } finally {
    await rm(staged.output, { force: true });
  }
}
