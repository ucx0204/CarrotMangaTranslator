import React from "react";
import { useTranslation } from "react-i18next";
import { CheckboxField } from "./ui/CheckboxField";
import { ModalActionBar, ModalActionButtons } from "./ui/ModalActionBar";

export function TranslationOptionsActionBar({
  onCancel,
  onSaveAsDefaultChange,
  onStart,
  saveAsDefault,
  saveLabel,
  startDisabled = false,
  startIssue,
  startLabel,
}: {
  onCancel: () => void;
  onSaveAsDefaultChange: (value: boolean) => void;
  onStart: () => void;
  saveAsDefault: boolean;
  saveLabel?: string;
  startDisabled?: boolean;
  startIssue?: string | null;
  startLabel: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <ModalActionBar
      leading={
        startIssue ? (
          <span className="translate-options-hint" role="status">
            {startIssue}
          </span>
        ) : (
          <CheckboxField
            className="translation-save-defaults"
            label={saveLabel ?? t("translationOptions.saveAsDefault")}
            checked={saveAsDefault}
            onCheckedChange={onSaveAsDefaultChange}
          />
        )
      }
      actions={
        <ModalActionButtons
          cancel={{ label: t("common.cancel"), onClick: onCancel }}
          confirm={{
            label: startLabel,
            onClick: onStart,
            disabled: startDisabled || Boolean(startIssue),
          }}
        />
      }
    />
  );
}
