import { resolveCodexTypesettingOptions } from "../../../shared/codexTypesettingDefaults";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type {
  PrepareSoundEffectTranslationRequest,
  StartSoundEffectTranslationRequest,
  StartSoundEffectTranslationResult,
} from "../../../shared/analysisTypes";
import {
  createSoundEffectReviewPageRevision,
  resolveCompatibleSoundEffectRevision,
} from "../../../shared/pageRevision";
import { analysisGateway } from "../api/analysisGateway";
import { libraryGateway } from "../api/libraryGateway";
import { summarizeSoundEffectReviewChapter } from "../lib/soundEffectReviewRegions";
import type { NotificationPort } from "../lib/notificationPort";
import type {
  TranslationActions,
  UseTranslationActionsOptions,
} from "./translationActionTypes";
import {
  formatTranslationActionError,
  refreshLibraryWithWarning,
} from "./translationActionUtils";

type SoundEffectActionContext = Pick<
  UseTranslationActionsOptions,
  | "beforeTranslate"
  | "currentChapter"
  | "currentChapterRef"
  | "jobActive"
  | "modelResourceBusy"
  | "mergeLiveChapter"
  | "pushStatus"
  | "refreshLibrary"
  | "saveNow"
  | "savePageNow"
  | "setJobState"
  | "syncSavedPageVersion"
> & {
  resumeImageRunId?: string;
  onPrepared?: () => void;
  ideogramLettering?: StartSoundEffectTranslationRequest["ideogramLettering"];
  codexTypesetting?: StartSoundEffectTranslationRequest["codexTypesetting"];
  notificationPort: NotificationPort;
  t: TFunction<"renderer">;
};

export function useTranslateSoundEffectsAction(
  options: UseTranslationActionsOptions,
  notificationPort: NotificationPort,
): TranslationActions["translateSoundEffects"] {
  const { t } = useTranslation("renderer");
  const context = useMemo<SoundEffectActionContext>(
    () => ({
      beforeTranslate: options.beforeTranslate,
      currentChapter: options.currentChapter,
      currentChapterRef: options.currentChapterRef,
      jobActive: options.jobActive,
      modelResourceBusy: options.modelResourceBusy,
      mergeLiveChapter: options.mergeLiveChapter,
      notificationPort,
      pushStatus: options.pushStatus,
      refreshLibrary: options.refreshLibrary,
      saveNow: options.saveNow,
      savePageNow: options.savePageNow,
      setJobState: options.setJobState,
      syncSavedPageVersion: options.syncSavedPageVersion,
      t,
    }),
    [notificationPort, options, t],
  );
  return useCallback(
    (
      targets,
      inpaintAfterTranslation = false,
      autoFontMatching = false,
      prepareRequest,
      sfxRendering,
      resumeImageRunId,
      onPrepared,
    ) =>
      translateSoundEffects(
        targets,
        inpaintAfterTranslation,
        autoFontMatching,
        prepareRequest,
        {
          ...context,
          resumeImageRunId,
          onPrepared,
          ideogramLettering:
            typeof sfxRendering === "object" ? sfxRendering : undefined,
          codexTypesetting:
            typeof sfxRendering === "string"
              ? {
                  ...resolveCodexTypesettingOptions(
                    options.settings?.ui?.codexTypesettingPreferences,
                    options.settings?.translation?.targetLanguage ?? "ko",
                  ),
                  sfxRendering,
                }
              : undefined,
        },
      ),
    [context, options.settings],
  );
}

async function translateSoundEffects(
  targets: StartSoundEffectTranslationRequest["targets"],
  inpaintAfterTranslation: boolean,
  autoFontMatching: boolean,
  prepareRequest: PrepareSoundEffectTranslationRequest | undefined,
  context: SoundEffectActionContext,
): Promise<StartSoundEffectTranslationResult | null> {
  const chapter = context.currentChapter;
  if (
    !chapter ||
    (context.jobActive && !context.resumeImageRunId) ||
    (context.ideogramLettering && context.modelResourceBusy) ||
    (targets.length === 0 && !prepareRequest)
  ) {
    return null;
  }
  try {
    return await runSoundEffectTranslation({
      autoFontMatching,
      chapter,
      context,
      inpaintAfterTranslation,
      prepareRequest,
      targets,
    });
  } catch (error) {
    failSoundEffectTranslationJob(
      context,
      context.t("soundEffectTranslation.failed"),
      formatTranslationActionError(
        error,
        context.t("soundEffectTranslation.startFailed"),
      ),
      crypto.randomUUID(),
    );
    return null;
  }
}

