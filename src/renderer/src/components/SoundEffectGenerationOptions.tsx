import React from "react";
import { useTranslation } from "react-i18next";
import { ImageTranslationOptions } from "./ImageTranslationOptions";
import { PagePickerModalCheckbox } from "./PagePickerModalShell";
import { SegmentedControl } from "./ui/SegmentedControl";
import type {
  useSoundEffectExecution,
  useSoundEffectTranslationModalState,
} from "./useSoundEffectTranslationModalState";
import styles from "./SoundEffectTranslationModal.module.css";

type Execution = ReturnType<typeof useSoundEffectExecution>;

export function SoundEffectGenerationOptions({
  execution,
  state,
}: {
  execution: Execution;
  state: ReturnType<typeof useSoundEffectTranslationModalState>;
}) {
  const { t } = useTranslation("components");
  const { output, eraseEngine, codexAvailable, ideogramLettering } = execution;
  return (
    <div className={styles.executionOptions}>
      <ImageTranslationOptions
        value={{
          output,
          eraseOriginal: state.inpaintAfterTranslation,
          eraseEngine,
        }}
        onChange={(value) => {
          execution.change(value);
          state.setInpaintAfterTranslation(value.eraseOriginal);
        }}
        available={codexAvailable || !!ideogramLettering}
        imageGeneration={
          <SegmentedControl<NonNullable<Execution["generator"]>>
            singleRow
            ariaLabel={t("soundEffectReview.letteringEngine")}
            value={execution.generator ?? "codex"}
            options={[
              { id: "codex", label: "Codex", disabled: !codexAvailable },
              { id: "ideogram", label: t("ideogram.name") },
            ]}
            onChange={execution.setGenerator}
          />
        }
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
    </div>
  );
}
