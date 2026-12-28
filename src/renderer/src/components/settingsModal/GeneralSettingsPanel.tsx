import { EnvironmentBackupSection } from "./EnvironmentBackupSection";
import React from "react";
import { ControlTooltip } from "../ui/ControlTooltip";
import { useTranslation } from "react-i18next";
import { UI_LOCALE_OPTIONS, type UiLocale } from "../../../../shared/uiLocales";
import {
  MAX_WHEEL_ZOOM_SENSITIVITY_PERCENT,
  MIN_WHEEL_ZOOM_SENSITIVITY_PERCENT,
  type WheelZoomSensitivityPercent,
} from "../../../../shared/settingsTypes";
import { SettingsSection } from "./SettingsSection";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { FieldSlider } from "../ui/FieldSlider";

export type GeneralSettingsPanelProps = {
  locale: UiLocale;
  showPagePickerThumbnails: boolean;
  onShowPagePickerThumbnailsChange: (show: boolean) => void;
  wheelZoomSensitivityPercent: WheelZoomSensitivityPercent;
  disabled: boolean;
  backupDisabled?: boolean;
  dirty?: boolean;
  onLocaleChange: (locale: UiLocale) => void;
  onWheelZoomSensitivityPercentChange: (
    value: WheelZoomSensitivityPercent,
  ) => void;
};

export function GeneralSettingsPanel({
  locale,
  showPagePickerThumbnails,
  onShowPagePickerThumbnailsChange,
  wheelZoomSensitivityPercent,
  disabled,
  backupDisabled,
  dirty,
  onLocaleChange,
  onWheelZoomSensitivityPercentChange,
}: GeneralSettingsPanelProps): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <div className="settings-panel-stack">
      <SettingsSection title={t("settings.general.language")}>
        <Select
          ariaLabel={t("settings.general.language")}
          value={locale}
          disabled={disabled}
          options={UI_LOCALE_OPTIONS.map((option) => ({
            value: option.id,
            label: option.nativeName,
          }))}
          onValueChange={(nextValue) => onLocaleChange(nextValue as UiLocale)}
        />
      </SettingsSection>
      <SettingsSection title={t("settings.general.pagePicker.title")}>
        <ControlTooltip
          floating
          content={t("settings.general.pagePicker.listHint")}
        >
          {(descriptionId) => (
            <SegmentedControl
              ariaDescribedBy={descriptionId}
              ariaLabel={t("settings.general.pagePicker.title")}
              value={showPagePickerThumbnails ? "thumbnails" : "list"}
              disabled={disabled}
              options={[
                {
                  id: "thumbnails",
                  label: t("settings.general.pagePicker.show"),
                },
                { id: "list", label: t("settings.general.pagePicker.hide") },
              ]}
              onChange={(mode) =>
                onShowPagePickerThumbnailsChange(mode === "thumbnails")
              }
            />
          )}
        </ControlTooltip>
      </SettingsSection>
      <SettingsSection title={t("settings.general.wheelZoom.title")}>
        <ControlTooltip
          floating
          content={t("settings.general.wheelZoom.description")}
        >
          <FieldSlider
            label={t("settings.general.wheelZoom.label")}
            valueLabel={`${wheelZoomSensitivityPercent}%`}
            min={MIN_WHEEL_ZOOM_SENSITIVITY_PERCENT}
            max={MAX_WHEEL_ZOOM_SENSITIVITY_PERCENT}
            step={1}
            value={wheelZoomSensitivityPercent}
            disabled={disabled}
            onChange={(event) =>
              onWheelZoomSensitivityPercentChange(
                Number(event.target.value) as WheelZoomSensitivityPercent,
              )
            }
          />
        </ControlTooltip>
      </SettingsSection>
      <EnvironmentBackupSection
        disabled={disabled || Boolean(backupDisabled)}
        dirty={dirty}
      />
    </div>
  );
}
