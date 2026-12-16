import { addRegion, regionBatchState } from "../../lib/regionBatchSelection";
import type { UiSettings } from "../../../../shared/settingsTypes";
import type { AppSessionViewProps } from "./AppSessionView";
import type { AppSessionViewModel } from "./appSessionViewModel";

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
          void translationActions.runTranslationFlow(flowOptions),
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
