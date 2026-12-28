import {
  useSoundEffectTextEntry,
  type SaveSoundEffectText,
} from "./useSoundEffectTextEntry";
import {
  SoundEffectTextFields,
  SoundEffectTextActions,
  SoundEffectTextButton,
} from "./SoundEffectTextEntry";
import { SoundEffectImageRecoveryAction } from "./SoundEffectImageRecoveryAction";
import { SoundEffectGenerationOptions } from "./SoundEffectGenerationOptions";
import React from "react";
import { useTranslation } from "react-i18next";
import type {
  PrepareSoundEffectTranslationRequest,
  SoundEffectIdeogramOptions,
  SoundEffectImageRecovery,
  RestoreSoundEffectReviewRequest,
} from "../../../shared/analysisTypes";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import type { AppSettings, UiSettings } from "../../../shared/settingsTypes";
import {
  PagePickerModalActionButtons,
  PagePickerModalShell,
} from "./PagePickerModalShell";
import { SoundEffectTranslationReviewPicker } from "./SoundEffectTranslationReviewPicker";
import styles from "./SoundEffectTranslationModal.module.css";
import {
  useSoundEffectExecution,
  useSoundEffectTranslationModalState,
} from "./useSoundEffectTranslationModalState";

export type SoundEffectTranslationModalProps = {
  settings?: AppSettings | null;
  sfxRenderingDefault?: "image" | "font";
  q4LowMemory?: "on" | "off" | "unavailable";
  chapter: ChapterSnapshot;
  currentPageId?: string;
  /** A job the current translation provider cannot run beside. */
  jobActive: boolean;
  reservedPageIds?: ReadonlySet<string>;
  workContextBusy?: boolean;
  /** Local lettering and erasure both need exclusive use of the model runtime. */
  modelResourceBusy?: boolean;
  autoFontMatchingDefault?: boolean;
  inpaintAfterTranslationDefault?: boolean;
  onClose: () => void;
  onResume?: (recovery: SoundEffectImageRecovery) => void;
  onSaveText?: SaveSoundEffectText;
  onRestore?: (
    request: RestoreSoundEffectReviewRequest,
  ) => Promise<ChapterSnapshot>;
  onPersistDefaults?: (patch: Partial<UiSettings>) => void;
  onStart: (
    request: PrepareSoundEffectTranslationRequest,
    inpaintAfterTranslation: boolean,
    autoFontMatching: boolean,
    sfxRendering?: "image" | "font" | SoundEffectIdeogramOptions,
  ) => void | Promise<void | boolean>;
};

export function SoundEffectTranslationModal(
  props: SoundEffectTranslationModalProps,
): React.JSX.Element {
  const {
    chapter,
    currentPageId,
    settings,
    jobActive,
    onClose,
    onSaveText,
    onStart,
    onResume,
  } = props;
  const { t } = useTranslation("components");
  const execution = useSoundEffectExecution(props);
  const state = useSoundEffectTranslationModalState({
    ...props,
    autoFontMatchingDefault: props.autoFontMatchingDefault ?? false,
    inpaintAfterTranslationDefault:
      props.inpaintAfterTranslationDefault ?? false,
    onStart: (request, erase, font) => {
      if (execution.ideogramLettering)
        return onStart(request, erase, false, execution.ideogramLettering);
      if (execution.output === "image")
        return onStart(request, erase, false, "image");
      if (erase && execution.eraseEngine === "codex")
        return onStart(request, erase, font, "font");
      return onStart(request, erase, font);
    },
  });

  const busy = jobActive || state.resetReview.busy || state.submitting;
  const startIssue = useSoundEffectStartIssue(props, state, execution);
  const manual = useSoundEffectTextEntry(state, busy, onSaveText);
  const controls = { state, manual, execution };
  return (
    <PagePickerModalShell
      title={t("soundEffectReview.modalTitle")}
      width="min(1480px, 100%)"
      onClose={manual.active ? manual.cancel : onClose}
      onKeyDown={manual.active ? undefined : state.onKeyDown}
      closeDisabled={
        state.resetReview.busy || state.submitting || manual.saving
      }
      bodyClassName={styles.modalBody}
      footerActions={
        <SoundEffectTranslationActions
          {...controls}
          busy={busy || Boolean(startIssue)}
          onClose={onClose}
          chapter={chapter}
          onResume={onResume}
        />
      }
      footerLeading={
        manual.active ? (
          <SoundEffectTextFields model={manual} />
        ) : (
          <SoundEffectGenerationOptions
            state={state}
            execution={execution}
            startIssue={startIssue}
          />
        )
      }
    >
      <ReviewPicker
        settings={settings}
        chapter={chapter}
        currentPageId={currentPageId}
        busy={busy || manual.active}
        state={state}
      />
    </PagePickerModalShell>
  );
}

