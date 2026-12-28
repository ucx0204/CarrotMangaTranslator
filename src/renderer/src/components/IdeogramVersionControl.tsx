import React from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_IDEOGRAM_MODEL,
  type IdeogramModel,
} from "../../../shared/ideogramModels";
import { ideogramVersion } from "./ideogramVersions";
import { SegmentedControl } from "./ui/SegmentedControl";
import styles from "./IdeogramVersionControl.module.css";

export function IdeogramVersionControl({
  context,
  model,
  lowMemory,
  unavailable,
  disabled,
  onChange,
}: {
  context?: string;
  model: IdeogramModel;
  lowMemory: boolean;
  unavailable?: "device" | "settings";
  disabled: boolean;
  onChange: (model: IdeogramModel, lowMemory: boolean) => void;
}) {
  const { t } = useTranslation("components");
  const note = React.useId();
  const version = ideogramVersion(model, lowMemory && !unavailable);
  const label = t("ideogram.version");
  const warning = version === "lowMemory";
  return (
    <div className={styles.version}>
      <span>{label}</span>
      <SegmentedControl<typeof version>
        ariaLabel={context ? `${context} ${label}` : label}
        ariaDescribedBy={warning || unavailable ? note : undefined}
        value={version}
        disabled={disabled}
        options={[
          { id: "q4", label: t("ideogram.versions.q4") },
          {
            id: "lowMemory",
            label: t("ideogram.versions.lowMemory"),
            disabled: !!unavailable,
          },
          { id: "q8", label: t("ideogram.versions.q8") },
        ]}
        onChange={(next) => {
          if (next !== version)
            onChange(
              next === "q8" ? "ideogram-4.6-q8" : DEFAULT_IDEOGRAM_MODEL,
              next === "lowMemory",
            );
        }}
      />
      {warning ? (
        <span id={note} className={styles.warning} role="note">
          {t("ideogram.lowMemory.warning")}
        </span>
      ) : unavailable ? (
        <span id={note} className={styles.note}>
          {unavailable === "device"
            ? t("ideogram.lowMemory.unsupportedDevice")
            : t("ideogram.lowMemory.unavailable")}
        </span>
      ) : null}
    </div>
  );
}
