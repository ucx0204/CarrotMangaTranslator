import { type ResizeDirection } from "../../../shared/regionSelectionGeometry";
import React from "react";
import { useTranslation } from "react-i18next";
import { type SoundEffectDraftRegion } from "./soundEffectTranslationDraftModel";
import { RegionSelectionOverlay } from "./ui/RegionSelectionOverlay";

const arrowKeys = "ArrowLeft ArrowRight ArrowUp ArrowDown";
export function SoundEffectCandidateOverlay({
  index,
  region,
  selected,
  onClick,
  onStep,
  onPointerDown,
  onResizePointerDown,
}: {
  index: number;
  region: SoundEffectDraftRegion;
  selected: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onStep: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    direction?: ResizeDirection,
  ) => void;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onResizePointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    direction: ResizeDirection,
  ) => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const text = region.recognizedText || t("soundEffectReview.unreadable");
  const state = t(
    region.included
      ? "soundEffectReview.included"
      : "soundEffectReview.excluded",
  );
  return (
    <RegionSelectionOverlay
      bbox={region.bbox}
      selected={selected}
      included={region.included}
      label={t("soundEffectReview.candidateToggleLabel", {
        index: index + 1,
        state,
        text,
      })}
      targetProps={{
        "aria-pressed": region.included,
        title: selected ? text + "\n" + t("soundEffectReview.nudge") : text,
        "aria-keyshortcuts": selected ? arrowKeys : undefined,
        onKeyDown: selected ? (event) => onStep(event) : undefined,
        onClick: (event) => {
          event.stopPropagation();
          onClick(event);
        },
        onPointerDown,
      }}
      resizeProps={(direction) => ({
        title: t("soundEffectReview.nudge"),
        "aria-keyshortcuts":
          direction.length > 1
            ? arrowKeys
            : direction === "s" || direction === "n"
              ? "ArrowUp ArrowDown"
              : "ArrowLeft ArrowRight",
        onPointerDown: (event) => onResizePointerDown(event, direction),
        onKeyDown: (event) => onStep(event, direction),
      })}
    />
  );
}
