import { useBlockEditingActions } from "../../hooks/useBlockEditingActions";
import { useCurrentChapterUpdater } from "../../hooks/useCurrentChapterUpdater";
import { useImportShareActions } from "../../hooks/useImportShareActions";
import { usePageRetranslationAction } from "../../hooks/usePageRetranslationAction";
import { useRegionTranslationPreparation } from "../../hooks/useRegionTranslationPreparation";
import {
  useTranslationActions,
  type UseTranslationActionsOptions,
} from "../../hooks/useTranslationActions";
import type { ChapterSessionController } from "./useChapterSessionController";
import { isChapterMutationBlocked } from "./workspaceActivity";
import { useAppSessionWorkspaceHistory } from "./useAppSessionWorkspaceHistory";
import { useFonts } from "../../fonts/useFonts";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { captureWorkspaceChapterEditSnapshot } from "../../lib/workspaceHistory";
import { resolveSourceReadingDirection } from "../../../../shared/translationLanguages";
import { resolveReadingDirection } from "../../../../shared/blockReadingOrder";
import {
  activityResourcesConflict,
  pageContentResource,
} from "../../../../shared/appActivityTypes";

export function useTranslationController(
  chapter: ChapterSessionController,
  clearRetouchHistory: () => void,
) {
  const { options: fontOptions } = useFonts();
  const availableFontIds = useMemo(
    () => new Set(fontOptions.map((font) => font.id)),
    [fontOptions],
  );
  const workspaceHistory = useAppSessionWorkspaceHistory(chapter);
  const importShareActions = useImportShareController(
    chapter,
    workspaceHistory.reset,
  );
  const translationActions = useTranslationActionController(
    chapter,
    workspaceHistory,
    clearRetouchHistory,
  );
  const updateCurrentChapter = useCurrentChapterUpdater({
    assertPagesEditable: (ids) => assertChapterPagesEditable(chapter, ids),
    currentChapterRef: chapter.core.currentChapterRef,
    markDirty: chapter.persistence.markDirty,
    setCurrentChapter: chapter.core.setCurrentChapter,
    selection: {
      selectedPageId: chapter.core.selectedPageId,
      selectedBlockId: chapter.core.selectedBlockId,
      selectedBlockIds: chapter.core.selectedBlockIds,
    },
    workspaceHistory,
  });
  const retranslatePage = usePageRetranslationAction({
    askConfirm: chapter.confirmController.askConfirm,
    currentChapter: chapter.core.currentChapter,
    openRetranslateOptions: chapter.uiState.setRetranslatePageId,
    runAnalysis: translationActions.runAnalysis,
  });
  const blockEditingActions = useBlockEditingActions({
    clipboardBlocked:
      chapter.modalOpen ||
      Boolean(translationActions.regionTranslationDialog) ||
      chapter.derivedState.showingOriginalPeek ||
      !chapter.uiState.showTextBlocks,
    availableFontIds,
    blockStylePresets: chapter.settingsDialog.settings?.blockStylePresets,
    currentChapter: chapter.core.currentChapter,
    jobActive: isChapterMutationBlocked({ ...chapter, workspaceHistory }),
    pushStatus: chapter.statusLog.pushStatus,
    readingDirection: resolveReadingDirection(
      chapter.core.library.works.find(
        (work) => work.id === chapter.core.currentChapter?.workId,
      )?.readingDirection,
      resolveSourceReadingDirection(
        chapter.settingsDialog.settings?.translation?.sourceLanguage,
      ),
    ),
    selectedBlock: chapter.derivedState.selectedBlock,
    selectedBlockIds: chapter.derivedState.selectedBlockIds,
    selectedPage: chapter.derivedState.selectedPage,
    selectedPageEditLocked:
      chapter.derivedState.selectedPageEditLocked || workspaceHistory.busy,
    stageRef: chapter.core.stageRef,
    setSelectedBlockId: chapter.core.setSelectedBlockId,
    setSelectedBlockIds: chapter.core.setSelectedBlockIds,
    setShowBlockChrome: chapter.uiState.setShowBlockChrome,
    updateCurrentChapter,
  });

  return {
    blockEditingActions,
    importShareActions,
    retranslatePage,
    translationActions,
    updateCurrentChapter,
    workspaceHistory,
  };
}

function assertChapterPagesEditable(
  chapter: ChapterSessionController,
  ids: readonly string[],
): void {
  const state = chapter.derivedState.activities;
  const current = chapter.core.currentChapterRef.current;
  if (!state || !current) return;
  const resources = ids.map((id) => pageContentResource(current.id, id));
  if (
    state.activities.some((activity) =>
      activityResourcesConflict(resources, activity.resources),
    ) ||
    (chapter.derivedState.selectedPageEditLocked &&
      ids.includes(chapter.core.selectedPageId ?? ""))
  ) {
    throw new Error("이 페이지를 처리하거나 결과를 저장 중입니다.");
  }
}

export type TranslationController = ReturnType<typeof useTranslationController>;

