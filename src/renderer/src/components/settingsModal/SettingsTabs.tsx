import React from "react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import type { SettingsTabId } from "../settingsModalTypes";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import styles from "./SettingsTabs.module.css";
import {
  SETTINGS_PAGES,
  currentSettingsPage,
  isLlmPage,
  settingsPageIds,
  type LlmSettingsTab,
} from "./settingsPages";

type SettingsTabsProps = {
  activeTab: SettingsTabId;
  activeLlmTab: LlmSettingsTab;
  onSelectTab: (tabId: SettingsTabId) => void;
  onSelectLlmTab: (tab: LlmSettingsTab) => void;
};

export function SettingsTabs({
  activeTab,
  activeLlmTab,
  onSelectTab,
  onSelectLlmTab,
}: SettingsTabsProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const [horizontal, setHorizontal] = React.useState(false);
  React.useLayoutEffect(() => {
    const query = window.matchMedia?.("(max-width: 760px)");
    if (!query) return;
    const update = () => setHorizontal(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const items = SETTINGS_PAGES.map(({ page, group, labelKey }) => ({
    value: page,
    label: t(labelKey),
    group: t(`settings.tabs.groups.${group}`),
    id: settingsPageIds(page).tabId,
    panelId: settingsPageIds(page).panelId,
  }));
  const active = currentSettingsPage(activeTab, activeLlmTab);
  const index = items.findIndex((item) => item.value === active);
  const select = (page: typeof active) => {
    if (!isLlmPage(page)) return onSelectTab(page);
    onSelectTab("engine");
    onSelectLlmTab(page);
  };
  React.useLayoutEffect(() => {
    document.getElementById(settingsPageIds(active).tabId)?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, [active, horizontal]);
  const step = (offset: -1 | 1) => {
    const item = items[index + offset];
    const previous = offset < 0;
    const Icon = previous ? IconChevronLeft : IconChevronRight;
    return (
      <IconButton
        size="sm"
        label={
          item?.label ??
          t(previous ? "sidebar.previousPage" : "sidebar.nextPage")
        }
        disabled={!item}
        onClick={
          item
            ? () => {
                select(item.value);
                document.getElementById(item.id)?.focus();
              }
            : undefined
        }
      >
        <Icon size={16} aria-hidden="true" />
      </IconButton>
    );
  };
  return (
    <div className={styles.navigation}>
      {horizontal && step(-1)}
      <Tabs
        className="settings-tabs"
        tabClassName="settings-tab"
        groupClassName="settings-tab-group"
        orientation={horizontal ? "horizontal" : "vertical"}
        ariaLabel={t("settings.tabs.ariaLabel")}
        items={items}
        value={active}
        onChange={select}
      />
      {horizontal && step(1)}
    </div>
  );
}
