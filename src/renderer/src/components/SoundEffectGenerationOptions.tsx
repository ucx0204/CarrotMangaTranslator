import React from "react";
import { useTranslation } from "react-i18next";
import { ImageTranslationOptions } from "./ImageTranslationOptions";
import { PagePickerModalCheckbox } from "./PagePickerModalShell";
import type {
  useSoundEffectExecution,
  useSoundEffectTranslationModalState,
} from "./useSoundEffectTranslationModalState";
import styles from "./SoundEffectTranslationModal.module.css";

type Execution = ReturnType<typeof useSoundEffectExecution>;

export function SoundEffectGenerationOptions({
  execution,
  state,
  startIssue,
}: {
  execution: Execution;
  state: ReturnType<typeof useSoundEffectTranslationModalState>;
  startIssue: string | null;
}) {
  const { t } = useTranslation("components");
  const { output, eraseEngine, codexAvailable, generator } = execution;
  return (
    <div className={styles.executionOptions}>
      <ImageTranslationOptions
        value={{
          output,
          generator,
          eraseOriginal: state.inpaintAfterTranslation,
          eraseEngine,
        }}
        onChange={(value) => {
          execution.change(value);
          state.setInpaintAfterTranslation(value.eraseOriginal);
        }}
        codexAvailable={codexAvailable}
      />
      {output === "text" && (
        <PagePickerModalCheckbox
          checked={state.autoFontMatching}
          label={t("translationOptions.autoFontMatching")}
          onCheckedChange={state.setAutoFontMatching}
          variant="switch"
        />
      )}
      <PagePickerModalCheckbox
        checked={state.saveDefaults}
        label={t("soundEffectReview.saveAsDefault")}
        onCheckedChange={state.setSaveDefaults}
      />
      {(startIssue || state.saveFailed) && (
        <span className={styles.startIssue} role="status">
          {startIssue ?? t("soundEffectReview.saveFailed")}
        </span>
      )}
    </div>
  );
}