async function runSoundEffectTranslation({
  autoFontMatching,
  chapter,
  context,
  inpaintAfterTranslation,
  prepareRequest,
  targets,
}: {
  autoFontMatching: boolean;
  chapter: NonNullable<SoundEffectActionContext["currentChapter"]>;
  context: SoundEffectActionContext;
  inpaintAfterTranslation: boolean;
  prepareRequest?: PrepareSoundEffectTranslationRequest;
  targets: StartSoundEffectTranslationRequest["targets"];
}): Promise<StartSoundEffectTranslationResult> {
  const prepared = await prepareSoundEffectTargets(
    chapter,
    targets,
    prepareRequest,
    context,
  );
  context.onPrepared?.();
  if (prepared.completed) {
    await refreshSoundEffectLibrary(context);
    reportResult(prepared.completed, context, crypto.randomUUID());
    return prepared.completed;
  }
  context.setJobState({
    id: "pending-sound-effect-translation",
    kind: "sound-effect-translation",
    status: "starting",
    progressText: context.t("soundEffectTranslation.preparing"),
    phase: "booting",
  });
  if (!context.resumeImageRunId) await context.beforeTranslate?.();
  const result = await analysisGateway.startSoundEffectTranslation({
    resumeImageRunId: context.resumeImageRunId,
    chapterId: chapter.id,
    targets: prepared.targets,
    ...(context.codexTypesetting
      ? { codexTypesetting: context.codexTypesetting }
      : {}),
    ...(context.ideogramLettering
      ? { ideogramLettering: context.ideogramLettering }
      : {}),
    inpaintAfterTranslation,
    autoFontMatching,
  });
  mergeSoundEffectTranslationResult(result, context);
  await refreshSoundEffectLibrary(context);
  reportResult(result, context);
  return result;
}

async function prepareSoundEffectTargets(
  chapter: NonNullable<SoundEffectActionContext["currentChapter"]>,
  targets: StartSoundEffectTranslationRequest["targets"],
  prepareRequest: PrepareSoundEffectTranslationRequest | undefined,
  context: SoundEffectActionContext,
): Promise<{
  targets: StartSoundEffectTranslationRequest["targets"];
  completed?: StartSoundEffectTranslationResult;
}> {
  const chapterBeforeSave =
    context.currentChapterRef.current?.id === chapter.id
      ? context.currentChapterRef.current
      : chapter;
  if (context.savePageNow) {
    const pageIds = new Set(
      (prepareRequest?.pages ?? targets).map((page) => page.pageId),
    );
    for (const pageId of pageIds) await context.savePageNow(chapter.id, pageId);
  } else {
    await context.saveNow();
  }
  const savedChapter = context.currentChapterRef.current;
  const authoritativeChapter =
    savedChapter?.id === chapter.id ? savedChapter : chapter;
  if (!prepareRequest) {
    return { targets: refreshTargetRevisions(authoritativeChapter, targets) };
  }
  const currentPrepareRequest = refreshPrepareRequestRevisions(
    chapterBeforeSave,
    authoritativeChapter,
    prepareRequest,
  );
  const prepared = await libraryGateway.prepareSoundEffectTranslation(
    currentPrepareRequest,
  );
  context.mergeLiveChapter(prepared.chapter);
  for (const page of currentPrepareRequest.pages) {
    context.syncSavedPageVersion(prepared.chapter, page.pageId);
  }
  return prepared.targets.length > 0
    ? { targets: prepared.targets }
    : {
        targets: [],
        completed: {
          status: "completed",
          chapter: prepared.chapter,
          createdBlocksByPage: [],
          translatedRegionCount: 0,
          remainingRegionCount: summarizeSoundEffectReviewChapter(
            prepared.chapter.pages,
          ).pendingCount,
        },
      };
}

