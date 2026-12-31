import type { PNG } from "pngjs";
import type { IdeogramLetteringRequest } from "../../shared/ideogramLettering";

import {
  backdropSample,
  planSample,
  type SoundSamples,
} from "./ideogramLetteringSoundPlan";
import { composeSoundSheet } from "./ideogramLetteringSoundSheet";
import { measuredTitleBreaks } from "./ideogramLetteringTitleReading";
import {
  clearSpeech,
  letteringReferenceFrame,
} from "./ideogramLetteringTitleEvidence";
import { restoreSoundInk } from "./ideogramLetteringSoundInk";
import { separateSoundInk } from "./ideogramLetteringSeparation";
import { ideogramLetteringPrompt } from "./ideogramLetteringGuide";
import {
  placeLetteringAroundNeighbors,
  soundGuards,
} from "./ideogramLetteringNeighbors";
import {
  unchangedSoundSelection,
  usesReviewedSoundFrame,
} from "./ideogramLetteringFrame";
import {
  fitLetteringReference,
  type LetteringCrop,
  letteringLayerUrl,
} from "./ideogramLetteringRaster";
import {
  automaticSoundLayout,
  type SoundComposition,
} from "./ideogramLetteringSoundLayout";
import { estimateLetteringStyle } from "./ideogramLetteringStyle";
import type {
  LetteringGuideRenderer,
  LetteringWork,
} from "./ideogramLetteringTemplate";

function isolateShortSound(
  block: LetteringWork["block"],
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  return (
    guideStyle !== "myeongjo-bold" &&
    automaticSoundLayout(block) &&
    /^[가-힣]{1,5}[!?…]?$/u.test(block.translatedText.normalize("NFC"))
  );
}

export function fitLetteringCrop(
  { style, original, background, styleBackground }: LetteringCrop,
  work: LetteringWork,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { block, dimensions: size } = work;
  const auto = isolateShortSound(block, guideStyle);
  const fit = (src: PNG, clean?: PNG) =>
    auto && clean ? separateSoundInk(src, clean, size.target) : src;
  const placementPair = {};
  const raw = fitLetteringReference(original, size, placementPair);
  const clean =
    background && fitLetteringReference(background, size, placementPair);
  const placement = fit(raw, clean);
  const isolated = style && auto ? backdropSample(style, work) : undefined;
  const stylePair = {};
  const reference =
    style && !isolated
      ? fitLetteringReference(style, size, stylePair)
      : undefined;
  const styleClean =
    isolated?.paper ??
    (styleBackground
      ? fitLetteringReference(styleBackground, size, stylePair)
      : undefined);
  const source =
    isolated?.source ?? (reference ? fit(reference, styleClean) : placement);
  const images = {
    original,
    cleanPixels: background,
    source,
    placement,
    background: clean,
    styleClean,
  };
  return { ...images, work: alignedTitleWork(work, images, guideStyle) };
}

// Read model ink before the silhouette pass fills the interiors. For
// structured lettering the print belongs to its measured source, while
// ordinary effects also allow a sampled dot texture from the generator.
export function modelInkDisplay(
  drawing: Partial<Pick<SoundComposition, "sample" | "display">> & {
    guide: PNG;
  },
  raw: PNG,
) {
  const { guide, display } = drawing;
  if (!display) return;
  const sample = drawing.sample?.(guide, raw);
  const texture = restoreSoundInk(guide, raw);
  return (layer: PNG) => {
    const ink = display(layer, sample);
    if (!("print" in drawing)) texture?.(ink);
    return ink;
  };
}

function samplePreset({ block, reviewed }: LetteringWork) {
  const specimen = { ...block };
  // The reviewed preset can copy the source column to renderDirection.
  // Keep sourceDirection, but let the measured layout decide how to stack it.
  if (
    reviewed &&
    specimen.renderDirection === "vertical" &&
    specimen.sourceDirection === "vertical" &&
    specimen.renderBbox &&
    !specimen.layoutIntent
  )
    specimen.renderDirection = "horizontal";
  // Source-size matching keeps the same preset rim as manual sizing.
  // Only the SFX confirmation path knows it came from the untouched
  // fallback. Ordinary editor previews retain their own outline.
  if (reviewed && block.fontSizeIntent === "source-match" && block.renderBbox)
    delete specimen.outlineWidthPx;
  return specimen;
}

