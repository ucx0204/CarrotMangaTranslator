import React from "react";
import { useTranslation } from "react-i18next";
import type { AppCommand } from "../lib/appCommandTypes";
import type { KeybindingOverrides } from "../../../shared/shortcutSettings";
import {
  effectiveCombo,
  getShortcutAction,
} from "../lib/shortcuts/shortcutBindingResolution";
import { formatCombo } from "../lib/shortcuts/comboFromEvent";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Input } from "./ui/Field";

type CommandPaletteProps = {
  open: boolean;
  overrides?: KeybindingOverrides;
  commands: readonly AppCommand[];
  onClose: () => void;
};

export function CommandPalette({
  open,
  commands,
  overrides = {},
  onClose,
}: CommandPaletteProps): React.JSX.Element | null {
  const { t } = useTranslation("components");
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listId = React.useId();
  const filtered = React.useMemo(
    () => filterCommands(commands, query),
    [commands, query],
  );

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  React.useEffect(() => {
    setActiveIndex((index) =>
      Math.min(index, Math.max(0, filtered.length - 1)),
    );
  }, [filtered.length]);

  if (!open) {
    return null;
  }

  const runIndex = (index: number): void => {
    const command = filtered[index];
    if (!command) {
      return;
    }
    onClose();
    command.run();
  };
  const onInputKeyDown = (event: React.KeyboardEvent): void =>
    handleCommandPaletteKeyDown({
      activeIndex,
      event,
      filteredCount: filtered.length,
      runIndex,
      setActiveIndex,
    });

  return (
    <Modal
      title={t("commandPalette.title")}
      size="md"
      fillHeight
      maxHeight="468px"
      bodyLayout="fill"
      onClose={onClose}
      bodyClassName="command-palette-body"
    >
      <CommandPaletteInput
        ref={inputRef}
        listId={listId}
        activeId={
          filtered[activeIndex] ? `${listId}-${activeIndex}` : undefined
        }
        onKeyDown={onInputKeyDown}
        setActiveIndex={setActiveIndex}
        setQuery={setQuery}
        value={query}
      />
      <CommandPaletteList
        overrides={overrides}
        activeIndex={activeIndex}
        commands={filtered}
        listId={listId}
        runIndex={runIndex}
        setActiveIndex={setActiveIndex}
      />
    </Modal>
  );
}

const CommandPaletteInput = React.forwardRef<
  HTMLInputElement,
  {
    listId: string;
    activeId?: string;
    onKeyDown: (event: React.KeyboardEvent) => void;
    setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
    setQuery: React.Dispatch<React.SetStateAction<string>>;
    value: string;
  }
>(function CommandPaletteInput(
  { onKeyDown, setActiveIndex, setQuery, value, listId, activeId },
  ref,
) {
  const { t } = useTranslation("components");
  return (
    <Input
      ref={ref}
      className="command-palette-input"
      aria-controls={listId}
      aria-activedescendant={activeId}
      aria-autocomplete="list"
      placeholder={t("commandPalette.searchPlaceholder")}
      value={value}
      onChange={(event) => {
        setQuery(event.target.value);
        setActiveIndex(0);
      }}
      onKeyDown={onKeyDown}
      aria-label={t("commandPalette.searchLabel")}
    />
  );
});

function filterCommands(
  commands: readonly AppCommand[],
  query: string,
): readonly AppCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return commands;
  }
  return commands.filter((command) =>
    `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""}`
      .toLowerCase()
      .includes(q),
  );
}

function isListBoundaryKey(event: React.KeyboardEvent): boolean {
  if (event.shiftKey || event.altKey) return false;
  if (event.key !== "Home" && event.key !== "End") return false;
  return (
    event.ctrlKey || event.metaKey || !(event.target as HTMLInputElement).value
  );
}

function handleCommandPaletteKeyDown({
  activeIndex,
  event,
  filteredCount,
  runIndex,
  setActiveIndex,
}: {
  activeIndex: number;
  event: React.KeyboardEvent;
  filteredCount: number;
  runIndex: (index: number) => void;
  setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
}): void {
  if (event.defaultPrevented || event.nativeEvent.isComposing || !filteredCount)
    return;
  if (isListBoundaryKey(event)) {
    event.preventDefault();
    setActiveIndex(event.key === "Home" ? 0 : filteredCount - 1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    setActiveIndex((index) => Math.min(index + 1, filteredCount - 1));
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    setActiveIndex((index) => Math.max(index - 1, 0));
  } else if (event.key === "Enter") {
    event.preventDefault();
    runIndex(activeIndex);
  }
}

function CommandPaletteList({
  overrides,
  activeIndex,
  commands,
  listId,
  runIndex,
  setActiveIndex,
}: {
  activeIndex: number;
  commands: readonly AppCommand[];
  overrides: KeybindingOverrides;
  listId: string;
  runIndex: (index: number) => void;
  setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const listRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      ".command-palette-item.active",
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, commands.length]);
  return (
    <div
      className="command-palette-list"
      id={listId}
      ref={listRef}
      role="listbox"
      aria-label={t("commandPalette.listLabel")}
    >
      {commands.length === 0 ? (
        <p className="command-palette-empty">{t("commandPalette.noResults")}</p>
      ) : (
        commands.map((command, index) => (
          <CommandPaletteItem
            key={command.id}
            optionId={`${listId}-${index}`}
            active={index === activeIndex}
            command={command}
            overrides={overrides}
            index={index}
            runIndex={runIndex}
            setActiveIndex={setActiveIndex}
          />
        ))
      )}
    </div>
  );
}

function CommandPaletteItem({
  optionId,
  overrides,
  active,
  command,
  index,
  runIndex,
  setActiveIndex,
}: {
  active: boolean;
  optionId: string;
  command: AppCommand;
  overrides: KeybindingOverrides;
  index: number;
  runIndex: (index: number) => void;
  setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
}): React.JSX.Element {
  const action = getShortcutAction(
    command.id === "show-shortcuts" ? "toggle-shortcut-help" : command.id,
  );
  const keys = action ? formatCombo(effectiveCombo(action.id, overrides)) : [];
  return (
    <Button
      type="button"
      role="option"
      id={optionId}
      tabIndex={-1}
      aria-selected={active}
      className={`command-palette-item ${active ? "active" : ""}`}
      onMouseEnter={() => setActiveIndex(index)}
      onClick={() => runIndex(index)}
      variant="bare"
    >
      <span className="command-palette-label">{command.label}</span>
      {keys.length ? (
        <span className="command-palette-shortcut">
          {keys.map((key, index) => (
            <kbd key={`${key}-${index}`}>{key}</kbd>
          ))}
        </span>
      ) : null}
      {command.hint ? (
        <span className="command-palette-hint">{command.hint}</span>
      ) : null}
    </Button>
  );
}