function useSoundEffectStartIssue(
  props: SoundEffectTranslationModalProps,
  state: ReturnType<typeof useSoundEffectTranslationModalState>,
  execution: ReturnType<typeof useSoundEffectExecution>,
) {
  const { t } = useTranslation("components");
  const pageBusy = state.prepareRequest.pages.some(({ pageId }) =>
    props.reservedPageIds?.has(pageId),
  );
  return pageBusy
    ? t("soundEffectReview.pageBusy")
    : state.includedCount === 0
      ? null
      : props.workContextBusy
        ? t("soundEffectReview.workBusy")
        : execution.translationIssue;
}

function ReviewPicker({
  settings,
  chapter,
  currentPageId,
  busy,
  state,
}: Pick<
  SoundEffectTranslationModalProps,
  "chapter" | "currentPageId" | "settings"
> & {
  busy: boolean;
  state: ReturnType<typeof useSoundEffectTranslationModalState>;
}) {
  return (
    <SoundEffectTranslationReviewPicker
      settings={settings}
      chapterTitle={chapter.title}
      currentPageId={currentPageId}
      disabled={busy}
      resetReview={state.resetReview}
      draftPages={state.draftPages}
      selectedRegion={state.selectedRegion}
      showAllPages={state.showAllPages}
      showTranslations={state.showTranslations}
      onDraftChange={state.setDraftPages}
      onSelectedRegionChange={state.setSelectedRegion}
      onShowAllPagesChange={state.setShowAllPages}
      onShowTranslationsChange={state.setShowTranslations}
    />
  );
}
function SoundEffectTranslationActions({
  manual,
  state,
  busy,
  onClose,
  chapter,
  onResume,
  execution,
}: Pick<SoundEffectTranslationModalProps, "chapter" | "onResume"> & {
  manual: ReturnType<typeof useSoundEffectTextEntry>;
  execution: ReturnType<typeof useSoundEffectExecution>;
  state: ReturnType<typeof useSoundEffectTranslationModalState>;
  busy: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("components");
  if (manual.active) return <SoundEffectTextActions model={manual} />;
  const { codexAvailable, modelResourceBusy } = execution;
  const disabled =
    busy ||
    !state.prepareRequest.pages.length ||
    (state.includedCount > 0 &&
      isSoundEffectRunDisabled(execution, state.inpaintAfterTranslation));
  return (
    <>
      <SoundEffectTextButton model={manual} />
      {onResume && (
        <SoundEffectImageRecoveryAction
          chapter={chapter}
          disabled={state.resetReview.busy || state.submitting}
          codexAvailable={codexAvailable}
          modelResourceBusy={modelResourceBusy}
          onResume={onResume}
        />
      )}
      <PagePickerModalActionButtons
        cancel={{
          label: t("common.cancel"),
          onClick: onClose,
          disabled: state.resetReview.busy || state.submitting,
        }}
        confirm={{
          label: t(
            state.includedCount > 0
              ? "soundEffectReview.startSelected"
              : "soundEffectReview.reviewComplete",
            { count: state.includedCount },
          ),
          onClick: state.start,
          disabled,
        }}
      />
    </>
  );
}

function isSoundEffectRunDisabled(
  execution: ReturnType<typeof useSoundEffectExecution>,
  inpaintAfterTranslation: boolean,
): boolean {
  if (execution.ideogramLettering) return execution.modelResourceBusy;
  const useCodex =
    execution.output === "image" ||
    (inpaintAfterTranslation && execution.eraseEngine === "codex");
  return (
    (inpaintAfterTranslation && execution.modelResourceBusy) ||
    (useCodex && !execution.codexAvailable)
  );
}
