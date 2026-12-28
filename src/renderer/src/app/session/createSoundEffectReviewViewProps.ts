import { isWorkContextReadBlocked } from "./workspaceActivity";
import { createSoundEffectReviewPageRevision } from "../../../../shared/pageRevision";
import type { SoundEffectTranslationLauncherProps } from "../../components/SoundEffectTranslationLauncher";
import type { SoundEffectTranslationModalProps } from "../../components/SoundEffectTranslationModal";
import { summarizeSoundEffectReviewChapter } from "../../lib/soundEffectReviewRegions";
import type { AppSessionViewProps } from "./AppSessionView";
import type { AppSessionViewModel } from "./appSessionViewModel";
import {
  createPersistUiDefaults,
  ideogramMemoryPreference,
} from "./createTranslationModalProps";

export function createSoundEffectTranslationLauncherProps({
  core,
  uiState,
}: Pick<
  AppSessionViewModel,
  "core" | "derivedState" | "uiState"
>): SoundEffectTranslationLauncherProps {
  const chapter = core.currentChapter;
  const summary = summarizeSoundEffectReviewChapter(chapter?.pages ?? []);
  return {
    active: uiState.soundEffectTranslationOpen,
    available: Boolean(chapter?.pages.length),
    disabled: false,
    pendingCount: summary.pendingCount,
    onOpen: () => {
      uiState.setSelectedSoundEffectReviewRegionId(null);
      uiState.setSoundEffectReviewVisible(false);
      uiState.setSoundEffectTranslationOpen(true);
    },
  };
}

type WorkspaceReviewProps = Pick<
  AppSessionViewProps["workspaceProps"],
  | "onExitSoundEffectReview"
  | "onDismissSoundEffectReviewRegion"
  | "onOpenSoundEffectTranslation"
  | "onSelectSoundEffectReviewRegion"
  | "onTranslateSoundEffectReviewRegion"
  | "selectedSoundEffectReviewRegionId"
  | "showSoundEffectReview"
>;

export function createWorkspaceSoundEffectReviewProps({
  derivedState,
  libraryActions,
  settingsDialog,
  translationActions,
  uiState,
}: Pick<
  AppSessionViewModel,
  | "derivedState"
  | "libraryActions"
  | "settingsDialog"
  | "translationActions"
  | "uiState"
>): WorkspaceReviewProps {
  const selectedPage = derivedState.selectedPage;
  const ui = settingsDialog.settings?.ui;
  const closeReview = (): void => {
    uiState.setSelectedSoundEffectReviewRegionId(null);
    uiState.setSoundEffectReviewVisible(false);
  };
  return {
    showSoundEffectReview: Boolean(
      selectedPage && uiState.soundEffectReviewVisible,
    ),
    selectedSoundEffectReviewRegionId:
      uiState.selectedSoundEffectReviewRegionId,
    onSelectSoundEffectReviewRegion:
      uiState.setSelectedSoundEffectReviewRegionId,
    onDismissSoundEffectReviewRegion: async (regionId) => {
      if (!selectedPage) return;
      await libraryActions.dismissSoundEffectReviewRegion(
        selectedPage.id,
        regionId,
      );
      uiState.setSelectedSoundEffectReviewRegionId(null);
    },
    onExitSoundEffectReview: closeReview,
    onOpenSoundEffectTranslation: () => {
      closeReview();
      uiState.setSoundEffectTranslationOpen(true);
    },
    onTranslateSoundEffectReviewRegion: (region) => {
      if (!selectedPage) return;
      const target = {
        pageId: selectedPage.id,
        pageRevision: createSoundEffectReviewPageRevision(selectedPage),
        regionIds: [region.id],
      };
      closeReview();
      void translationActions.translateSoundEffects(
        [target],
        ui?.sfxInpaintAfterTranslationDefault ?? false,
        ui?.sfxAutoFontMatchingDefault ?? false,
      );
    },
  };
}

export function createSoundEffectTranslationModalProps({
  core,
  libraryActions,
  derivedState,
  settingsDialog,
  translationActions,
  uiState,
}: Pick<
  AppSessionViewModel,
  | "core"
  | "derivedState"
  | "libraryActions"
  | "settingsDialog"
  | "translationActions"
  | "uiState"
>): SoundEffectTranslationModalProps | null {
  const chapter = core.currentChapter;
  if (!chapter || !uiState.soundEffectTranslationOpen) return null;
  return {
    chapter,
    currentPageId: derivedState.selectedPage?.id,
    onRestore: libraryActions.restoreSoundEffectReview,
    onSaveText: libraryActions.saveSoundEffectText,
    settings: settingsDialog.settings,
    q4LowMemory: ideogramMemoryPreference(settingsDialog.settings),
    ...soundEffectExecutionSettings(settingsDialog),
    jobActive: derivedState.translationModelBusy,
    modelResourceBusy: derivedState.modelResourceBusy,
    reservedPageIds: derivedState.removalLockedPageIds,
    workContextBusy: isWorkContextReadBlocked(
      derivedState.activities,
      chapter.workId,
    ),
    onPersistDefaults: createPersistUiDefaults(settingsDialog),
    onClose: () => uiState.setSoundEffectTranslationOpen(false),
    onResume: (recovery) => {
      uiState.setSoundEffectTranslationOpen(false);
      void translationActions.translateSoundEffects(
        recovery.targets,
        recovery.eraseOriginal,
        false,
        undefined,
        recovery.ideogramLettering ??
          (recovery.output === "image" ? "image" : "font"),
        recovery.runId,
      );
    },
    onStart: (
      request,
      inpaintAfterTranslation,
      autoFontMatching,
      sfxRendering,
    ) =>
      new Promise<boolean>((resolve, reject) => {
        // A page can become busy between the last render and the atomic save.
        // Only hand off a review after its edits have been accepted.
        void translationActions
          .translateSoundEffects(
            [],
            inpaintAfterTranslation,
            autoFontMatching,
            request,
            sfxRendering,
            undefined,
            () => {
              uiState.setSelectedSoundEffectReviewRegionId(null);
              uiState.setSoundEffectReviewVisible(false);
              resolve(true);
            },
          )
          .then(() => resolve(false), reject);
      }),
  };
}

function soundEffectExecutionSettings(
  settingsDialog: AppSessionViewModel["settingsDialog"],
) {
  const ui = settingsDialog.settings?.ui;
  return {
    sfxRenderingDefault: ui?.codexTypesettingPreferences?.sfxRendering,
    autoFontMatchingDefault: ui?.sfxAutoFontMatchingDefault ?? false,
    inpaintAfterTranslationDefault:
      ui?.sfxInpaintAfterTranslationDefault ?? false,
  };
}