function refreshPrepareRequestRevisions(
  chapterBeforeSave: NonNullable<SoundEffectActionContext["currentChapter"]>,
  chapterAfterSave: NonNullable<SoundEffectActionContext["currentChapter"]>,
  request: PrepareSoundEffectTranslationRequest,
): PrepareSoundEffectTranslationRequest {
  if (
    chapterBeforeSave.id !== request.chapterId ||
    chapterAfterSave.id !== request.chapterId
  ) {
    return request;
  }
  const pagesBeforeSave = new Map(
    chapterBeforeSave.pages.map((page) => [page.id, page]),
  );
  const pagesAfterSave = new Map(
    chapterAfterSave.pages.map((page) => [page.id, page]),
  );
  let changed = false;
  const pages = request.pages.map((draft) => {
    const pageBeforeSave = pagesBeforeSave.get(draft.pageId);
    const pageAfterSave = pagesAfterSave.get(draft.pageId);
    if (!pageBeforeSave || !pageAfterSave) return draft;

    // A local save can update the completion receipt while auto-export adds
    // a derived mask. Validate each transition before advancing the draft.
    if (
      !resolveCompatibleSoundEffectRevision(pageBeforeSave, draft.pageRevision)
    )
      return draft;
    const afterRevision = resolveCompatibleSoundEffectRevision(
      pageAfterSave,
      createSoundEffectReviewPageRevision({
        ...pageBeforeSave,
        translationCompletion: pageAfterSave.translationCompletion,
      }),
    );
    if (!afterRevision || draft.pageRevision === afterRevision) {
      return draft;
    }
    changed = true;
    return { ...draft, pageRevision: afterRevision };
  });
  return changed ? { ...request, pages } : request;
}

function mergeSoundEffectTranslationResult(
  result: StartSoundEffectTranslationResult,
  context: SoundEffectActionContext,
): void {
  if (!result.chapter) return;
  context.mergeLiveChapter(result.chapter);
  for (const page of result.createdBlocksByPage) {
    context.syncSavedPageVersion(result.chapter, page.pageId);
  }
}

async function refreshSoundEffectLibrary(
  context: SoundEffectActionContext,
): Promise<void> {
  await refreshLibraryWithWarning(
    context.refreshLibrary,
    context.pushStatus,
    context.t,
    context.notificationPort,
  );
}

function refreshTargetRevisions(
  chapter: NonNullable<SoundEffectActionContext["currentChapter"]>,
  targets: StartSoundEffectTranslationRequest["targets"],
): StartSoundEffectTranslationRequest["targets"] {
  const pages = new Map(chapter.pages.map((page) => [page.id, page]));
  return targets.map((target) => {
    const page = pages.get(target.pageId);
    if (!page) return target;
    return {
      ...target,
      pageRevision: createSoundEffectReviewPageRevision(page),
    };
  });
}

function reportResult(
  result: StartSoundEffectTranslationResult,
  context: SoundEffectActionContext,
  executionId?: string,
): void {
  if (result.status === "failed") {
    failSoundEffectTranslationJob(
      context,
      context.t("soundEffectTranslation.failed"),
      result.error || context.t("soundEffectTranslation.startFailed"),
    );
    return;
  }
  if (result.status === "cancelled") {
    context.pushStatus(context.t("soundEffectTranslation.cancelled"));
    return;
  }
  const partial = result.status === "partial";
  context.setJobState({
    id: "sound-effect-translation-result",
    executionId,
    kind: "sound-effect-translation",
    status: result.status,
    progressText: context.t(
      partial
        ? "soundEffectTranslation.partial"
        : "soundEffectTranslation.completed",
    ),
    phase: partial ? "partial" : "done",
    detail:
      result.error ||
      (context.resumeImageRunId
        ? "저장된 효과음 이미지 작업을 완료했습니다."
        : context.t("soundEffectTranslation.summary", {
            translated: result.translatedRegionCount,
            remaining: result.remainingRegionCount,
          })),
  });
  context.pushStatus(
    result.error ||
      (context.resumeImageRunId
        ? "저장된 효과음 이미지 작업을 완료했습니다."
        : context.t("soundEffectTranslation.summary", {
            translated: result.translatedRegionCount,
            remaining: result.remainingRegionCount,
          })),
  );
  for (const warning of result.warnings ?? []) {
    context.pushStatus(warning);
  }
}

function failSoundEffectTranslationJob(
  context: SoundEffectActionContext,
  progressText: string,
  detail: string,
  executionId?: string,
): void {
  context.setJobState({
    id: "failed-sound-effect-translation",
    executionId,
    kind: "sound-effect-translation",
    status: "failed",
    progressText,
    phase: "failed",
    detail,
  });
  context.pushStatus(detail);
}
