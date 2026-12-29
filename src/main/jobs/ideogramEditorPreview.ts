import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  editorLetteringFrame,
  type EditorLetteringFrame,
} from "../../shared/ideogramEditorFrame";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  assertVisibleRegions,
  translatedPageReading,
} from "../codexImageEditing";
import { withIdeogramImageBatch } from "../inpainting/ideogramEngine";
import type { ImageDecodeFallback } from "../regionCrop";
import {
  editorFrameProtection,
  fitEditorLayers,
} from "./ideogramEditorProjection";
import { prepareIdeogramBlockErasure } from "./ideogramBlockErasure";
import type { IdeogramLetteringRetry } from "../application/ideogramLetteringRetry";
import {
  attachErasedLettering,
  stageErasedLettering,
  previewErasedLettering,
} from "./ideogramEditorBackground";
import { runIdeogramLetteringPreview } from "./ideogramLetteringJob";
import { withRegionSoundFrames } from "./regionSoundPage";
import { buildReviewedSoundEffectBlock } from "./soundEffectTranslationResult";

type Job = Parameters<typeof runIdeogramLetteringPreview>[0] & {
  decode?: ImageDecodeFallback;
  retry?: IdeogramLetteringRetry;
};

const production = {
  erase: prepareIdeogramBlockErasure,
  preview: previewErasedLettering,
  generate: runIdeogramLetteringPreview,
};

function soundBlock(
  page: MangaPage,
  block: TranslationBlock,
  { bbox }: EditorLetteringFrame,
  index: number,
) {
  const { id, sourceText, translatedText, confidence } = block;
  const sound = buildReviewedSoundEffectBlock(
    page,
    { id, bbox, detectorConfidence: 1 },
    {
      regionId: id,
      verdict: "sound",
      confirmedSource: sourceText,
      translation: translatedText,
      confidence,
    },
    page.id,
    index,
  );
  // The editor's visible rectangle is the user's reviewed selection, even
  // after moving, resizing, or replacing text in an ordinary dialogue block.
  return {
    ...sound,
    id,
    bbox,
    bboxSpace: "normalized_1000" as const,
    renderBbox: bbox,
    renderBboxSpace: "normalized_1000" as const,
    sourceText,
    translatedText,
    sourceDirection: block.sourceDirection ?? sound.sourceDirection,
    // The reviewed compositor derives vertical columns from the original
    // direction and ink. A preset vertical render direction locks it out.
    renderDirection: "horizontal" as const,
    generatedLettering: block.generatedLettering,
  };
}

function editorSelection({ page, request }: Job) {
  const eligible = new Set(request.blockIds);
  const frames = new Map<string, EditorLetteringFrame>();
  const unavailable = new Set<string>();
  const blocks = page.blocks.flatMap((block, index) => {
    if (
      !eligible.has(block.id) ||
      block.imageGenerationBlocked ||
      !block.translatedText.trim()
    )
      return [];
    const frame = editorLetteringFrame(block, page);
    if (!frame) {
      unavailable.add(block.id);
      return [];
    }
    frames.set(block.id, frame);
    return [soundBlock(page, block, frame, index)];
  });
  const selection = withRegionSoundFrames({ ...page, blocks });
  assertVisibleRegions(selection);
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const reviewed = {
    ...selection,
    blocks: page.blocks.map((b) => byId.get(b.id) ?? b),
  };
  const auto =
    request.matchOriginal !== false && request.guideStyle !== "myeongjo-bold";
  // A user-selected face keeps all the editor's typography. Only retarget
  // the source sample, never overwrite the user's actual layout or wording.
  const styled = auto
    ? reviewed
    : {
        ...page,
        blocks: page.blocks.map((b) => {
          const selected = byId.get(b.id);
          return selected
            ? { ...b, bbox: selected.bbox, bboxSpace: selected.bboxSpace }
            : b;
        }),
      };
  return {
    reviewed,
    styled,
    frames,
    unavailable,
    blockIds: [...byId.keys()],
    reviewedReading: auto
      ? translatedPageReading(selection, "image")
      : undefined,
  };
}

