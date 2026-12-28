import type { FontManagerModel } from "./useFontManagerModel";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import {
  canMatchRegisteredFont,
  editorialFontFaces,
} from "../../../shared/automaticFontChoices";
import { DEFAULT_BLOCK_FONT_ID } from "../../../shared/blockFontCatalog";
import type { BlockFontOption } from "../lib/fonts";
import { BlockFontSample } from "./BlockFontSample";
import styles from "./FontManagerModal.module.css";
import { Button } from "./ui/Button";
import { CheckboxField } from "./ui/CheckboxField";

export function FontManagerGroup({
  disabled,
  model,
  defaultFontId,
  dragDisabled,
  emptyLabel,
  favorite,
  hidden = false,
  onToggleHidden,
  onToggleFavorite,
  options,
  title,
}: {
  disabled: boolean;
  model: FontManagerModel;
  defaultFontId: string;
  dragDisabled: boolean;
  emptyLabel?: string;
  favorite: boolean;
  hidden?: boolean;
  onToggleHidden: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  options: readonly BlockFontOption[];
  title: string;
}): React.JSX.Element {
  return (
    <section className={styles.group}>
      <h3 className={styles.groupTitle}>{title}</h3>
      <SortableContext
        items={options.map((option) => option.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className={styles.list}>
          {options.length ? (
            options.map((option) => (
              <SortableFontRow
                key={option.id}
                disabled={disabled}
                matching={
                  !hidden &&
                  model.customIds.has(option.id) &&
                  canMatchRegisteredFont(option.id) ? (
                    <MatchingControl model={model} option={option} />
                  ) : null
                }
                hideDisabled={
                  option.id === DEFAULT_BLOCK_FONT_ID ||
                  option.id === defaultFontId
                }
                dragDisabled={dragDisabled}
                favorite={favorite}
                favoriteDisabled={hidden}
                hidden={hidden}
                onToggleHidden={() => onToggleHidden(option.id)}
                onToggleFavorite={() => onToggleFavorite(option.id)}
                option={option}
              />
            ))
          ) : (
            <p className={styles.empty}>{emptyLabel}</p>
          )}
        </div>
      </SortableContext>
    </section>
  );
}

type FontRowProps = {
  disabled: boolean;
  matching: React.ReactNode;
  dragDisabled: boolean;
  favorite: boolean;
  favoriteDisabled: boolean;
  hidden: boolean;
  hideDisabled: boolean;
  onToggleHidden: () => void;
  onToggleFavorite: () => void;
  option: BlockFontOption;
};

function SortableFontRow(props: FontRowProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: props.option.id,
    disabled: props.dragDisabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={`${styles.row} ${isDragging ? styles.dragging : ""}`}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
    >
      <Button
        ref={setActivatorNodeRef}
        type="button"
        className={styles.dragHandle}
        disabled={props.dragDisabled}
        aria-label={t("fontManager.moveNamedFont", {
          label: props.option.label,
        })}
        title={t("common.dragToMove")}
        {...attributes}
        {...listeners}
        variant="bare"
      >
        <span aria-hidden="true">⠿</span>
      </Button>
      <FontRowContent {...props} />
    </div>
  );
}

function FontRowContent({
  matching,
  disabled,
  favorite,
  favoriteDisabled,
  hidden,
  hideDisabled,
  onToggleFavorite,
  onToggleHidden,
  option,
}: FontRowProps): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <>
      <Button
        type="button"
        className={`${styles.star} ${favorite ? styles.starActive : ""}`}
        disabled={disabled || favoriteDisabled}
        aria-pressed={favorite}
        aria-label={t(
          favorite
            ? "fontSelect.unfavoriteNamedFont"
            : "fontSelect.favoriteNamedFont",
          { label: option.label },
        )}
        onClick={onToggleFavorite}
        variant="bare"
      >
        <span aria-hidden="true">{favorite ? "★" : "☆"}</span>
      </Button>
      <FontRowPreview option={option} />
      {matching ?? <span aria-hidden="true" />}
      <Button
        type="button"
        className={styles.rowAction}
        disabled={disabled || hideDisabled}
        aria-label={t(
          hidden ? "fontManager.showNamedFont" : "fontManager.hideNamedFont",
          { label: option.label },
        )}
        title={t(hidden ? "fontManager.showFont" : "fontManager.hideFont")}
        onClick={onToggleHidden}
        variant="bare"
      >
        {hidden ? (
          <IconEye size={16} aria-hidden="true" />
        ) : (
          <IconEyeOff size={16} aria-hidden="true" />
        )}
      </Button>
    </>
  );
}

function MatchingControl({
  model,
  option,
}: {
  model: FontManagerModel;
  option: BlockFontOption;
}) {
  const { t } = useTranslation("components");
  const match = model.draft.autoMatches?.find(({ id }) => id === option.id);
  const reference =
    match && editorialFontFaces.find((face) => face.id === match.reference);
  const emphasisLabel = t("fontManager.emphasisOnly");
  const label = match?.emphasisOnly ? emphasisLabel : t("fontManager.match");
  const title = match?.emphasisOnly
    ? "fontManager.emphasisMatch"
    : "fontManager.matchedFace";
  return (
    <CheckboxField
      checked={Boolean(match)}
      className={styles.matching}
      disabled={model.disabled}
      ariaLabel={t(
        match?.emphasisOnly
          ? "fontManager.emphasisNamedFont"
          : "fontManager.matchNamedFont",
        { label: option.label },
      )}
      label={
        <span className={styles.matchLabel} data-reserve={emphasisLabel}>
          <span>
            {model.checkingFont === option.id
              ? t("fontManager.checking")
              : label}
          </span>
        </span>
      }
      title={
        match && reference
          ? t(title, {
              label: reference.label,
              weight: match.weight,
            })
          : t("fontManager.matchHint")
      }
      onCheckedChange={() => void model.toggleMatching(option)}
    />
  );
}

function FontRowPreview({
  option,
}: {
  option: BlockFontOption;
}): React.JSX.Element {
  return (
    <div className={styles.preview}>
      <span className={styles.label}>{option.label}</span>
      <BlockFontSample option={option} className={styles.sample} />
    </div>
  );
}

/** File operations are immediate and have a separate view from preference drafts. */
export function FontFileList({
  model,
}: {
  model: FontManagerModel;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const options = model.orderedOptions.filter((option) =>
    model.customIds.has(option.id),
  );
  return (
    <div className={styles.group}>
      <div>
        <Button
          disabled={model.disabled}
          onClick={() => void model.registerFont()}
        >
          {t("fontSelect.addFont")}
        </Button>
      </div>
      {options.length ? (
        options.map((option) => (
          <div className={styles.fileRow} key={option.id}>
            <FontRowPreview option={option} />
            <Button
              size="sm"
              variant="danger"
              disabled={model.disabled}
              aria-label={t("fontSelect.deleteNamedFont", {
                label: option.label,
              })}
              onClick={() => void model.removeFont(option.id)}
            >
              {t("fontSelect.deleteFont")}
            </Button>
          </div>
        ))
      ) : (
        <p className={styles.empty}>{t("fontManager.noCustomFonts")}</p>
      )}
    </div>
  );
}
