import React from "react";
import { IconSettings } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { FontManagerModal } from "./FontManagerModal";
import { BlockFontSample } from "./BlockFontSample";
import styles from "./FontSelect.module.css";
import { Select } from "./ui/Select";
import { FavoriteToggleButton } from "./ui/FavoriteToggleButton";
import type { SelectOption } from "./ui/selectTypes";
import {
  useFontSelectModel,
  type FontOption,
  type FontSelectModel,
  type FontSelectProps,
} from "./fontSelectModel";
import { Button } from "./ui/Button";

const MIXED_FONT_VALUE = "__mixed_block_font__";

/**
 * Font picker. Registration, deletion, ordering, and visibility live in the
 * adjacent manager; the picker keeps only selection and quick favourites.
 */
export function FontSelect(props: FontSelectProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const model = useFontSelectModel(props);
  const [managerOpen, setManagerOpen] = React.useState(false);
  const options = useFontSelectOptions(
    model,
    props.mixed ? t("gatherText.mixedValue") : null,
  );
  const empty =
    props.preserveFontId &&
    !options.some((option) => option.value === props.value);
  const openManager = props.onOpenManager ?? (() => setManagerOpen(true));
  return (
    <>
      <div className={styles.control}>
        <Select
          ariaLabel={props.ariaLabel ?? t("fontSelect.label")}
          className="font-select"
          disabled={props.disabled}
          options={options}
          searchable="auto"
          placeholder={props.placeholder}
          triggerExtra={
            props.mixed || empty ? null : (
              <BlockFontSample
                className={styles.triggerSample}
                option={model.selected}
                decorative
              />
            )
          }
          value={
            props.mixed
              ? MIXED_FONT_VALUE
              : props.preserveFontId
                ? (props.value ?? "")
                : model.selected.id
          }
          onValueChange={model.onCommit}
        />
        <Button
          type="button"
          className={styles.manage}
          aria-label={t("fontSelect.manageFonts")}
          title={t("fontSelect.manageFonts")}
          disabled={model.busy}
          onClick={openManager}
          variant="bare"
        >
          <IconSettings size={16} aria-hidden="true" />
        </Button>
      </div>
      {!props.onOpenManager && managerOpen ? (
        <FontManagerModal onClose={() => setManagerOpen(false)} />
      ) : null}
    </>
  );
}

function useFontSelectOptions(
  model: FontSelectModel,
  mixedLabel: string | null,
): SelectOption[] {
  return React.useMemo(
    () => [
      ...(mixedLabel
        ? [
            {
              value: MIXED_FONT_VALUE,
              label: mixedLabel,
              disabled: true,
            },
          ]
        : []),
      ...model.options.map((option) => ({
        value: option.id,
        label: option.label,
        searchText: `${option.label} ${option.sample}`,
        preview: (
          <BlockFontSample
            className={styles.optionSample}
            option={option}
            decorative
          />
        ),
        actions: (
          <FontOptionActions
            busy={model.busy}
            favorite={model.favoriteIds.has(option.id)}
            option={option}
            onToggleFavorite={model.onToggleFavorite}
          />
        ),
      })),
    ],
    [mixedLabel, model],
  );
}

function FontOptionActions({
  busy,
  favorite,
  option,
  onToggleFavorite,
}: {
  busy: boolean;
  favorite: boolean;
  option: FontOption;
  onToggleFavorite: (id: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <FavoriteToggleButton
      favorite={favorite}
      disabled={busy}
      label={t(
        favorite
          ? "fontSelect.unfavoriteNamedFont"
          : "fontSelect.favoriteNamedFont",
        { label: option.label },
      )}
      onToggle={() => onToggleFavorite(option.id)}
    />
  );
}