// Re-enter the production automatic style paths for the exact review frame.
// An authored transform, an explicit face or a moved frame remains authoritative.
export function soundSpecimenWork(
  work: LetteringWork,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { block, page } = work;
  if (
    guideStyle === "myeongjo-bold" ||
    !block.autoFitText ||
    (!work.confirmedFrame && !unchangedSoundSelection(page, block))
  )
    return work;
  if (!work.reviewed && !block.generatedLettering && block.fontFamily)
    return work;
  const specimen = samplePreset(work);
  if (!automaticSoundLayout(specimen)) return work;
  if (!work.confirmedFrame || unchangedSoundSelection(page, block)) {
    delete specimen.renderBbox;
    delete specimen.renderBboxSpace;
  }
  delete specimen.fontFamily;
  delete specimen.fontSizeIntent;
  delete specimen.outlineWidthPx;
  return { ...work, block: specimen };
}

function canComposeSound({ block, page, confirmedFrame }: LetteringWork) {
  return (
    automaticSoundLayout(block) &&
    (confirmedFrame ||
      unchangedSoundSelection(page, block) ||
      usesReviewedSoundFrame(page, block))
  );
}

// Only change the temporary text used to make the specimen. The saved
// translation and any intentional line breaks remain untouched.
export function alignedTitleWork(
  work: LetteringWork,
  crop: { source: PNG; placement: PNG; background?: PNG; styleClean?: PNG },
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { block, dimensions } = work;
  if (
    !crop.background ||
    crop.source !== crop.placement ||
    guideStyle === "myeongjo-bold" ||
    !canComposeSound(work)
  )
    return work;
  const translatedText = measuredTitleBreaks(
    crop.source,
    crop.background,
    dimensions.target,
    block.translatedText,
    block.sourceText,
  );
  return translatedText
    ? { ...work, block: { ...block, translatedText } }
    : work;
}

// A hand-drawn tilde can have a nearly square ink box. Stretching that
// box to a Hangul cell turns it into an N, while fitting a line of dots
// by its width alone can leave less than one page pixel for the ink.
function fitSmallMarks(
  { width, height, target }: LetteringWork["dimensions"],
  cells: SoundComposition["cells"],
  text: string,
) {
  const sx = target.width / width,
    sy = target.height / height;
  cells.forEach((cell, i) => {
    const wave = /[~〜～]/u.test(text[i]);
    if (!wave && !/[…⋯]/u.test(text[i])) return;
    const turned = cell.angle === Math.PI / 2;
    const w = turned ? cell.h : cell.w;
    const span = w * (turned ? sy : sx);
    const size = wave ? Math.max(3.2, span * 0.41) : Math.max(1.65, span * 0.2);
    const h = Math.min(turned ? cell.w : cell.h, size / (turned ? sx : sy));
    cell.x += (cell.w - w) / 2;
    cell.y += (cell.h - h) / 2;
    cell.w = w;
    cell.h = h;
    cell.stretch = true;
  });
}

function smallHandwriting(
  { reviewed, block, dimensions }: LetteringWork,
  style: SoundComposition,
  text: string,
) {
  if (!reviewed || !block.autoFitText || block.fontFamily || block.renderBbox)
    return;
  const { hand } = style;
  const { width: w, height: h } = dimensions.target;
  // A trailing mark does not make a long, full-sized stroke a tiny syllable.
  const count = text.replace(/[^가-힣]/gu, "").length;
  if (
    !hand ||
    hand.hollow ||
    Math.min(w, h) < 24 ||
    Math.min(w, h) > 48 ||
    Math.max(w, h) > 48 * count ||
    !/^[가-힣]{1,4}[.!?~〜～…⋯—―–]{0,3}$/u.test(text)
  )
    return;
  if (/[~〜～]/u.test(text)) fitSmallMarks(dimensions, style.cells, text);
  return hand.density;
}

export function invertLetteringReference({ data }: PNG) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] ^= 255;
    data[i + 1] ^= 255;
    data[i + 2] ^= 255;
  }
}

