import type React from "react";
import { useTranslation } from "react-i18next";
import type { ImageTranslationChoices } from "../../../shared/imageTranslationOptions";
import { SegmentedControl } from "./ui/SegmentedControl";
import { ToggleOptionRow } from "./TranslationOptionControls";
import styles from "./ImageTranslationOptions.module.css";

type ImageTranslationOptionsProps = {
  value: ImageTranslationChoices;
  onChange: (value: ImageTranslationChoices) => void;
  codexAvailable: boolean;
  disabled?: boolean;
  allowInvertColors?: boolean;
};

export function ImageTranslationOptions(
  props: ImageTranslationOptionsProps,
): React.JSX.Element {
  const { value, onChange, codexAvailable, disabled } = props;
  const { t } = useTranslation("components");
  const image = value.output === "image";
  const generator = value.generator ?? "codex";
  const showConnectionHint =
    !codexAvailable && (image ? generator === "codex" : value.eraseOriginal);
  return (
    <>
      <SegmentedControl
        singleRow
        ariaLabel={t("regionOptions.output")}
        value={value.output}
        disabled={disabled}
        options={[
          { id: "text", label: t("regionOptions.text") },
          { id: "image", label: t("regionOptions.image") },
        ]}
        onChange={(output) => {
          // Choose once. An account change must never switch a pending job.
          if (output === "image" && !value.generator)
            onChange({
              ...value,
              output,
              generator: codexAvailable ? "codex" : "ideogram",
            });
          else onChange({ ...value, output });
        }}
      />
      {image && (
        <SegmentedControl<NonNullable<ImageTranslationChoices["generator"]>>
          singleRow
          ariaLabel={t("soundEffectReview.letteringEngine")}
          value={generator}
          disabled={disabled}
          options={[
            { id: "codex", label: "Codex", disabled: !codexAvailable },
            { id: "ideogram", label: t("ideogram.name") },
          ]}
          onChange={(next) => onChange({ ...value, generator: next })}
        />
      )}
      <ImageTranslationToggles
        {...props}
        allowInvertColors={props.allowInvertColors && generator === "codex"}
      />
      {showConnectionHint ? (
        <p className="muted-line modal-note">{t("imageOptions.connect")}</p>
      ) : null}
    </>
  );
}

function ImageTranslationToggles({
  value,
  onChange,
  codexAvailable,
  disabled,
  allowInvertColors,
}: ImageTranslationOptionsProps) {
  const { t } = useTranslation("components");
  return (
    <>
      <div className={styles.toggles}>
        <ToggleOptionRow
          label={t("regionOptions.erase")}
          pressed={value.eraseOriginal}
          disabled={disabled}
          onChange={(eraseOriginal) => onChange({ ...value, eraseOriginal })}
        />
        {allowInvertColors && value.output === "image" ? (
          <ToggleOptionRow
            label={t("regionOptions.invertColors")}
            pressed={value.invertColors === true}
            disabled={disabled || !codexAvailable}
            onChange={(invertColors) => onChange({ ...value, invertColors })}
          />
        ) : null}
      </div>
      {allowInvertColors && value.output === "image" && value.invertColors ? (
        <p className="muted-line modal-note">
          {t("regionOptions.invertColorsHint")}
        </p>
      ) : null}
      {value.output === "text" && value.eraseOriginal ? (
        <SegmentedControl
          singleRow
          ariaLabel={t("settings.image.localErasure")}
          value={value.eraseEngine ?? "default"}
          disabled={disabled}
          options={[
            { id: "default", label: t("imageOptions.default") },
            { id: "codex", label: "Codex", disabled: !codexAvailable },
          ]}
          onChange={(eraseEngine) => onChange({ ...value, eraseEngine })}
        />
      ) : null}
    </>
  );
}
