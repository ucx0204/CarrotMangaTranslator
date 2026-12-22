import React from "react";
import { Trans, useTranslation } from "react-i18next";
import type {
  KeybindingOverrides,
  ShortcutActionId,
} from "../../../../shared/shortcutSettings";
import {
  comboFromEvent,
  comboFromWheelEvent,
  formatCombo,
} from "../../lib/shortcuts/comboFromEvent";
import {
  assignBinding,
  effectiveCombosForAction,
  getShortcutActions,
  resetBinding,
} from "../../lib/shortcuts/shortcutBindingResolution";
import {
  SHORTCUT_CATEGORY_ORDER,
  type ShortcutActionDef,
} from "../../lib/shortcuts/shortcutActionTypes";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";
import { CHAPTER_MOVE_SHORTCUTS } from "../../lib/chapterBulkSelection";
import styles from "./ShortcutsSettingsPanel.module.css";

export type ShortcutsSettingsPanelProps = {
  overrides: KeybindingOverrides;
  onChange: (next: KeybindingOverrides) => void;
};

type ShortcutConflict = {
  id: ShortcutActionId;
  owner: ShortcutActionId;
  combo: string;
  restoring: boolean;
};

const chapterKeys = CHAPTER_MOVE_SHORTCUTS.map((key) => key.toLowerCase());

