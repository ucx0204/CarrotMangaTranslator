import { isAbortErrorLike } from "../pipeline/failure";
import type { JobEvent } from "../../shared/jobTypes";
import type { StoredSoundEffectTarget } from "./soundEffectTranslationTargets";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import type { StartSoundEffectTranslationResult } from "../../shared/analysisTypes";
import type { SoundEffectTranslationJobInput } from "./translationJobTypes";
import { countChapterPendingSoundEffectRegions } from "./soundEffectTranslationTargets";
import type { editSoundEffectImages } from "./soundEffectImageEditing";
import { tMain } from "./localization";

type EmitJobEvent = (event: JobEvent) => void;

export function localImageLabel(step: string): string {
  return tMain(
    step === "background" ? "ideogram.sfxErasing" : "ideogram.sfxGenerating",
    { ns: "common" },
  );
}

export function localImageProgress(
  input: Pick<SoundEffectTranslationJobInput, "id" | "emit">,
  signal: AbortSignal,
  kind:
    "sound-effect-translation" | "gemma-analysis" = "sound-effect-translation",
): Pick<
  Parameters<typeof editSoundEffectImages>[0],
  "onGpuWait" | "onPreparation"
> {
  const event = {
    id: input.id,
    kind,
    status: "running",
  } as const;
  return {
    onGpuWait(step, detail, transfer) {
      if (signal.aborted) return;
      input.emit({
        ...event,
        phase:
          step === "background" ? "inpainting_running" : "model_requesting",
        progressText: localImageLabel(step),
        detail,
        ...transfer,
      });
    },
    onPreparation(value) {
      if (signal.aborted) return;
      const download = value.phase === "downloading";
      input.emit({
        ...event,
        phase: download ? "model_downloading" : "inpainting_preparing",
        progressText: tMain(
          download ? "ideogram.sfxDownloading" : "ideogram.sfxPreparing",
          { ns: "common" },
        ),
        progressMode:
          value.progressPercent === undefined ? "indeterminate" : "determinate",
        progressPercent: value.progressPercent,
        progressBytes: value.progressBytes,
        progressTotalBytes: value.progressTotalBytes,
      });
    },
  };
}

export function emitSoundEffectImagePageDone(
  input: SoundEffectTranslationJobInput,
  pageId: string,
  completed: boolean,
  index: number,
  total: number,
  error?: string,
) {
  const indexInChapter =
    input.state.chapter?.pages.findIndex((page) => page.id === pageId) ?? -1;
  input.emit({
    id: input.id,
    kind: "sound-effect-translation",
    status: "running",
    phase: "page_done",
    pageStep: {
      chapterId: input.request.chapterId,
      stage: "sfx",
      page: indexInChapter + 1 || undefined,
      outcome: completed ? "saved" : "failed",
    },
    progressText: completed
      ? "효과음 이미지 저장 완료"
      : "이 페이지의 효과음 이미지 작업 보류",
    pageIndex: index + 1,
    pageTotal: total,
    progressCurrent: index + 1,
    progressTotal: total,
    codexProgress: {
      stage: "images",
      step: "saving",
      page: index + 1,
      completed: index + 1,
      total,
    },
    detail: error,
  });
}

export function finishSoundEffectTranslation(
  {
    emit,
    id,
    state,
  }: Pick<SoundEffectTranslationJobInput, "emit" | "id" | "state">,
  chapter: ChapterSnapshot,
  requestedRegionCount: number,
  pageTotal: number,
): StartSoundEffectTranslationResult {
  const remainingRegionCount = countChapterPendingSoundEffectRegions(chapter);
  const failedRequested = requestedRegionCount - state.translatedRegionCount;
  const status =
    failedRequested <= 0
      ? "completed"
      : state.translatedRegionCount > 0
        ? "partial"
        : "failed";
  const error =
    status === "failed"
      ? "효과음을 번역하지 못해 후보를 남겨 두었습니다. 경고를 확인하고 다시 시도해 주세요."
      : undefined;
  emitSoundEffectTerminal(
    id,
    emit,
    status,
    pageTotal,
    state.translatedRegionCount,
    error,
  );
  return {
    status,
    chapter,
    createdBlocksByPage: state.createdBlocksByPage,
    translatedRegionCount: state.translatedRegionCount,
    remainingRegionCount,
    ...(error ? { error } : {}),
    ...(state.warnings.length > 0
      ? {
          warnings: state.warnings
            .slice(0, 500)
            .map((warning) => warning.slice(0, 100_000)),
        }
      : {}),
  };
}

