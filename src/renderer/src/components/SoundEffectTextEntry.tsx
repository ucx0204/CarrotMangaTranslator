import React from "react";
import { useTranslation } from "react-i18next";
import type {
  Selection,
  useSoundEffectTextEntry,
} from "./useSoundEffectTextEntry";
import { PagePickerModalActionButtons } from "./PagePickerModalShell";
import { Button } from "./ui/Button";
import { TextareaField } from "./ui/Field";
import styles from "./SoundEffectTextEntry.module.css";

type Model = ReturnType<typeof useSoundEffectTextEntry>;
export function SoundEffectTextButton({ model }: { model: Model }) {
  const { t } = useTranslation("components");
  const { trigger, saved, enabled, enter, disabled } = model;
  const feedback = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (saved) feedback.current?.focus();
  }, [saved]);
  return enabled ? (
    <>
      <Button
        ref={trigger}
        disabled={disabled}
        onClick={enter}
        title={
          model.needsSelection ? t("soundEffectReview.textHint") : undefined
        }
      >
        {t("soundEffectReview.textEntry")}
      </Button>
      {saved && (
        <span
          ref={feedback}
          className={styles.hint}
          role="status"
          tabIndex={-1}
          onBlur={model.clearFeedback}
        >
          {t("soundEffectReview.textSaved")}
        </span>
      )}
    </>
  ) : null;
}
export function SoundEffectTextActions({ model }: { model: Model }) {
  const { t } = useTranslation("components");
  const { save, cancel, saving, ready } = model;
  return (
    <PagePickerModalActionButtons
      cancel={{ label: t("common.cancel"), onClick: cancel, disabled: saving }}
      confirm={{
        label: t("soundEffectReview.textSave"),
        onClick: () => void save(),
        disabled: saving || !ready,
      }}
    />
  );
}
export function SoundEffectTextFields({ model }: { model: Model }) {
  const { editing, setEditing, saving, error } = model;
  return (
    editing && (
      <TextEntryFields
        value={editing}
        setValue={setEditing}
        disabled={saving}
        error={error}
      />
    )
  );
}
function TextEntryFields({
  value,
  setValue,
  disabled,
  error,
}: {
  value: Selection;
  setValue: (value: Selection) => void;
  disabled: boolean;
  error: string;
}) {
  const { t } = useTranslation("components");
  const ref = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    // Return to the retained source after a failed attempt re-enables editing.
    if (!disabled) ref.current?.focus();
  }, [disabled, error]);
  const field = (key: "sourceText" | "translatedText") => ({
    value: value.request[key],
    disabled,
    rows: 2,
    required: true,
    maxLength: 8000,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
      setValue({
        ...value,
        request: { ...value.request, [key]: e.target.value },
      }),
  });
  return (
    <div className={styles.fields}>
      <span className={styles.hint}>
        {t("soundEffectReview.textOnly", {
          page: value.page,
          number: value.number,
        })}
      </span>
      <TextareaField
        label={t("soundEffectTextReview.source")}
        ref={ref}
        {...field("sourceText")}
      />
      <TextareaField
        label={t("soundEffectReview.textTranslation")}
        {...field("translatedText")}
      />
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </div>
  );
}
