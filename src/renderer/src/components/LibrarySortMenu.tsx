import React from "react";
import { useTranslation } from "react-i18next";
import {
  getLibrarySortOptions,
  LIBRARY_SORT_OPTIONS,
  type LibrarySort,
  type LibrarySortDirection,
  type LibrarySortKey,
} from "../lib/librarySort";
import { IconButton } from "./ui/IconButton";
import { SortIcon } from "./ui/icons";
import { usePopupController } from "./ui/usePopupController";
import { Button } from "./ui/Button";
import { MenuSurface } from "./ui/MenuSurface";

type LibrarySortMenuProps = {
  value: LibrarySort;
  onChange: (sort: LibrarySort) => void;
};

export function LibrarySortMenu({
  value,
  onChange,
}: LibrarySortMenuProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const { t: tRenderer } = useTranslation("renderer");
  const [open, setOpen] = React.useState(false);
  const { close, contentRef, openPopup, rootRef, toggle, triggerRef } =
    usePopupController({
      initialFocus: '[role="menuitemradio"][aria-checked="true"]',
      open,
      onOpenChange: setOpen,
    });

  const onTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      openPopup();
    }
  };

  const selectedLabel = tRenderer(`librarySort.${value.key}`, {
    defaultValue:
      LIBRARY_SORT_OPTIONS.find(({ key }) => key === value.key)?.label ?? "",
  });

  return (
    <div className={`library-sort ${open ? "open" : ""}`} ref={rootRef}>
      <IconButton
        ref={triggerRef}
        size="sm"
        label={t("library.sort.trigger", {
          criterion: selectedLabel,
          direction: t(`library.sort.direction.${value.direction}`),
        })}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
      >
        <SortIcon size={16} />
      </IconButton>
      {open ? (
        <SortPopover
          menuRef={contentRef}
          value={value}
          onChange={onChange}
          onDismiss={close}
        />
      ) : null}
    </div>
  );
}

type SortPopoverProps = {
  menuRef: React.RefObject<HTMLDivElement | null>;
  value: LibrarySort;
  onChange: (sort: LibrarySort) => void;
  onDismiss: (restoreFocus?: boolean) => void;
};

function SortPopover({
  menuRef,
  value,
  onChange,
  onDismiss,
}: SortPopoverProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const selectKey = (key: LibrarySortKey) =>
    onChange({ key, direction: value.direction });
  const selectDirection = (direction: LibrarySortDirection) =>
    onChange({ key: value.key, direction });

  return (
    <MenuSurface
      className="library-sort-menu"
      ariaLabel={t("library.sort.criteriaLabel")}
      ref={menuRef}
      onClose={onDismiss}
      onKeyDownCapture={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        selectDirection(event.key === "ArrowLeft" ? "asc" : "desc");
      }}
    >
      <SortCriteriaList value={value} onSelect={selectKey} />
      <SortDirectionToggle value={value} onSelect={selectDirection} />
    </MenuSurface>
  );
}

function SortCriteriaList({
  value,
  onSelect,
}: {
  value: LibrarySort;
  onSelect: (key: LibrarySortKey) => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const { t: tRenderer } = useTranslation("renderer");
  const options = getLibrarySortOptions(tRenderer);
  return (
    <div
      className="library-sort-group"
      role="group"
      aria-label={t("library.sort.criterion")}
    >
      {options.map((option) => {
        const selected = option.key === value.key;
        return (
          <Button
            key={option.key}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            tabIndex={-1}
            className={
              selected ? "library-sort-option selected" : "library-sort-option"
            }
            onClick={() => onSelect(option.key)}
            variant="bare"
          >
            <span className="library-sort-check" aria-hidden="true">
              {selected ? <CheckMark /> : null}
            </span>
            <span>{option.label}</span>
          </Button>
        );
      })}
    </div>
  );
}

function SortDirectionToggle({
  value,
  onSelect,
}: {
  value: LibrarySort;
  onSelect: (direction: LibrarySortDirection) => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <div
      className="library-sort-direction"
      role="group"
      aria-label={t("library.sort.directionLabel")}
    >
      {(["asc", "desc"] as const).map((direction) => (
        <Button
          key={direction}
          type="button"
          className={`library-sort-dir ${value.direction === direction ? "selected" : ""}`}
          tabIndex={-1}
          aria-keyshortcuts={direction === "asc" ? "ArrowLeft" : "ArrowRight"}
          aria-pressed={value.direction === direction}
          onClick={() => onSelect(direction)}
          variant="bare"
        >
          <DirectionArrow direction={direction} />
          <span>{t(`library.sort.direction.${direction}`)}</span>
        </Button>
      ))}
    </div>
  );
}

function CheckMark(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m5 12 4.5 4.5L19 7" />
    </svg>
  );
}

function DirectionArrow({
  direction,
}: {
  direction: LibrarySortDirection;
}): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {direction === "asc" ? (
        <path d="M12 19V5m0 0-6 6m6-6 6 6" />
      ) : (
        <path d="M12 5v14m0 0-6-6m6 6 6-6" />
      )}
    </svg>
  );
}
