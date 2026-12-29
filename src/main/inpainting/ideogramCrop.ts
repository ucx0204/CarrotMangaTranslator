import { nativeImage } from "electron";
import type { IdeogramEdit } from "../application/ideogramEdit";
import type { FluxWorkerRequest } from "./fluxWorkerTypes";
import {
  readNativeCropInputs,
  UnverifiedQwenCropError,
  writeNativeCrop,
  withNativeCropStencil,
} from "./fluxCropIO";
import { restoreUniformQwenScreen } from "./qwenUniformScreen";
import { restoreQwenDialogue, writeVerifiedQwenEdit } from "./qwenVerifiedEdit";
import {
  prepareIdeogramFrame,
  prepareIdeogramGlowFrame,
} from "./ideogramFrame";
import {
  calibrateIdeogramCrop,
  restoreSolidPaper,
  restoreSoundPaper,
} from "./ideogramPaper";
import { ideogramGlowReference, retainedIdeogramGlow } from "./ideogramGlow";
import { matchIdeogramWhiteHalo } from "./ideogramWhiteHalo";
import { restoreCaptionOpacity } from "./ideogramCaptionOpacity";
import { inkMargin } from "./ideogramInk";

type IdeogramCrop = Awaited<ReturnType<typeof readNativeCropInputs>>;
type Edit = (job: IdeogramEdit) => Promise<Buffer>;
const guideBudget = 768 * 448;

function erasePrompt(guide: boolean) {
  const instruction = guide
    ? "Remove the lettering from image 1. Image 2 marks the lettering with bright green. Restore the original manga background across the marked sections, including the original lines and tone. Use the original colors and framing. The result has no letters or green marks."
    : "Remove all text and sound effects in image 1, including the punctuation, outlines, drop shadows and any lettering fragments. Continue the hidden artwork seamlessly across the lettering. Leave a clean background with no new letters or symbols.";
  return {
    instruction_caption: {
      high_level_instruction: instruction,
      content_change_instructions: [{ type: "text_remove", desc: instruction }],
      content_that_stay_the_same: [
        {
          type: "background_reference",
          desc: "Continue the visible lines, textures and tones across the missing regions without changing their positions, widths, spacing or direction.",
        },
      ],
      style_change_instructions: [],
      style_that_stay_the_same: [
        {
          type: "style_reference",
          desc: "Match the original manga line quality and colors exactly.",
        },
      ],
    },
  };
}

function soundReading(hint: FluxWorkerRequest["illustratedTitle"]) {
  return typeof hint === "string" && hint.startsWith("sound:");
}

function guideForSound(request: FluxWorkerRequest, inputs: IdeogramCrop) {
  const { width, height, stencil } = inputs;
  const { illustratedTitle, compositeOwnership: owner } = request;
  if (width * height > guideBudget || !soundReading(illustratedTitle))
    return false;
  if (!owner) return true;
  // A verified narrow outline may own an extra antialiased edge. Guide the
  // model with only its core. Other ownership arrangements use one view.
  const edge = inkMargin(inputs).outer;
  return (
    owner.length === stencil.length &&
    owner.every((v, i) => (v ? !!edge[i] : !stencil[i]))
  );
}

function unmarkedPrint(request: FluxWorkerRequest, guide: boolean) {
  return !guide && !request.speechBubble && !request.illustratedTitle;
}
function modelOwnership(request: FluxWorkerRequest) {
  // A manual title frame limits verification and writing, not conditioning.
  return request.ideogramPrint === "framed-title"
    ? undefined
    : request.compositeOwnership;
}
function modelReference(
  request: FluxWorkerRequest,
  crop: IdeogramCrop,
  guide: boolean,
) {
  if (!unmarkedPrint(request, guide)) return crop;
  const pixels = ideogramGlowReference(crop);
  if (!pixels) return crop;
  const { width, height } = crop;
  return {
    ...crop,
    source: nativeImage.createFromBitmap(pixels, { width, height }),
  };
}

function finishGlow(
  base: IdeogramCrop,
  reference: IdeogramCrop,
  decoded: Buffer,
  pixels: Buffer,
  edgeTone: boolean,
  signal: AbortSignal,
) {
  if (reference === base) return pixels;
  if (retainedIdeogramGlow(base, pixels))
    throw new UnverifiedQwenCropError(
      "주변 그림과 일치하는 원문 제거 결과를 얻지 못했습니다.",
    );
  return edgeTone
    ? pixels
    : matchIdeogramWhiteHalo(base, decoded, pixels, signal, "dark");
}

