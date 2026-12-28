import {
  confirmPageRegions,
  editableRegionPage,
} from "../codexImageRegionPlanning";
import { colourTitleBands } from "../ideogramTitleBands";
import { loadImageForRegionCrop } from "../regionCrop";
import { join } from "node:path";
import type { JobEvent } from "../../shared/jobTypes";
import type { SoundEffectIdeogramOptions } from "../../shared/analysisTypes";
import {
  CodexImageEditError,
  translatedPageReading,
} from "../codexImageEditing";
import { withIdeogramImageBatch } from "../inpainting/ideogramEngine";
import { createCodexProgressReporter } from "../pipeline/codexTypesettingProgress";
import { readingEditProtection } from "../regionEditProtection";
import { reviewedRegionSoundPage } from "./regionSoundPage";
import { prepareRegionArtwork } from "./regionTranslationArtwork";
import { regionReadingReview } from "./regionTranslationReview";
import { withSoundEffectIdeogramSession } from "./soundEffectIdeogramLettering";
import {
  localImageLabel,
  localImageProgress,
} from "./soundEffectTranslationEvents";

type RegionJob = {
  id: string;
  emit: (event: JobEvent) => void;
  artworkDependencies?: Parameters<typeof prepareRegionArtwork>[1];
  letteringSession?: typeof withSoundEffectIdeogramSession;
};

// A text detector can fit the inscription but cut off the coloured plate
// or part of the top row. Show the complete user crop in the review before
// they draw, resize or protect anything. Never expand the confirmed frame.
async function initialLetteringPage({
  analyzed,
  crop,
  decode,
  signal,
}: Parameters<typeof prepareRegionArtwork>[0]) {
  const page = editableRegionPage(analyzed);
  const [block, other] = page.blocks;
  const { width: w, height: h } = crop;
  if (
    other ||
    block.sourceDirection !== "horizontal" ||
    !block.sourceText.includes("\n") ||
    block.bbox.w < 760 ||
    block.bbox.h < 760 ||
    w < h ||
    w * h > 1_800_000 ||
    block.bboxSpace === "pixels"
  )
    return page;
  const original = await loadImageForRegionCrop(crop.imagePath, decode, signal);
  const size = original.getSize();
  if (size.width !== w || size.height !== h) return page;
  const data = original.toBitmap();
  const bands = colourTitleBands(
    { data, width: w },
    { x: 0, y: 0, w, h },
    block.sourceText,
  );
  if (!bands) return page;
  const bbox = { x: 0, y: 0, w: 1000, h: 1000 };
  return { ...page, blocks: [{ ...block, bbox, renderBbox: bbox }] };
}

async function reviewIdeogramRegion(
  input: Parameters<typeof prepareRegionArtwork>[0],
  { id, emit }: RegionJob,
) {
  const { request, signal } = input;
  const confirm = regionReadingReview(request, id, signal, emit);
  if (!confirm || request.codexTypesetting)
    throw new Error("효과음 번역문을 다시 확인해 주세요.");
  const editable = await initialLetteringPage(input);
  const { page, reading } = await confirmPageRegions(
    editable,
    translatedPageReading(editable, "image"),
    confirm,
    { sourcePage: input.source, cropRect: input.rect },
  );
  signal.throwIfAborted();
  const reviewed = reviewedRegionSoundPage(page, reading);
  if (reviewed.blocks.some((b) => b.imageGenerationBlocked))
    throw new Error("이미지를 생성할 수 없는 영역을 제외해 주세요.");
  return { reviewed, reading };
}

/** Translate once with the configured provider. Only the confirmed lettering enters Ideogram. */
export async function prepareIdeogramRegion(
  input: Parameters<typeof prepareRegionArtwork>[0],
  ideogramLettering: SoundEffectIdeogramOptions,
  job: RegionJob,
) {
  const { request, signal, directory, decode } = input;
  const { id, emit, letteringSession = withSoundEffectIdeogramSession } = job;
  const { reviewed, reading } = await reviewIdeogramRegion(input, job);
  const progress = createCodexProgressReporter(
    id,
    1,
    emit,
    "gemma-analysis",
    ({ step }) => localImageLabel(step),
  );
  const local = localImageProgress(job, signal, "gemma-analysis");
  const generate = async () => {
    const cleanCropPath = join(directory, "region-lettering-background.png");
    const background = request.eraseOriginal
      ? await prepareRegionArtwork(
          {
            ...input,
            analyzed: reviewed,
            cleanCropPath,
            protectedMask: readingEditProtection(reading, reviewed),
          },
          job.artworkDependencies,
        )
      : undefined;
    signal.throwIfAborted();
    const page = background
      ? { ...reviewed, inpaintedImagePath: cleanCropPath }
      : reviewed;
    progress({ page: 1, stage: "images", step: "sfx" });
    try {
      const illustrated = await letteringSession(signal, (edit) =>
        edit({
          page,
          fullPage: page,
          chapterId: request.chapterId,
          ideogramLettering,
          directory,
          signal,
          decode,
          progress,
          reviewedReading: reading,
          output: "image",
          eraseOriginal: false,
          onGpuWait: (detail) => local.onGpuWait("sfx", detail),
          onPreparation: local.onPreparation,
        }),
      );
      return {
        analyzed: illustrated,
        background,
        imageEditingError: undefined,
      };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CodexImageEditError)) throw error;
      // Commit successful layers and the confirmed wording together, like Codex.
      return {
        analyzed: error.page,
        background,
        imageEditingError: error.message,
      };
    }
  };
  return request.eraseOriginal
    ? withIdeogramImageBatch(signal, generate)
    : generate();
}
