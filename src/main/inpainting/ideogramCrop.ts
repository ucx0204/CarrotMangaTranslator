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
import { retainedCaptionTint } from "./ideogramCaptionTint";
import {
  retainedCaption,
  retainedAside,
  retainedRim,
  visibleGuide,
  captionTone,
} from "./ideogramCaptionResidue";
import { prepareHollowReference } from "./ideogramHollowInk";
import {
  copiedSound,
  restoreQwenDialogue,
  writeVerifiedQwenEdit,
} from "./qwenVerifiedEdit";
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
import { inkMargin, preserveScreenMargin } from "./ideogramInk";

type IdeogramCrop = Awaited<ReturnType<typeof readNativeCropInputs>>;
type Edit = (job: IdeogramEdit) => Promise<Buffer>;
const guideBudget = 768 * 448;

function erasePrompt(
  guide: boolean,
  mode: Conditioning | undefined,
  balloon: boolean,
) {
  const instruction =
    mode === "preserve"
      ? "Erase only the lettering and punctuation from the picture, including outlined letters. Keep all of the speech bubbles, shapes and their original gradient or pattern. Reconstruct the exact original background, outlines and screentones behind the text. No text."
      : balloon
        ? "Keep all the speech balloons in this monochrome manga panel. Make every speech balloon completely blank and empty with the same white interior, leaving their exact thin black outlines and all surrounding manga artwork intact. Erase the lettering and punctuation, including outlined lettering crossing the borders. Do not remove any speech bubble."
        : mode === "caption"
          ? "Restore the missing parts of the ink drawing in image 1. Image 2 shows the damaged areas in green. Reconnect interrupted lines, screentones and object contours. Preserve the original details and the positioning of all visible artwork. Do not draw any letters or green areas."
          : guide
            ? "Remove the lettering from image 1. Image 2 marks the lettering with bright green. Restore the original manga background across the marked sections, including the original lines and tone. Use the original colors and framing. The result has no letters or green marks."
            : "Remove all text and sound effects in image 1, including the punctuation, outlines, drop shadows and any lettering fragments. Continue the hidden artwork seamlessly across the lettering. Leave a clean background with no new letters or symbols.";
  return {
    instruction_caption: {
      high_level_instruction: instruction,
      content_change_instructions: [{ type: "text_remove", desc: instruction }],
      content_that_stay_the_same: [
        {
          type: "background_reference",
          desc:
            balloon || mode === "preserve"
              ? "Every speech bubble stays exactly the same shape, outline, background color and position. All of the original line art outside it remains the same."
              : "Continue the visible lines, textures and tones across the missing regions without changing their positions, widths, spacing or direction.",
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

// The model can trace a small reading again when conditioned on the full
// scan. Cover only the detector's lettering in both references. The source
// pixels and the wider region allowed for compositing stay unchanged.
type Retry = "guide" | "preserve";
type Conditioning = Buffer | Retry | "caption";
function conditionedCrop(
  inputs: IdeogramCrop,
  base: IdeogramCrop,
  mode?: Conditioning,
) {
  if (mode === "caption") {
    const original = Buffer.from(inputs.original);
    for (let i = 0; i < inputs.stencil.length; i++)
      if (inputs.stencil[i]) original.fill(captionTone, i * 4, i * 4 + 3);
    const { width, height } = inputs;
    return {
      ...inputs,
      original,
      source: nativeImage.createFromBitmap(original, { width, height }),
    };
  }
  if (!Buffer.isBuffer(mode)) return base;
  return {
    ...base,
    source: nativeImage.createFromBitmap(mode, {
      width: base.width,
      height: base.height,
    }),
  };
}

function sampleFrame(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  mode?: Conditioning,
) {
  const retry = mode === "guide" || mode === "caption";
  const guide = retry || guideForSound(request, inputs);
  const owner = modelOwnership(request);
  const base =
    owner && (retry || !guide) ? withNativeCropStencil(inputs, owner) : inputs;
  const budget = Math.min(request.maxPixels, guide ? guideBudget : 1024 * 768);
  const reference = modelReference(request, base, guide);
  const prepared = conditionedCrop(inputs, base, mode);
  const frame =
    reference === base
      ? prepareIdeogramFrame(prepared, budget, guide)
      : prepareIdeogramGlowFrame(reference, budget);
  // Independent keylines use one mask for prediction and writing, so the
  // runner omits the redundant ownership bitmap for these rows.
  const edgeTone =
    (owner || request.ideogramPrint === "keyline") &&
    unmarkedPrint(request, guide);
  return { guide, owner, base, reference, ...frame, edgeTone };
}

async function render(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  signal: AbortSignal,
  edit: Edit,
  mode?: Conditioning,
) {
  const frame = sampleFrame(request, inputs, mode);
  const { guide, owner, base, reference, edgeTone } = frame;
  const balloon = request.ideogramPrint === "balloon";
  const png = await edit({
    refs: frame.refs,
    width: frame.width,
    height: frame.height,
    prompt: erasePrompt(guide, mode, balloon),
    steps: 12,
    seed: balloon || typeof mode === "string" ? 43 : 42,
    signal,
  });
  signal.throwIfAborted();
  const decoded = frame.decode(png);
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
  return result;
}

function letteringOwner(request: FluxWorkerRequest, retry: boolean) {
  if (
    retry ||
    request.speechBubble ||
    request.ideogramPrint ||
    request.illustratedTitle !== "lettering"
  )
    return;
  return request.compositeOwnership;
}

function captionRepair(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  pixels: Buffer,
  retry: boolean,
  owner?: Uint8Array,
) {
  if (owner && retainedCaption(inputs, owner, pixels))
    return (next: Buffer) =>
      !copiedSound(inputs, next, owner) && !retainedCaption(inputs, owner, next)
        ? next
        : pixels;
  if (
    unmarkedPrint(request, retry) &&
    !request.ideogramPrint &&
    request.compositeOwnership
  )
    return retainedAside(inputs, request.compositeOwnership, pixels);
}

// Give a copied outline or a surviving row of small print one further
// attempt. Use the original scan to validate and write either result.
async function sample(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  signal: AbortSignal,
  edit: Edit,
  mode?: Retry,
) {
  const retry = mode !== undefined;
  let pixels = await render(request, inputs, signal, edit, mode);
  const rim = balloonOwner(request);
  if (rim && retainedRim(inputs, rim, pixels)) {
    signal.throwIfAborted();
    const full = withNativeCropStencil(inputs, rim);
    const repair = { ...request, ideogramPrint: undefined };
    pixels = await render(repair, full, signal, edit, "caption");
    if (visibleGuide(full, pixels) || retainedRim(inputs, rim, pixels))
      throw new UnverifiedQwenCropError(
        "말풍선 가장자리에 원문이 남아 있습니다.",
      );
  }
  const owner = letteringOwner(request, retry);
  if (owner && copiedSound(inputs, pixels, owner)) {
    const backing = prepareHollowReference(inputs, owner);
    if (backing) {
      signal.throwIfAborted();
      pixels = await render(request, inputs, signal, edit, backing);
      if (copiedSound(inputs, pixels, owner))
        throw new UnverifiedQwenCropError(
          "효과음 원문이 남아 있습니다. 지울 범위를 확인해 주세요.",
        );
    }
  } else {
    const repair = captionRepair(request, inputs, pixels, retry, owner);
    if (repair) {
      signal.throwIfAborted();
      const next = await render(request, inputs, signal, edit, "caption");
      if (!visibleGuide(inputs, next)) pixels = repair(next);
    }
  }
  const tint = retainedCaptionTint(request, inputs, pixels);
  if (tint) {
    signal.throwIfAborted();
    tint.apply(await render(request, inputs, signal, edit, tint.reference));
  }
  return pixels;
}

function balloonOwner(request: FluxWorkerRequest) {
  if (request.ideogramPrint === "balloon") return request.compositeOwnership;
}

function screenRetry(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
  pixels?: Buffer,
) {
  const owner = modelOwnership(request);
  if (
    owner &&
    pixels &&
    !request.ideogramPrint &&
    unmarkedPrint(request, false)
  )
    return preserveScreenMargin(inputs, owner, pixels);
}

// A rejected balloon can have artwork from the surrounding panel painted
// through its interior. Preserve the paper on the retry. A missed sound uses
// a marked reference instead. Neither retry changes the mask or verifier.
function retryMode(
  request: FluxWorkerRequest,
  inputs: IdeogramCrop,
): Retry | undefined {
  if (request.ideogramPrint) return;
  const hint = request.illustratedTitle;
  if (hint === "balloon-edge-reading") return "preserve";
  if (request.speechBubble)
    return !hint && modelOwnership(request) ? "preserve" : undefined;
  return canGuideAgain(request, inputs) ? "guide" : undefined;
}

function canGuideAgain(request: FluxWorkerRequest, inputs: IdeogramCrop) {
  const hint = request.illustratedTitle;
  const owner = modelOwnership(request);
  return (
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
    let pixels: Buffer | undefined;
    const attempt = (retry?: Retry | Buffer) =>
      writeVerifiedQwenEdit(
        request,
        inputs,
        undefined,
        undefined,
        signal,
        async (staged) => {
          pixels = Buffer.isBuffer(retry)
            ? retry
            : await sample(staged, inputs, signal, edit, retry);
          const image = nativeImage.createFromBitmap(pixels, { width, height });
          await writeNativeCrop(staged.output, image, original, signal);
        },
        Buffer.isBuffer(retry) ||
          (retry === "guide" && soundReading(request.illustratedTitle))
          ? stencil
          : undefined,
      );
    try {
      return await attempt();
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof UnverifiedQwenCropError)) throw error;
      const mode =
        retryMode(request, inputs) ?? screenRetry(request, inputs, pixels);
      if (!mode) throw error;
      return attempt(mode);
    }
  };
}