export function emitSoundEffectPageRunning(
  { id, emit, request }: SoundEffectTranslationJobInput,
  target: StoredSoundEffectTarget,
  pageIndex: number,
  pageTotal: number,
): void {
  emit({
    id,
    kind: "sound-effect-translation",
    status: "running",
    pageStep: {
      stage: "sfx",
      chapterId: request.chapterId,
      page: target.pageIndex + 1,
    },
    progressText: "효과음 번역 중",
    phase: "page_running",
    progressCurrent: pageIndex,
    progressTotal: pageTotal,
    pageIndex,
    pageTotal,
    detail: target.page.name,
  });
}

export function emitSoundEffectPageDone(
  { id, emit, request }: SoundEffectTranslationJobInput,
  target: StoredSoundEffectTarget,
  pageIndex: number,
  pageTotal: number,
  translatedCount: number,
): void {
  const needsImage =
    request.ideogramLettering ||
    request.codexTypesetting ||
    request.inpaintAfterTranslation;
  emit({
    pageStep: needsImage
      ? undefined
      : {
          stage: "sfx",
          chapterId: request.chapterId,
          page: target.pageIndex + 1,
          outcome:
            translatedCount === target.regions.length ? "saved" : "failed",
        },
    id,
    kind: "sound-effect-translation",
    status: "running",
    progressText: "효과음 페이지 번역 완료",
    phase: "page_done",
    progressCurrent: pageIndex + 1,
    progressTotal: pageTotal,
    pageIndex,
    pageTotal,
    detail: `${translatedCount}개 번역`,
  });
}

function emitSoundEffectTerminal(
  id: string,
  emit: EmitJobEvent,
  status: "completed" | "partial" | "cancelled" | "failed",
  pageTotal: number,
  translatedCount: number,
  detail = `${translatedCount}개 번역`,
): void {
  const labels = {
    completed: "효과음 번역 완료",
    partial: "효과음 번역 일부 완료",
    cancelled: "효과음 번역 취소됨",
    failed: "효과음 번역 실패",
  };
  emit({
    id,
    kind: "sound-effect-translation",
    status,
    progressText: labels[status],
    phase: status === "completed" ? "done" : status,
    progressCurrent: pageTotal,
    progressTotal: pageTotal,
    pageTotal,
    detail,
  });
}

export async function finishFailedSoundEffectTranslation(
  {
    abortController,
    emit,
    error,
    id,
    request,
    state,
    context,
  }: Omit<SoundEffectTranslationJobInput, "registerResourceCleanup"> & {
    error: unknown;
  },
  readChapter: (chapterId: string) => Promise<ChapterSnapshot>,
): Promise<StartSoundEffectTranslationResult> {
  const cancelled = abortController.signal.aborted || isAbortErrorLike(error);
  const chapter = await readChapter(request.chapterId).catch(
    () => state.chapter ?? undefined,
  );
  const remainingRegionCount = chapter
    ? countChapterPendingSoundEffectRegions(chapter)
    : 0;
  if (cancelled) {
    emitSoundEffectTerminal(
      id,
      emit,
      "cancelled",
      context.jobs.get(id)?.lastEvent?.pageTotal ?? 0,
      state.translatedRegionCount,
    );
    return {
      status: "cancelled",
      chapter,
      createdBlocksByPage: state.createdBlocksByPage,
      translatedRegionCount: state.translatedRegionCount,
      remainingRegionCount,
      ...(state.warnings.length > 0
        ? {
            warnings: state.warnings
              .slice(0, 500)
              .map((warning) => warning.slice(0, 100_000)),
          }
        : {}),
    };
  }
  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, 100_000);
  const status = state.translatedRegionCount > 0 ? "partial" : "failed";
  emit({
    id,
    kind: "sound-effect-translation",
    status,
    progressText:
      state.translatedRegionCount > 0
        ? "효과음 번역 일부 완료"
        : "효과음 번역 실패",
    phase: status,
    detail: message,
  });
  return {
    status,
    chapter,
    createdBlocksByPage: state.createdBlocksByPage,
    translatedRegionCount: state.translatedRegionCount,
    remainingRegionCount,
    warnings: state.warnings
      .slice(0, 500)
      .map((warning) => warning.slice(0, 100_000)),
    error: message,
  };
}