function useImportShareController(
  chapter: ChapterSessionController,
  resetWorkspaceHistory: () => void,
) {
  const getNavigationKey = useNavigationIdentity(
    chapter.core.currentChapter?.id,
    chapter.core.selectedPageId,
  );
  return useImportShareActions({
    applyChapter: chapter.libraryActions.applyChapter,
    askConfirm: chapter.confirmController.askConfirm,
    dirty: chapter.persistence.dirty,
    getNavigationKey,
    importPreview: chapter.importShareModal.importPreview,
    setImportModalOpen: chapter.importShareModal.setImportModalOpen,
    setImportDraft: chapter.importShareModal.setImportDraft,
    setImportFeedback: chapter.importShareModal.setImportFeedback,
    openTranslateOptions: chapter.uiState.openTranslateOptions,
    pushStatus: chapter.statusLog.pushStatus,
    refreshLibrary: chapter.libraryActions.refreshLibrary,
    saveNow: chapter.persistence.saveNow,
    setImportBusy: chapter.importShareModal.setImportBusy,
    setImportPreview: chapter.importShareModal.setImportPreview,
    setShareExportBusy: chapter.importShareModal.setShareExportBusy,
    setShareExportDraft: chapter.importShareModal.setShareExportDraft,
    setShareExportOpen: chapter.importShareModal.setShareExportOpen,
    setShareImportBusy: chapter.importShareModal.setShareImportBusy,
    setShareImportDraft: chapter.importShareModal.setShareImportDraft,
    setShareImportPreview: chapter.importShareModal.setShareImportPreview,
    setTranslationSourceOpen: chapter.importShareModal.setTranslationSourceOpen,
    setWebImportOpen: chapter.importShareModal.setWebImportOpen,
    shareImportPreview: chapter.importShareModal.shareImportPreview,
    resetWorkspaceHistory,
  });
}

function useNavigationIdentity(
  currentChapterId: string | undefined,
  selectedPageId: string | null,
): () => string {
  const revisionRef = useRef(0);
  const currentIdentity = [currentChapterId ?? "", selectedPageId ?? ""].join(
    ":",
  );
  const previousIdentityRef = useRef(currentIdentity);
  const navigationIdentityRef = useRef(`0:${currentIdentity}`);
  useEffect(() => {
    if (previousIdentityRef.current === currentIdentity) {
      return;
    }
    previousIdentityRef.current = currentIdentity;
    revisionRef.current += 1;
    navigationIdentityRef.current = `${revisionRef.current}:${currentIdentity}`;
  }, [currentIdentity]);
  return () => navigationIdentityRef.current;
}

function useTranslationActionController(
  chapter: ChapterSessionController,
  workspaceHistory: ReturnType<typeof useAppSessionWorkspaceHistory>,
  clearRetouchHistory: () => void,
) {
  const prepareRegionTranslation = useRegionTranslationPreparation({
    modelProvider: chapter.settingsDialog.settings?.modelProvider,
    pushStatus: chapter.statusLog.pushStatus,
  });
  const uiDefaults = chapter.settingsDialog.settings?.ui ?? {};
  const recordTranslationCheckpoint = useCallback<
    NonNullable<UseTranslationActionsOptions["recordTranslationCheckpoint"]>
  >(
    ({ before, after, pageIds, label }) => {
      const selection = {
        selectedPageId: chapter.core.selectedPageId,
        selectedBlockId: chapter.core.selectedBlockId,
        selectedBlockIds: chapter.core.selectedBlockIds,
      };
      workspaceHistory.recordChapterEdit({
        label,
        before: captureWorkspaceChapterEditSnapshot(before, selection, pageIds),
        after: captureWorkspaceChapterEditSnapshot(after, selection, pageIds),
      });
    },
    [
      chapter.core.selectedBlockId,
      chapter.core.selectedBlockIds,
      chapter.core.selectedPageId,
      workspaceHistory,
    ],
  );

  return useTranslationActions({
    settings: chapter.settingsDialog.settings,
    beforeTranslate: prepareRegionTranslation,
    savePageNow: chapter.persistence.savePageNow,
    clearPageImageCache: chapter.derivedState.clearPageImageCache,
    clearRetouchHistory,
    currentChapter: chapter.core.currentChapter,
    currentChapterRef: chapter.core.currentChapterRef,
    flowCancellationRef: chapter.uiState.jobFlowCancellationRef,
    jobActive: chapter.derivedState.translationModelBusy,
    modelResourceBusy: chapter.derivedState.modelResourceBusy,
    rendererFlowActiveRef: chapter.uiState.jobFlowActiveRef,
    exclusiveFlowActiveRef: chapter.uiState.exclusiveFlowActiveRef,
    activities: chapter.derivedState.activities,
    library: chapter.core.library,
    mergeLiveChapter: chapter.mergeLiveChapter,
    pushStatus: chapter.statusLog.pushStatus,
    refreshLibrary: chapter.libraryActions.refreshLibrary,
    saveNow: chapter.persistence.saveNow,
    selectedPage: chapter.derivedState.selectedPage,
    translationWorkflowDefault:
      uiDefaults.translationWorkflowDefault ?? "cumulative",
    cumulativeContextDetailDefault:
      uiDefaults.cumulativeContextDetailDefault ?? "detailed",
    autoFontMatchingDefault: uiDefaults.autoFontMatchingDefault ?? false,
    naturalTextLayoutDefault: uiDefaults.naturalTextLayoutDefault ?? false,
    aiFontSizeMatchingDefault:
      uiDefaults.aiFontSizeMatchingDefault ??
      uiDefaults.fontSizeAutoFitDefault ??
      true,
    recordImageEdit: workspaceHistory.recordImageEdit,
    recordTranslationCheckpoint,
    setCurrentChapter: chapter.core.setCurrentChapter,
    setFlowActive: chapter.uiState.setTranslationFlowActive,
    setShowBlockChrome: chapter.uiState.setShowBlockChrome,
    setJobState: chapter.core.setJobState,
    setSelectedBlockId: chapter.core.setSelectedBlockId,
    syncSavedPageVersion: chapter.persistence.syncSavedPageVersion,
  });
}