// Compare the rendered strokes against the corresponding pixels in the
// erased page, excluding transparent margins and the reference padding.
function titleContrast(
  layer: PNG,
  paper: PNG,
  target: LetteringWork["dimensions"]["target"],
) {
  const frame = letteringReferenceFrame(paper, target);
  const { data: p, width: w, height: h } = layer;
  const b = paper.data;
  let samples = 0,
    readable = 0;
  for (let y = 0; y < h; y++) {
    const row =
      (frame.y + Math.floor(((y + 0.5) * frame.h) / h)) * paper.width + frame.x;
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      if (p[k + 3] < 140) continue;
      const j = (row + Math.floor(((x + 0.5) * frame.w) / w)) * 4;
      const difference =
        p[k] - b[j] + 2 * (p[k + 1] - b[j + 1]) + p[k + 2] - b[j + 2];
      readable += Number(Math.abs(difference) * p[k + 3] > 4 * 255 * 57);
      samples++;
    }
  }
  if (samples >= 24) return readable / samples;
}

// A wrapped inscription can mistake the dominant background for ink.
// Reuse the observed line breaks, asking the composed path for a second
// guide only if most of the current lettering disappears on the page.
export async function retryFaintCaption(
  fit: ReturnType<typeof fitLetteringCrop>,
  layer: PNG,
  renderer: LetteringGuideRenderer,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { work, source, placement, background } = fit;
  if (
    !background ||
    source !== placement ||
    guideStyle === "myeongjo-bold" ||
    !work.block.translatedText.includes("\n") ||
    !canComposeSound(work)
  )
    return;
  const before = titleContrast(layer, background, work.dimensions.target);
  if (before === undefined || before > 0.17) return;
  return prepareSoundComposition(
    work,
    source,
    renderer,
    guideStyle,
    fit,
    (candidate) =>
      (titleContrast(candidate, background, work.dimensions.target) ?? 0) >=
      Math.max(0.31, before + 0.17),
  );
}

function clearSpeechFrames(
  work: LetteringWork,
  style: SoundComposition,
  placement: PNG,
) {
  const { block, dimensions } = work;
  if (!style.hand || dimensions.target.height <= dimensions.target.width * 1.04)
    return;
  const guards = soundGuards(work.page, block);
  if (!guards.boxes.length) return;
  clearSpeech(style.cells, placement, guards);
  if (style.alternate) clearSpeech(style.alternate, placement, guards);
}

export async function prepareSoundComposition(
  work: LetteringWork,
  source: PNG,
  renderer: LetteringGuideRenderer,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
  samples: SoundSamples = {},
  compareRows?: (candidate: PNG) => boolean,
) {
  const { block, dimensions } = work;
  const text = block.translatedText.trim().normalize("NFC");
  if (!canComposeSound(work)) return;
  const { placement, style, backdrop, proof } = planSample(
    work,
    source,
    text,
    guideStyle === "myeongjo-bold",
    samples,
    !!compareRows,
  );
  if (!style) return;

  const density =
    placement === source && !backdrop
      ? smallHandwriting(work, style, text)
      : undefined;
  // A backdrop is drawn on an unobscured sheet. Its page-space protection
  // is applied at projection time, after the model has seen complete letters.
  if (!backdrop) clearSpeechFrames(work, style, placement);
  const { guide, layer, display, print, retouch } = await composeSoundSheet(
    work,
    renderer,
    style,
    proof,
    placement,
    backdrop ? undefined : samples.background,
  );
  if (compareRows && !compareRows(layer)) return;
  const position = backdrop
    ? undefined
    : placeLetteringAroundNeighbors(true, work.page, block, layer, placement);
  const raster = (image: PNG) =>
    letteringLayerUrl(
      backdrop ? backdrop.place(image) : image,
      dimensions.target,
      position ? undefined : density,
    );
  work.item.guide = raster(layer);
  return compositionResult(
    { guide, display, print, retouch, position, raster },
    style,
    proof,
    source,
  );
}

function compositionResult(
  drawing: Pick<
    Awaited<ReturnType<typeof composeSoundSheet>>,
    "guide" | "display" | "print" | "retouch"
  > & {
    raster: (image: PNG) => string;
    position: ReturnType<typeof placeLetteringAroundNeighbors>;
  },
  style: SoundComposition,
  proof: string,
  source: PNG,
) {
  const { guide, display, print, retouch, position, raster } = drawing;
  const { stats } = estimateLetteringStyle(guide);
  stats.chroma = false;
  stats.invert = false;
  const prompt = ideogramLetteringPrompt(
    proof,
    false,
    stats,
    undefined,
    style.arrangement,
  );
  return {
    raster,
    guide,
    stats,
    prompt,
    source: style.reference ?? source,
    display,
    sample: style.sample,
    print,
    retouch,
    position,
    soundEffect: true,
    punctuation: false,
    components: undefined,
    paint: undefined,
    decorate: undefined,
  };
}
