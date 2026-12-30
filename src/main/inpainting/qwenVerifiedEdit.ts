import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { nativeImage } from "electron";
import type {
  FluxWorkerRequest,
  FluxWorkerCropResult,
} from "./fluxWorkerTypes";
import {
  writeNativeCrop,
  withNativeCropStencil,
  verifyQwenCrop,
  UnverifiedQwenCropError,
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
  guidedSoundStencil?: Uint8Array,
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
        guidedSoundStencil,
      );
    signal.throwIfAborted();
    await rename(staged.output, request.output);
    return result;
  } finally {
    await rm(staged.output, { force: true });
  }
}

type StrokeScore = {
  dark: number;
  bright: number;
  retained: number;
  white: number;
  pairs: number;
  matched: number;
  contrast: number;
  colour: number;
  changed: boolean;
};

// A denoised copy can change thousands of pixels without moving the pen.
// Compare both sides of the same dark-to-light edge, entirely within the ink.
function measureEdges(
  inputs: Inputs,
  result: Buffer,
  i: number,
  score: StrokeScore,
  steps: number[],
) {
  const { width, original, stencil } = inputs;
  for (const step of steps) {
    const j = i + step;
    if (!stencil[j] || original[4 * j + 1] <= 220) continue;
    if (Math.abs(step) === 3 && Math.floor(j / width) !== Math.floor(i / width))
      continue;
    score.pairs++;
    if (result[4 * i + 1] < 96 && result[4 * j + 1] > 188) score.matched++;
  }
}

function scoreStroke(score: StrokeScore, a: Buffer, b: Buffer, k: number) {
  const blue = a[k],
    green = a[k + 1],
    red = a[k + 2],
    v = b[k + 1];
  if (Math.max(blue, green, red) - Math.min(blue, green, red) > 12)
    score.colour++;
  if (Math.abs(green - v) >= 128) score.contrast++;
  if (
    Math.abs(blue - b[k]) + Math.abs(green - v) + Math.abs(red - b[k + 2]) >=
    8
  )
    score.changed = true;
  if (green < 64) {
    score.dark++;
    if (v < 96) score.retained++;
  }
  if (green > 220) {
    score.bright++;
    if (v > 188) score.white++;
  }
}

export function copiedSound(inputs: Inputs, result: Buffer, owner: Uint8Array) {
  const { stencil, width, original } = inputs;
  const steps = [-3, 3, -3 * width, 3 * width];
  const score: StrokeScore = {
    dark: 0,
    bright: 0,
    retained: 0,
    white: 0,
    pairs: 0,
    matched: 0,
    contrast: 0,
    colour: 0,
    changed: false,
  };
  let count = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    const k = 4 * i;
    if (!owner[i] || original[k + 3] !== 255 || result[k + 3] !== 255)
      return false;
    scoreStroke(score, original, result, k);
    if (original[k + 1] < 64) measureEdges(inputs, result, i, score, steps);
    count++;
  }
  if (!preservedPrint(score, count)) return false;
  return score.changed ? "copied" : "unchanged";
}
function preservedPrint(s: StrokeScore, n: number) {
  return (
    // Use the same minimum area as isLargeIllustratedPrint.
    n >= 10600 &&
    s.colour <= 0.05 * n &&
    s.dark >= 0.1 * n &&
    s.bright >= 0.12 * n &&
    s.pairs >= 500 &&
    s.retained >= 0.9 * s.dark &&
    s.white >= 0.9 * s.bright &&
    s.matched >= 0.85 * s.pairs &&
    s.contrast < 0.03 * n
  );
}

// Both views start from the same decoded scan and use the same ownership.
// Each edit, including the brush alternative, must pass normal verification
// before we can inspect it. An error must leave any earlier output intact.
export async function writeReviewedSound(
  request: FluxWorkerRequest,
  inputs: Inputs,
  signal: AbortSignal,
  edit: (request: FluxWorkerRequest) => Promise<FluxWorkerCropResult>,
  read: (file: string) => Promise<Buffer>,
) {
  const owner = request.compositeOwnership;
  if (
    !owner ||
    request.speechBubble ||
    request.illustratedTitle !== "lettering"
  )
    return edit(request);
  const output = join(dirname(request.output), randomUUID() + ".png");
  const copied = async () => {
    signal.throwIfAborted();
    const pixels = await read(output);
    signal.throwIfAborted();
    return copiedSound(inputs, pixels, owner);
  };
  try {
    const staged = { ...request, output };
    let result = await edit(staged);
    if (result !== "native-paper" && (await copied()) === "copied") {
      result = await edit({ ...staged, illustratedTitle: "brush" });
      if (await copied())
        throw new UnverifiedQwenCropError(
          "효과음 원문이 남아 있습니다. 지울 범위를 확인해 주세요.",
        );
    }
    signal.throwIfAborted();
    await rename(output, request.output);
    return result;
  } finally {
    await rm(output, { force: true });
  }
}
