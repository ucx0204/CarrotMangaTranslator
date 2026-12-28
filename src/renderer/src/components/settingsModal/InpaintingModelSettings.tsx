import type { IntelGpuSupport } from "../../../../shared/intelHardware";
import React from "react";
import { ControlTooltip } from "../ui/ControlTooltip";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { InpaintingModel } from "../../../../shared/settingsTypes";
import { INPAINTING_MODEL_OPTIONS } from "../settingsOptions";
import { CheckboxField } from "../ui/CheckboxField";
import { Button } from "../ui/Button";
import {
  DEFAULT_IDEOGRAM_MODEL,
  isIdeogramModel,
} from "../../../../shared/ideogramModels";
import { IdeogramVersionControl } from "../IdeogramVersionControl";
import { ideogramMemoryRestriction } from "../settingsModalHelpers";
import type { HardwareSettingsPanelProps } from "./hardwareSettingsTypes";
import styles from "./InpaintingModelSettings.module.css";

export type InpaintingModelSettingsProps = {
  allowUnsafeLowMemoryFlux: boolean;
  clearTestState: () => void;
  controlsBusy: boolean;
  inpaintingModel: InpaintingModel;
  ideogramQ4LowMemory?: HardwareSettingsPanelProps["ideogramQ4LowMemory"];
  setAllowUnsafeLowMemoryFlux: React.Dispatch<React.SetStateAction<boolean>>;
  setInpaintingModel: React.Dispatch<React.SetStateAction<InpaintingModel>>;
  unifiedMemoryMb: number | null;
  usesAppleHardware: boolean;
  supportsQwenMetal?: boolean;
  usesNvidiaHardware: boolean;
  intel?: IntelGpuSupport;
  usesAmdHardware?: boolean;
};

export function InpaintingModelSettings(
  props: InpaintingModelSettingsProps,
): React.JSX.Element {
  const { t } = useTranslation("components");
  const memory = props.ideogramQ4LowMemory;
  const recommendation = React.useId();
  const select = (model: InpaintingModel, lowMemory?: boolean) => {
    if (model !== "flux-klein") props.setAllowUnsafeLowMemoryFlux(false);
    props.clearTestState();
    props.setInpaintingModel(model);
    if (
      model === DEFAULT_IDEOGRAM_MODEL &&
      lowMemory !== undefined &&
      memory?.supported
    )
      memory.onChange(lowMemory);
  };
  return (
    <div className={`settings-field-stack ${styles.field}`}>
      <span>{t("settings.hardware.inpaintingModel")}</span>
      <p id={recommendation} className={`modal-note ${styles.recommendation}`}>
        {t("settings.hardware.inpaintingRecommendation", {
          order: INPAINTING_MODEL_OPTIONS.map(({ labelKey }) =>
            t(labelKey).replaceAll(" ", "\u00a0"),
          ).join("\u00a0> "),
        })}
      </p>
      <div
        className={`settings-preset-group ${styles.models}`}
        role="group"
        aria-label={t("settings.hardware.inpaintingModel")}
        aria-describedby={recommendation}
      >
        {INPAINTING_MODEL_OPTIONS.map((option) => (
          <InpaintingModelButton
            key={option.id}
            option={option}
            {...props}
            select={select}
          />
        ))}
      </div>
      {isIdeogramModel(props.inpaintingModel) ? (
        <IdeogramVersionControl
          model={props.inpaintingModel}
          lowMemory={!!memory?.checked}
          unavailable={ideogramMemoryRestriction(
            memory?.supported,
            props.usesNvidiaHardware,
          )}
          disabled={props.controlsBusy}
          onChange={select}
        />
      ) : (
        <FluxMemoryWarning {...props} />
      )}
    </div>
  );
}

function supportsLocalIdeogram(apple: boolean, nvidia: boolean, amd?: boolean) {
  return apple || nvidia || amd;
}

function InpaintingModelButton({
  allowUnsafeLowMemoryFlux,
  controlsBusy,
  inpaintingModel,
  option,
  setAllowUnsafeLowMemoryFlux,
  select,
  unifiedMemoryMb,
  usesAppleHardware,
  usesNvidiaHardware,
  usesAmdHardware,
  intel,
  supportsQwenMetal,
}: InpaintingModelSettingsProps & {
  option: (typeof INPAINTING_MODEL_OPTIONS)[number];
  select: (model: InpaintingModel) => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const ideogram = isIdeogramModel(inpaintingModel);
  const active =
    option.id === "ideogram" ? ideogram : inpaintingModel === option.id;
  return (
    <ControlTooltip floating content={t(option.descriptionKey)}>
      <Button
        type="button"
        className={`settings-preset-button ${active ? "active" : ""}`}
        disabled={
          controlsBusy ||
          (option.id === "ideogram" &&
            !supportsLocalIdeogram(
              usesAppleHardware,
              usesNvidiaHardware,
              usesAmdHardware,
            )) ||
          (option.id === "qwen-image-2.1" &&
            !(
              (usesAppleHardware && supportsQwenMetal !== false) ||
              usesNvidiaHardware ||
              usesAmdHardware ||
              intel?.vulkan
            ))
        }
        aria-pressed={active}
        onClick={() => {
          if (option.id === "ideogram") {
            if (!ideogram) select(DEFAULT_IDEOGRAM_MODEL);
            return;
          }
          if (
            option.id === "flux-klein" &&
            needsFluxOverride(usesAppleHardware, unifiedMemoryMb) &&
            !allowUnsafeLowMemoryFlux
          ) {
            if (!confirmFluxRisk(t, unifiedMemoryMb)) return;
            setAllowUnsafeLowMemoryFlux(true);
          }
          select(option.id);
        }}
        variant="bare"
      >
        {t(option.labelKey)}
      </Button>
    </ControlTooltip>
  );
}

function FluxMemoryWarning(
  props: InpaintingModelSettingsProps,
): React.JSX.Element | null {
  const { t } = useTranslation("components");
  if (
    props.inpaintingModel !== "flux-klein" ||
    !needsFluxOverride(props.usesAppleHardware, props.unifiedMemoryMb)
  ) {
    return null;
  }
  return (
    <CheckboxField
      className="inline-toggle mac-alpha-memory-warning"
      checked={props.allowUnsafeLowMemoryFlux}
      label={t("settings.hardware.fluxLowMemoryOverride", {
        available: formatMemoryGb(props.unifiedMemoryMb ?? 0),
      })}
      onCheckedChange={(checked) => {
        if (checked && !confirmFluxRisk(t, props.unifiedMemoryMb)) return;
        props.setAllowUnsafeLowMemoryFlux(checked);
      }}
    />
  );
}

function needsFluxOverride(
  usesAppleHardware: boolean,
  unifiedMemoryMb: number | null,
): boolean {
  return usesAppleHardware && (unifiedMemoryMb ?? 0) < 16 * 1024;
}

function confirmFluxRisk(
  t: TFunction<"components">,
  unifiedMemoryMb: number | null,
): boolean {
  return window.confirm(
    t("settings.hardware.fluxLowMemoryConfirm", {
      available: formatMemoryGb(unifiedMemoryMb ?? 0),
    }),
  );
}

function formatMemoryGb(memoryMb: number): string {
  return `${Math.round((memoryMb / 1024) * 10) / 10} GB`;
}
