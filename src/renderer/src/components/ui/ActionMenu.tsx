import { createPortal } from "react-dom";
import { useAnchoredMenuPosition } from "./useAnchoredMenuPosition";
import type { MenuPosition } from "./selectTypes";
import { menuPositionStyle } from "./selectUtilities";
import React from "react";
import { IconChevronDown, IconDots } from "@tabler/icons-react";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { ControlTooltip } from "./ControlTooltip";
import { MenuSurface } from "./MenuSurface";
import { usePopupController } from "./usePopupController";
import styles from "./ActionMenu.module.css";

export type ActionMenuItem = {
  label: string;
  run: () => void;
  disabled?: boolean;
  destructive?: boolean;
};

export type ActionMenuProps = {
  label: string;
  items: readonly ActionMenuItem[];
  disabled?: boolean;
  /** Icon-only trigger; defaults to the "more" dots. */
  iconOnly?: boolean;
  icon?: React.ReactNode;
  /** Leading icon for a labelled trigger. */
  triggerIcon?: React.ReactNode;
  triggerClassName?: string;
  align?: "start" | "end";
  tooltipPlacement?: "bottom" | "left" | "right" | "top";
  showTooltip?: boolean;
};

/** Action menu sharing the app's menu, focus and dismissal contracts. */
export function ActionMenu({
  label,
  items,
  disabled = false,
  iconOnly,
  icon,
  triggerIcon,
  triggerClassName,
  align,
  tooltipPlacement = "left",
  showTooltip = true,
}: ActionMenuProps): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const [position, setPosition] = React.useState<MenuPosition | null>(null);
  const { rootRef, triggerRef, contentRef, toggle, close, openPopup } =
    usePopupController({
      open,
      isInsidePopup: (target) =>
        document.getElementById(id)?.contains(target) ?? false,
      onOpenChange: setOpen,
      disabled,
      initialFocus: '[role="menuitem"]:not([disabled])',
    });
  useAnchoredMenuPosition({
    open,
    triggerRef,
    menuRef: contentRef,
    setPosition,
    contentVersion: items.map((item) => item.label).join("|"),
    align: align ?? (iconOnly ? "end" : "start"),
    fitContent: true,
  });
  const trigger = {
    ref: triggerRef,
    className: triggerClassName,
    disabled,
    onClick: toggle,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      openPopup();
    },
  };
  return (
    <div
      ref={rootRef}
      className={styles.actionMenu}
      data-align={align ?? (iconOnly ? "end" : "start")}
    >
      <ActionMenuTrigger
        trigger={trigger}
        label={label}
        iconOnly={iconOnly}
        icon={icon}
        triggerIcon={triggerIcon}
        tooltipPlacement={tooltipPlacement}
        showTooltip={showTooltip}
      />
      {open
        ? createPortal(
            <MenuSurface
              ref={contentRef}
              id={id}
              ariaLabel={label}
              className={styles.actionMenuSurface}
              style={menuPositionStyle(position)}
              onClose={close}
            >
              <ActionMenuItems items={items} close={close} />
            </MenuSurface>,
            document.body,
          )
        : null}
    </div>
  );
}

function ActionMenuTrigger({
  trigger,
  label,
  iconOnly,
  icon,
  triggerIcon,
  tooltipPlacement,
  showTooltip,
}: Pick<
  ActionMenuProps,
  | "label"
  | "iconOnly"
  | "icon"
  | "triggerIcon"
  | "tooltipPlacement"
  | "showTooltip"
> & {
  trigger: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    ref: React.Ref<HTMLButtonElement>;
  };
}): React.JSX.Element {
  if (iconOnly) {
    const button = (
      <IconButton {...trigger} label={label} title="">
        {icon ?? <IconDots size={18} aria-hidden="true" />}
      </IconButton>
    );
    return showTooltip ? (
      <ControlTooltip
        content={label}
        placement={tooltipPlacement}
        floating={tooltipPlacement === "bottom"}
      >
        {button}
      </ControlTooltip>
    ) : (
      button
    );
  }
  return (
    <Button
      {...trigger}
      size="sm"
      variant="ghost"
      iconLeft={triggerIcon}
      iconRight={<IconChevronDown size={14} aria-hidden="true" />}
    >
      {label}
    </Button>
  );
}

function ActionMenuItems({
  items,
  close,
}: {
  items: readonly ActionMenuItem[];
  close: (restoreFocus?: boolean) => void;
}): React.JSX.Element {
  return (
    <>
      {items.map((item) => (
        <Button
          key={item.label}
          role="menuitem"
          variant={item.destructive ? "danger" : "ghost"}
          disabled={item.disabled}
          onClick={() => {
            close(true);
            item.run();
          }}
        >
          {item.label}
        </Button>
      ))}
    </>
  );
}