function sampleFrame(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  retry: boolean,
) {
  const guide = retry || guideForSound(request, inputs);
  const owner = modelOwnership(request);
  const base =
    owner && (retry || !guide) ? withNativeCropStencil(inputs, owner) : inputs;
  const budget = Math.min(request.maxPixels, guide ? guideBudget : 1024 * 768);
  const reference = modelReference(request, base, guide);
  const { refs, width, height, decode } =
    reference === base
      ? prepareIdeogramFrame(base, budget, guide)
      : prepareIdeogramGlowFrame(reference, budget);
  // Independent keylines use one mask for prediction and writing, so the
  // runner omits the redundant ownership bitmap for these rows.
  const edgeTone =
    (owner || request.ideogramPrint === "keyline") &&
    unmarkedPrint(request, guide);
  return {
    guide,
    owner,
    base,
    reference,
    refs,
    width,
    height,
    decode,
    edgeTone,
  };
}

async function sample(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  signal: AbortSignal,
  edit: Edit,
  retry: boolean,
) {
  const {
    guide,
    owner,
    base,
    reference,
    refs,
    width,
    height,
    decode,
    edgeTone,
  } = sampleFrame(request, inputs, retry);
  const png = await edit({
    refs,
    width,
    height,
    prompt: erasePrompt(guide),
    steps: 12,
    seed: retry ? 43 : 42,
    signal,
  });
  signal.throwIfAborted();
  const decoded = decode(png);
  const pixels = calibrateIdeogramCrop(
    base,
    decoded,
    guide ? (owner ?? base.stencil) : undefined,
    edgeTone ? { signal } : undefined,
  );
  if (request.speechBubble) restoreCaptionOpacity(base, decoded, pixels);
  const calibrated =
    edgeTone && request.ideogramPrint === "glow"
      ? matchIdeogramWhiteHalo(base, decoded, pixels, signal)
      : pixels;
  const result = finishGlow(
    base,
    reference,
    decoded,
    calibrated,
    edgeTone,
    signal,
  );
  if (owner && !request.speechBubble && soundReading(request.illustratedTitle))
    restoreSoundPaper(inputs, owner, result);
  const image = nativeImage.createFromBitmap(result, {
    width: base.width,
    height: base.height,
  });
  await writeNativeCrop(request.output, image, base.original, signal);
}

// A missed brush or sound may fail the normal background check. Give the
// same engine one marked view of the approved area. The verifier and final
// write mask stay exactly the same, including on the second attempt.
function canGuideAgain(request: FluxWorkerRequest, inputs: IdeogramCrop) {
  const hint = request.illustratedTitle;
  const owner = modelOwnership(request);
  return (
    !request.speechBubble &&
    !request.ideogramPrint &&
    (hint === "brush" || soundReading(hint)) &&
    inputs.width * inputs.height <= guideBudget &&
    owner?.length === inputs.stencil.length &&
    inputs.stencil.every((v, i) => !v || !!owner[i]) &&
    !guideForSound(request, inputs)
  );
}

export function inpaintIdeogramCrop(edit: Edit, prepared?: IdeogramCrop) {
  return async (
    request: FluxWorkerRequest,
    signal: AbortSignal = new AbortController().signal,
  ) => {
    signal.throwIfAborted();
    const inputs =
      prepared ?? (await readNativeCropInputs(request.input, request.mask));
    const { width, height, stencil, original, inkBounds } = inputs;
    const paper =
      restoreUniformQwenScreen(original, stencil, width, height, inkBounds) ??
      (!modelOwnership(request) ? restoreSolidPaper(inputs) : undefined);
    if (paper) {
      await writeNativeCrop(
        request.output,
        nativeImage.createFromBitmap(paper, { width, height }),
        original,
        signal,
      );
      return "native-paper" as const;
    }
    const dialogue = await restoreQwenDialogue(
      request,
      inputs,
      undefined,
      signal,
    );
    if (dialogue === "native-paper") return dialogue;
    const attempt = (retry: boolean) =>
      writeVerifiedQwenEdit(
        request,
        inputs,
        undefined,
        undefined,
        signal,
        (staged) => sample(staged, inputs, signal, edit, retry),
        retry && soundReading(request.illustratedTitle) ? stencil : undefined,
      );
    try {
      return await attempt(false);
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(error instanceof UnverifiedQwenCropError) ||
        !canGuideAgain(request, inputs)
      )
        throw error;
      return attempt(true);
    }
  };
}
