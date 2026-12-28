import type React from "react";
import { useTranslation } from "react-i18next";
import { SegmentedControl } from "./ui/SegmentedControl";
import { ToggleOptionRow } from "./TranslationOptionControls";
import styles from "./ImageTranslationOptions.module.css";

export type ImageTranslationChoices = {
  output: "text" | "image";
  eraseOriginal: boolean;
  invertColors?: boolean;
  eraseEngine?: "default" | "codex";
};

type ImageTranslationOptionsProps = {
  value: ImageTranslationChoices;
  onChange: (value: ImageTranslationChoices) => void;
  available: boolean;
  disabled?: boolean;
  allowInvertColors?: boolean;
  /** Provide an engine picker when the image can also be generated locally. */
  imageGeneration?: React.ReactNode;
};

export function ImageTranslationOptions(
  props: ImageTranslationOptionsProps,
): React.JSX.Element {
  const { value, onChange, available, disabled, imageGeneration } = props;
  const { t } = useTranslation("components");
  const showConnectionHint =
    !available &&
    (!imageGeneration || value.output === "image" || value.eraseOriginal);
  return (
    <>
      <SegmentedControl
        singleRow
        ariaLabel={t("regionOptions.output")}
        value={value.output}
        disabled={disabled}
        options={[
          { id: "text", label: t("regionOptions.text") },
          {
            id: "image",
            label: t("regionOptions.image"),
            disabled: !available && !imageGeneration,
          },
        ]}
        onChange={(output) => onChange({ ...value, output })}
      />
      {value.output === "image" ? imageGeneration : null}
      <ImageTranslationToggles {...props} />
      {showConnectionHint ? (
        <p className="muted-line modal-note">{t("imageOptions.connect")}</p>
      ) : null}
    </>
  );
}

function ImageTranslationToggles({
  value,
  onChange,
  available,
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
            disabled={disabled || !available}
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
            { id: "codex", label: "Codex", disabled: !available },
          ]}
          onChange={(eraseEngine) => onChange({ ...value, eraseEngine })}
        />
      ) : null}
    </>
  );
}