export function ShortcutsSettingsPanel({
  overrides,
  onChange,
}: ShortcutsSettingsPanelProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const { t: tRenderer } = useTranslation("renderer");
  const [query, setQuery] = React.useState("");
  const search = React.useRef<HTMLInputElement>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const normalized = normalizeShortcutSearch(query);
  const { capturing, setCapturing, conflict, setConflict, change } =
    useShortcutEditing({ overrides, onChange }, normalized, search);
  const actions = getShortcutActions(tRenderer).filter((action) => {
    const combos = effectiveCombosForAction(action.id, overrides);
    return matchesBinding(action.label, combos, normalized);
  });
  const chapterLabel = t("shortcuts.fixed.chapterSelection");
  const showChapter = matchesBinding(chapterLabel, chapterKeys, normalized);
  const updateQuery = (value: string) => {
    setConflict(null);
    setQuery(value);
    if (list.current) list.current.scrollTop = 0;
  };
  return (
    <div className={styles.panel}>
      <Input
        ref={search}
        type="search"
        placeholder={t("commandPalette.searchPlaceholder")}
        aria-label={t("commandPalette.searchLabel")}
        value={query}
        onFocus={() => setCapturing(null)}
        onChange={(event) => updateQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (event.nativeEvent.isComposing) {
            event.stopPropagation();
          } else if (query) {
            event.preventDefault();
            updateQuery("");
          }
        }}
      />
      <div ref={list} className={styles.list}>
        {!actions.length && !showChapter && (
          <p className="muted-line" role="status">
            {t("commandPalette.noResults")}
          </p>
        )}
        {SHORTCUT_CATEGORY_ORDER.map((category) => (
          <ShortcutCategorySection
            key={category}
            actions={actions.filter((action) => action.category === category)}
            capturing={capturing}
            conflict={conflict}
            label={tRenderer(`shortcuts.categories.${category}`)}
            onChange={change}
            overrides={overrides}
            onCapture={(action) => {
              setConflict(null);
              setCapturing(capturing?.id === action.id ? null : action);
            }}
          />
        ))}
        {showChapter && (
          <section className="shortcut-binding-group">
            <h3 className="shortcut-binding-group-title">
              {t("shortcuts.navigation")}
            </h3>
            <div className="shortcut-binding-row">
              <span className="shortcut-binding-label">{chapterLabel}</span>
              <ShortcutBindingValue combos={chapterKeys} capturing={false} />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function useShortcutEditing(
  { overrides, onChange }: ShortcutsSettingsPanelProps,
  normalized: string,
  search: React.RefObject<HTMLInputElement | null>,
) {
  const [capturing, setCapturing] = React.useState<ShortcutActionDef | null>(
    null,
  );
  const [conflict, setConflict] = React.useState<ShortcutConflict | null>(null);
  const change = (action: ShortcutActionDef, combo: string | null) => {
    setCapturing(null);
    const result = changeShortcut(overrides, action, combo);
    if ("owner" in result) {
      setConflict(result);
      return;
    }
    setConflict(null);
    const combos = effectiveCombosForAction(action.id, result.next);
    if (!matchesBinding(action.label, combos, normalized))
      search.current?.focus();
    onChange(result.next);
  };
  useCaptureListener(capturing, change, setCapturing);

  return { capturing, setCapturing, conflict, setConflict, change };
}

type SectionProps = {
  actions: ShortcutActionDef[];
  capturing: ShortcutActionDef | null;
  conflict: ShortcutConflict | null;
  label: string;
  onCapture: (action: ShortcutActionDef) => void;
  onChange: (action: ShortcutActionDef, combo: string | null) => void;
  overrides: KeybindingOverrides;
};

function ShortcutCategorySection({
  actions,
  capturing,
  conflict,
  label,
  onCapture,
  onChange,
  overrides,
}: SectionProps): React.JSX.Element | null {
  if (!actions.length) return null;
  return (
    <section className="shortcut-binding-group">
      <h3 className="shortcut-binding-group-title">{label}</h3>
      <div className="shortcut-binding-list">
        {actions.map((action) => (
          <ShortcutBindingRow
            key={action.id}
            action={action}
            capturing={capturing?.id === action.id}
            conflict={conflict?.id === action.id ? conflict : undefined}
            combos={effectiveCombosForAction(action.id, overrides)}
            canReset={overrides[action.id] !== undefined}
            onCapture={() => onCapture(action)}
            onClear={() => onChange(action, "")}
            onReset={() => onChange(action, null)}
          />
        ))}
      </div>
    </section>
  );
}
function normalizeShortcutSearch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}

function matchesBinding(label: string, combos: string[], query: string) {
  if (!query || normalizeShortcutSearch(label).includes(query)) return true;
  return combos.some((combo) =>
    [combo, formatCombo(combo).join("+")].some((value) => {
      const key = normalizeShortcutSearch(value);
      return query.length === 1 ? key === query : key.includes(query);
    }),
  );
}

// Restoring or retyping the default also restores all of its aliases. Check
// those first so saving the draft never silently drops someone else's binding.
function changeShortcut(
  overrides: KeybindingOverrides,
  action: ShortcutActionDef,
  combo: string | null,
): { next: KeybindingOverrides } | ShortcutConflict {
  const restore = combo === null || combo === action.defaultCombo;
  const candidates = restore
    ? effectiveCombosForAction(action.id, {})
    : [combo];
  for (const candidate of candidates) {
    const result = assignBinding(overrides, action.id, candidate);
    if (result.conflictingActionId)
      return {
        id: action.id,
        owner: result.conflictingActionId,
        combo: candidate,
        restoring: restore,
      };
    if (!restore) return { next: result.next };
  }
  return { next: resetBinding(overrides, action.id) };
}

type RowProps = {
  action: ShortcutActionDef;
  capturing: boolean;
  conflict?: ShortcutConflict;
  canReset: boolean;
  combos: string[];
  onCapture: () => void;
  onClear: () => void;
  onReset: () => void;
};

function ShortcutBindingRow({
  action,
  capturing,
  conflict,
  canReset,
  combos,
  onCapture,
  onClear,
  onReset,
}: RowProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const row = React.useRef<HTMLDivElement>(null);
  const comboButton = React.useRef<HTMLButtonElement>(null);
  const messageId = React.useId();
  const describedBy = conflict ? messageId : undefined;
  React.useLayoutEffect(() => {
    if (conflict) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [conflict]);

  return (
    <div
      ref={row}
      role="group"
      aria-label={action.label}
      className="shortcut-binding-row"
    >
      <span className="shortcut-binding-label">{action.label}</span>
      <Button
        type="button"
        className={`shortcut-binding-combo ${capturing ? "capturing" : ""}`}
        ref={comboButton}
        onClick={onCapture}
        onBlur={capturing ? onCapture : undefined}
        aria-pressed={capturing}
        aria-describedby={describedBy}
        aria-label={t("settings.shortcuts.changeAria", {
          label: action.label,
        })}
        variant="bare"
      >
        <ShortcutBindingValue capturing={capturing} combos={combos} />{" "}
      </Button>
      <Button
        onClick={() => {
          comboButton.current?.focus();
          onReset();
        }}
        disabled={!canReset}
        aria-describedby={describedBy}
      >
        {t("settings.shortcuts.reset")}
      </Button>
      <Button
        onClick={() => {
          comboButton.current?.focus();
          onClear();
        }}
        disabled={combos.length === 0}
      >
        {t("settings.shortcuts.clear")}
      </Button>
      {conflict && (
        <p
          role="alert"
          className={`shortcut-binding-conflict ${styles.conflict}`}
          id={messageId}
        >
          <ShortcutConflictMessage {...conflict} />
        </p>
      )}
    </div>
  );
}

function ShortcutConflictMessage({
  combo,
  owner,
  restoring,
}: ShortcutConflict): React.JSX.Element {
  const { t } = useTranslation("renderer");
  const message = /(?:^|\+)wheel(?:up|down)$/.test(combo)
    ? "settings.shortcuts.wheelConflict"
    : restoring
      ? "settings.shortcuts.defaultConflict"
      : "settings.shortcuts.conflict";
  return (
    <Trans
      ns="components"
      i18nKey={message}
      values={{
        combo: formatCombo(combo).join("+"),
        label: t(`shortcuts.actions.${owner}`),
      }}
      components={{ binding: <kbd /> }}
    />
  );
}

function ShortcutBindingValue({
  combos,
  capturing,
}: Pick<RowProps, "combos" | "capturing">): React.JSX.Element {
  const { t } = useTranslation("components");
  const tokenGroups = deduplicateDisplayedCombos(combos);
  return capturing ? (
    <span className="shortcut-binding-waiting">
      {t("settings.shortcuts.waiting")}
    </span>
  ) : tokenGroups.length > 0 ? (
    <span className="shortcut-binding-combos">
      {tokenGroups.map((tokens, groupIndex) => (
        <React.Fragment key={tokens.join("+")}>
          {groupIndex > 0 ? (
            <span className="shortcut-binding-alias">/</span>
          ) : null}
          <span className="shortcut-keys">
            {tokens.map((token, tokenIndex) => (
              <kbd key={`${token}-${tokenIndex}`}>{token}</kbd>
            ))}
          </span>
        </React.Fragment>
      ))}
    </span>
  ) : (
    <span className="shortcut-binding-empty">
      {t("settings.shortcuts.unassigned")}
    </span>
  );
}

function deduplicateDisplayedCombos(combos: string[]): string[][] {
  const unique = new Map<string, string[]>();
  for (const combo of combos) {
    const tokens = formatCombo(combo);
    const displayKey = tokens.join("\u0000");
    if (!unique.has(displayKey)) unique.set(displayKey, tokens);
  }
  return [...unique.values()];
}

function useCaptureListener(
  action: ShortcutActionDef | null,
  change: (action: ShortcutActionDef, combo: string) => void,
  setCapturing: (next: null) => void,
): void {
  React.useEffect(() => {
    if (!action) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(null);
        return;
      }
      const combo = comboFromEvent(event);
      if (combo) change(action, combo);
    };
    const onWheel = (event: WheelEvent): void => {
      if (action.id !== "zoom-in" && action.id !== "zoom-out") return;
      const combo = comboFromWheelEvent(event);
      if (!combo) return;
      event.preventDefault();
      event.stopPropagation();
      change(action, combo);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onWheel, {
      capture: true,
      passive: false,
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [action, change, setCapturing]);
}
