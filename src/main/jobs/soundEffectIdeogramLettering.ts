import { randomUUID } from "node:crypto";
import type { SoundEffectIdeogramOptions } from "../../shared/analysisTypes";
import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import { getActiveGeneratedLettering } from "../../shared/generatedLettering";
import type { IdeogramLetteringProgress } from "../../shared/ideogramContracts";
import { SoundEffectIdeogramOptionsSchema } from "../../shared/ideogramGenerationSchemas";
import type { IdeogramLetteringRequest } from "../../shared/ideogramLettering";
import type { MangaPage } from "../../shared/libraryTypes";
import { createPageJobTargetSnapshot } from "../../shared/pageRevision";
import { getAppPaths } from "../appPaths";
import { validateIdeogramLetteringCandidate } from "../application/ideogramLetteringPreview";
import {
  assertVisibleRegions,
  checkpointImageEdit,
  CodexImageEditError,
  type CodexImageEdit,
} from "../codexImageEditing";
import type { GpuWaitReporter } from "../inpainting/inpaintingEnginePool";
import { throwImageStorageFailure } from "../pipeline/imageJobFailure";
import { getAppSettings } from "../settingsStore";
import {
  runIdeogramLetteringPreview,
  withIdeogramLetteringSession,
} from "./ideogramLetteringJob";

type Progress = Omit<IdeogramLetteringProgress, "requestId">;
type Edit = CodexImageEdit & {
  chapterId: string;
  ideogramLettering: SoundEffectIdeogramOptions;
  onGpuWait?: GpuWaitReporter;
  onPreparation?: (progress: Progress) => void;
  /** Approved original crops only. Never use this list as generation targets. */
  styleRegions?: CodexPageReading["regions"];
  /** All neighbors and protected blocks, even when only one region is retried. */
  fullPage: MangaPage;
};

const native = {
  paths: getAppPaths,
  settings: getAppSettings,
  generate: runIdeogramLetteringPreview,
};

/** The scheduler enters this scope only after all original text is erased. */
export function withSoundEffectIdeogramSession<T>(
  signal: AbortSignal,
  run: (editPage: typeof editTranslatedPageWithIdeogram) => Promise<T>,
  worker?: Parameters<typeof withIdeogramLetteringSession>[2],
): Promise<T> {
  return withIdeogramLetteringSession(
    signal,
    (generate) =>
      run((input, runtime = native) =>
        editTranslatedPageWithIdeogram(input, { ...runtime, generate }),
      ),
    worker,
    "sfx",
  );
}

function reportLetteringProgress(input: Edit, event: Progress) {
  if (input.signal.aborted) return;
  const { phase, total, completed } = event;
  if (phase === "preparing" || phase === "downloading")
    return input.onPreparation?.(event);
  if (phase !== "rendering" || !total) return;
  input.progress({
    stage: "images",
    step: "sfx",
    part: Math.min((completed ?? 0) + 1, total),
    parts: total,
  });
}

function pendingRegions(input: Edit, reading: CodexPageReading) {
  const { page, fullPage } = input;
  const source = new Map(fullPage.blocks.map((block) => [block.id, block]));
  const selected = new Set(page.blocks.map((block) => block.id));
  const images = reading.regions.filter(({ action }) => action === "image");
  const pending = new Map(images.map((region) => [region.id, region]));
  if (
    page.id !== fullPage.id ||
    page.imagePath !== fullPage.imagePath ||
    pending.size !== images.length
  )
    throw new Error("효과음 글자를 생성할 페이지와 영역을 확인해 주세요.");
  for (const region of images) {
    const block = source.get(region.id);
    if (
      !selected.has(region.id) ||
      !block ||
      block.sourceText !== region.sourceText ||
      block.translatedText !== region.translatedText
    )
      throw new Error("저장된 효과음과 검토한 글자가 일치하지 않습니다.");
    if (getActiveGeneratedLettering(block)) pending.delete(block.id);
  }
  return pending;
}

/** The reviewed text and any local erasure are durable before this stage starts. */
export async function editTranslatedPageWithIdeogram(
  input: Edit,
  runtime = native,
): Promise<MangaPage> {
  const { reviewedReading, signal, fullPage, ideogramLettering } = input;
  signal.throwIfAborted();
  if (
    !reviewedReading ||
    !SoundEffectIdeogramOptionsSchema.safeParse(ideogramLettering).success
  )
    throw new Error("검토한 효과음과 Ideogram 버전을 확인해 주세요.");
  const pending = pendingRegions(input, reviewedReading);
  let page = input.page;
  if (!pending.size) return page;
  assertVisibleRegions({
    ...page,
    blocks: page.blocks.filter(({ id }) => pending.has(id)),
  });
  const request: IdeogramLetteringRequest = {
    ...ideogramLettering,
    requestId: randomUUID(),
    target: createPageJobTargetSnapshot(input.chapterId, fullPage),
    blockIds: [...pending.keys()],
  };
  const appPaths = runtime.paths();
  try {
    await runtime.generate({
      appPaths,
      readSettings: () => runtime.settings(appPaths),
      page: fullPage,
      request,
      signal,
      onGpuWait: input.onGpuWait,
      reviewedReading: {
        ...reviewedReading,
        regions: input.styleRegions ?? reviewedReading.regions,
      },
      progress: (event) => reportLetteringProgress(input, event),
      async onCandidate(item) {
        signal.throwIfAborted();
        const region = pending.get(item.blockId);
        const block = page.blocks.find(({ id }) => id === item.blockId);
        if (!region || !block)
          throw new Error("요청한 효과음 영역의 생성 결과가 아닙니다.");
        const updated = validateIdeogramLetteringCandidate(
          request,
          block,
          item,
          region.occlusionPolygons,
        );
        // Only the editor can explicitly accept a guide or a suspect hollow glyph.
        if (!updated || item.hollow) return;
        const next = {
          ...page,
          blocks: page.blocks.map((value) =>
            value === block ? updated : value,
          ),
        };
        await checkpointImageEdit(input, next);
        page = next;
        pending.delete(item.blockId);
      },
    });
    signal.throwIfAborted();
    if (pending.size)
      throw new Error(
        `Ideogram 효과음 ${pending.size}개의 글자 그림을 확인할 수 없어 번역문을 유지했습니다.`,
      );
    return page;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.name === "AbortError") throw error;
    throwImageStorageFailure(error);
    throw new CodexImageEditError(page, error);
  }
}