type Selection = ReturnType<typeof editorSelection>;
function editorGenerator(
  job: Job,
  runtime: typeof production,
  { styled, reviewedReading, frames, unavailable }: Selection,
) {
  const { request, page } = job;
  const generate = async (
    background?: Pick<
      MangaPage,
      "inpaintedImagePath" | "inpaintMaskPath" | "maskProvenance"
    >,
  ) => {
    const ids = request.blockIds.filter((id) => !unavailable.has(id));
    const result = ids.length
      ? await runtime.generate({
          ...job,
          page: { ...styled, ...background },
          request: { ...request, blockIds: ids },
          reviewedReading,
        })
      : [];
    for (const block of page.blocks)
      if (unavailable.has(block.id))
        result.push({
          blockId: block.id,
          sourceText: block.sourceText,
          translatedText: block.translatedText,
          issue: "edge",
        });
    return fitEditorLayers(result, frames);
  };
  return generate;
}

async function eraseFrames(
  job: Job,
  runtime: typeof production,
  { reviewed, blockIds, frames }: Selection,
  directory: string,
) {
  const { signal, decode, page, progress } = job;
  progress({ phase: "erasing" });
  const background = await runtime.erase({
    page: reviewed,
    originalPage: page,
    protectedMask: editorFrameProtection(page, frames),
    blockIds,
    directory,
    signal,
    decode,
    onGpuWait(detail, transfer) {
      if (signal.aborted) return;
      if (transfer)
        progress({
          phase: "downloading",
          progressPercent: transfer.progressPercent,
          progressBytes: transfer.progressBytes,
          progressTotalBytes: transfer.progressTotalBytes,
        });
      else
        progress(
          detail
            ? { phase: "waiting", gpuWaitReason: "inference" }
            : { phase: "erasing" },
        );
    },
  });
  return background;
}

type Generator = ReturnType<typeof editorGenerator>;

async function replay(
  { page, signal, decode }: Job,
  directory: string,
  layers: Parameters<typeof stageErasedLettering>[1],
  generate: Generator,
) {
  const background = await stageErasedLettering(
    page,
    layers,
    join(directory, "background.png"),
    signal,
    decode,
  );
  signal.throwIfAborted();
  const items = await generate(background);
  signal.throwIfAborted();
  return attachErasedLettering(items, (id) => layers.get(id));
}

async function fresh(
  job: Job,
  runtime: typeof production,
  selection: Selection,
  directory: string,
  generate: Generator,
) {
  const { signal, decode } = job;
  const background = await eraseFrames(job, runtime, selection, directory);
  signal.throwIfAborted();
  const items = await generate(background);
  signal.throwIfAborted();
  if (!background) return items;
  return runtime.preview(selection.reviewed, background, items, signal, decode);
}

/** Editor-only staging. Neither the SFX review nor a temporary inpainted
 * image is published until the user accepts a specific set of candidates. */
export async function prepareIdeogramEditorPreview(
  job: Job,
  runtime = production,
) {
  const { request, signal, retry } = job;
  signal.throwIfAborted();
  if (request.variant === "guide") {
    retry?.clear();
    return runtime.generate(job);
  }
  const selection = editorSelection(job);
  const { blockIds } = selection;
  const generate = editorGenerator(job, runtime, selection);
  if (request.eraseOriginal === false || !blockIds.length) {
    retry?.clear();
    return generate();
  }
  return withIdeogramImageBatch(signal, async () => {
    const directory = await mkdtemp(join(tmpdir(), "mgt-lettering-"));
    try {
      signal.throwIfAborted();
      const { requestId, target } = request;
      const settings = retry
        ? (JSON.stringify((await job.readSettings()).inpainting) ?? "")
        : "";
      signal.throwIfAborted();
      const layers = retry?.take(requestId, target, settings, blockIds);
      const output = layers
        ? await replay(job, directory, layers, generate)
        : await fresh(job, runtime, selection, directory, generate);
      signal.throwIfAborted();
      retry?.remember(requestId, target, settings, output);
      return output;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
