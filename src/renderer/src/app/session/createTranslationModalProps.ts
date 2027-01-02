import { supportsIdeogramQ4LowMemory } from "../../../../shared/imageTranslationOptions";
import { DEFAULT_IDEOGRAM_MODEL } from "../../../../shared/ideogramModels";
import { addRegion, regionBatchState } from "../../lib/regionBatchSelection";
import { pendingPageEdits } from "../../lib/pageEditBarrier";
import { ideogramGateway } from "../../api/ideogramGateway";
import {
  type CommitIdeogramLetteringRequest,
  applyApprovedIdeogramLettering,
  assertIdeogramLetteringTarget,
} from "../../../../shared/ideogramLettering";
import type { createPageRevision } from "../../../../shared/pageRevision";
import type { MangaPage } from "../../../../shared/libraryTypes";
import type { UiSettings } from "../../../../shared/settingsTypes";
import type { AppSessionViewProps } from "./AppSessionView";
import type { AppSessionViewModel } from "./appSessionViewModel";

export function ideogramMemoryPreference(
  settings: AppSessionViewModel["settingsDialog"]["settings"],
): NonNullable<AppSessionViewProps["letteringEditorProps"]>["q4LowMemory"] {
  if (!supportsIdeogramQ4LowMemory(settings)) return "unavailable";
  return settings?.ideogramLettering?.q4LowMemory ? "on" : "off";
}

async function commitLettering(
  model: AppSessionViewModel,
  request: CommitIdeogramLetteringRequest,
) {
  const { chapterId, pageId } = request.target;
  const { derivedState, persistence } = model;
  const finish = pendingPageEdits.begin(chapterId, pageId);
  try {
    const result = await ideogramGateway.commitIdeogramLettering(request);
    const { chapter, historyTransaction } = result;
    if (
      chapter.id !== chapterId ||
      result.pageId !== pageId ||
      !historyTransaction
    )
      throw new Error("Invalid lettering commit");
    derivedState.clearPageImageCache();
    persistence.syncSavedPageVersion(chapter, pageId);
    model.mergeLiveChapter(chapter);
    model.workspaceHistory.recordImageEdit({
      label: model.commandRegistry.labels["generate-ideogram-lettering"],
      transactionId: historyTransaction.transactionId,
      targets: historyTransaction.targets,
    });
  } catch (error) {
    finish(error);
    throw error;
  } finally {
    finish();
  }
}

export function createLetteringReview(
  model: AppSessionViewModel,
  page: MangaPage,
  selection: NonNullable<AppSessionViewModel["uiState"]["letteringSelection"]>,
  revisionOf: typeof createPageRevision,
): NonNullable<AppSessionViewProps["letteringEditorProps"]> {
  const { core, derivedState, persistence, updateCurrentChapter, uiState } =
    model;
  const { settings } = model.settingsDialog;
  const { chapterId, pageId, blockIds } = selection;
  const target = { chapterId, pageId, revision: revisionOf(page) };
  const check = () => {
    const chapter = core.currentChapterRef.current;
    const latest = chapter?.pages.find((item) => item.id === pageId);
    if (!latest || !chapter || core.selectedPageIdRef.current !== pageId)
      throw new Error("Lettering selection expired");
    assertIdeogramLetteringTarget(chapter.id, latest, target, revisionOf);
  };
  return {
    target,
    page,
    blockIds,
    initialModel: settings?.ideogramLettering?.model ?? DEFAULT_IDEOGRAM_MODEL,
    q4LowMemory: ideogramMemoryPreference(settings),
    image:
      derivedState.selectedPageImageDataUrlPageId === pageId
        ? derivedState.selectedPageImageDataUrl
        : "",
    original:
      derivedState.selectedPageOriginalImageDataUrlPageId === pageId
        ? derivedState.selectedPageOriginalImageDataUrl
        : "",
    check,
    async save() {
      await pendingPageEdits.flushEditors(chapterId, pageId);
      check();
      await persistence.savePageNow(chapterId, pageId);
      check();
      return target;
    },
    async commit(request) {
      check();
      return commitLettering(model, request);
    },
    apply(approved) {
      check();
      updateCurrentChapter(
        pageId,
        (chapter) => {
          const latest = chapter.pages.find((item) => item.id === pageId);
          if (!latest) throw new Error("Lettering page missing");
          const updated = applyApprovedIdeogramLettering(
            chapter.id,
            latest,
            approved,
            revisionOf,
          );
          return {
            ...chapter,
            pages: chapter.pages.map((item) =>
              item.id === pageId ? updated : item,
            ),
          };
        },
        { label: model.commandRegistry.labels["generate-ideogram-lettering"] },
      );
    },
    onClose: () => uiState.setLetteringSelection(null),
  };
}

export function createRegionDialogProps({
  core,
  translationActions,
}: AppSessionViewModel) {
  const dialog = translationActions.regionTranslationDialog;
  if (!dialog) return null;
  return {
    ...dialog,
    onMore: () => {
      dialog.onClose();
      core.setRegionSelection(
        regionBatchState(
          addRegion(
            {
              items: [],
              selectedId: null,
              pageId: dialog.page.id,
            },
            dialog.bbox,
          ),
        ),
      );
    },
  };
}

export function createTranslationOptionsProps({
  core,
  settingsDialog,
  translationActions,
  uiState,
}: AppSessionViewModel): AppSessionViewProps["translationOptionsProps"] {
  return uiState.translateOptionsOpen && core.currentChapter
    ? {
        settings: settingsDialog.settings,
        chapter: core.currentChapter,
        currentPageId: core.selectedPageId,
        initialScope: uiState.translateOptionsInitialScope,
        library: core.library,
        onClose: uiState.closeTranslateOptions,
        onPersistDefaults: createPersistUiDefaults(settingsDialog),
        onStartPageWorkflow: translationActions.runPageWorkflow,
        pageWorkflowStartIssue: translationActions.pageWorkflowStartIssue,
        onStart: (flowOptions) =>
          translationActions.runTranslationFlow(flowOptions),
        sourceLanguage: settingsDialog.settings?.translation?.sourceLanguage,
        targetLanguage: settingsDialog.settings?.translation?.targetLanguage,
        uiSettings: settingsDialog.settings?.ui,
      }
    : null;
}

export function createPageRetranslateProps({
  core,
  settingsDialog,
  translationActions,
  uiState,
}: AppSessionViewModel): AppSessionViewProps["pageRetranslateProps"] {
  const pageId = uiState.retranslatePageId;
  const page = pageId
    ? core.currentChapter?.pages.find((candidate) => candidate.id === pageId)
    : undefined;
  return pageId && page
    ? {
        blockCount: page.blocks.length,
        onClose: () => uiState.setRetranslatePageId(null),
        onPersistDefaults: createPersistUiDefaults(settingsDialog),
        onStart: (
          blockMode,
          naturalTextLayout,
          autoFontMatching,
          aiFontSizeMatching,
        ) =>
          void translationActions.runAnalysis(
            "single-page",
            pageId,
            undefined,
            blockMode,
            undefined,
            naturalTextLayout,
            autoFontMatching,
            aiFontSizeMatching,
          ),
        pageName: page.name,
        uiSettings: settingsDialog.settings?.ui,
      }
    : null;
}

export function createPersistUiDefaults(
  settingsDialog: AppSessionViewModel["settingsDialog"],
): (patch: Partial<UiSettings>) => void {
  return (patch) => {
    if (settingsDialog.settings) {
      void settingsDialog.saveSettingsQuietly({
        ...settingsDialog.settings,
        ui: { ...settingsDialog.settings.ui, ...patch },
      });
    }
  };
}
