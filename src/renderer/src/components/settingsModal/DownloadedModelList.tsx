import React from "react";
import {
  IconChevronDown,
  IconChevronUp,
  IconFolder,
  IconLock,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import type { DownloadedModel } from "../../../../shared/downloadedModelContracts";
import { formatModelBytes } from "../../lib/jobProgressFormatting";
import { Button } from "../ui/Button";
import { CheckboxField } from "../ui/CheckboxField";
import { Input } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/Select";
import { SelectionSurface } from "../ui/SelectionCard";
import { canRemove, type ModelStorage } from "./useDownloadedModels";
import styles from "./DownloadedModels.module.css";

const filters = [
  "all",
  "removable",
  "legacy",
  "selected",
  "protected",
  "translation",
  "ocr",
  "erase",
  "font",
];
const sorts = ["largest", "smallest", "name", "role"];

export function ModelTools({ model }: { model: ModelStorage }) {
  const { t } = useTranslation("components");
  return (
    <div className={styles.tools}>
      <Input
        type="search"
        value={model.query}
        onChange={(e) => model.setQuery(e.target.value)}
        aria-label={t("settings.models.search")}
        placeholder={t("settings.models.search")}
      />
      <Select
        ariaLabel={t("settings.models.filter")}
        value={model.filter}
        onValueChange={model.setFilter}
        options={filters.map((value) => ({
          value,
          label: t(`settings.models.filters.${value}`),
        }))}
      />
      <Select
        ariaLabel={t("settings.models.sort")}
        value={model.sort}
        onValueChange={model.setSort}
        options={sorts.map((value) => ({
          value,
          label: t(`settings.models.sorts.${value}`),
        }))}
      />
    </div>
  );
}

export function ModelDescription({ file }: { file: DownloadedModel }) {
  const { t } = useTranslation("components");
  return (
    <span className={styles.description}>
      <strong className={styles.name}>{file.name}</strong>
      <span className={styles.purpose}>
        <span>{t(`settings.models.roles.${file.role}`)}</span>
        {file.legacy && (
          <span className={styles.legacy}>{t("settings.models.legacy")}</span>
        )}
        {file.selected && (file.translation || !file.research) && (
          <span className={styles.active}>{t("settings.models.selected")}</span>
        )}
        {file.research && (
          <span className={styles.active}>{t("settings.models.research")}</span>
        )}
        {file.protection && (
          <span>{t(`settings.models.locks.${file.protection}`)}</span>
        )}
      </span>
    </span>
  );
}

function ModelSettingsLocation({ file }: { file: DownloadedModel }) {
  const { t } = useTranslation("components");
  const sections: string[] = [];
  if (file.research) sections.push(t("settings.tabs.research"));
  if (file.translation || !file.research) {
    if (file.role.startsWith("erase")) sections.push(t("settings.tabs.image"));
    else if (["ocr", "detection", "layout"].includes(file.role))
      sections.push(t("settings.hardware.ocrSection"));
    else sections.push(t("settings.tabs.translation"));
  }
  return (
    <span>
      {t("settings.title")} › {sections.join(" · ")}
    </span>
  );
}

function ModelDetails({
  file,
  id,
  model,
}: {
  file: DownloadedModel;
  id: string;
  model: ModelStorage;
}) {
  const { t } = useTranslation("components");
  const lock = file.protection ?? "selected";
  return (
    <div id={id} className={styles.details}>
      {file.selected && <ModelSettingsLocation file={file} />}
      {file.source && <span>{file.source}</span>}
      <span className={styles.path}>{file.path}</span>
      <div className={styles.detailActions}>
        <span>
          {t(
            canRemove(file)
              ? file.legacy && !file.availableInPreset
                ? "settings.models.retired"
                : "settings.models.restore"
              : `settings.models.explain.${lock}`,
          )}
        </span>
        <Button
          size="sm"
          variant="ghost"
          iconLeft={<IconFolder size={16} />}
          onClick={() => void model.reveal(file.id)}
        >
          {t("settings.models.reveal")}
        </Button>
      </div>
    </div>
  );
}

function ModelRow({
  model,
  file,
  disabled,
}: {
  model: ModelStorage;
  file: DownloadedModel;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation("components");
  const [expanded, setExpanded] = React.useState(false);
  const row = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    if (expanded)
      row.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [expanded]);
  const selected = model.checked.has(file.id);
  const id = React.useId();
  const size = formatModelBytes(file.bytes, i18n.language);

  const description = <ModelDescription file={file} />;
  return (
    <SelectionSurface
      variant="row"
      elementRef={row}
      role="listitem"
      selected={selected}
      className={styles.row}
    >
      <div className={styles.rowTop}>
        {canRemove(file) ? (
          <CheckboxField
            variant="bare"
            className={styles.label}
            checked={selected}
            disabled={disabled}
            onCheckedChange={(v) => model.toggle([file], v)}
          >
            {description}
          </CheckboxField>
        ) : (
          <div className={styles.label}>
            <IconLock size={16} aria-hidden="true" />
            {description}
          </div>
        )}
        <span className={styles.size}>{size}</span>
        <IconButton
          label={t("settings.models.details", { name: file.name })}
          size="sm"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <IconChevronUp size={16} />
          ) : (
            <IconChevronDown size={16} />
          )}
        </IconButton>
      </div>
      {expanded && <ModelDetails file={file} id={id} model={model} />}
    </SelectionSurface>
  );
}

export function DownloadedModelList({
  model,
  disabled,
}: {
  model: ModelStorage;
  disabled: boolean;
}) {
  const { t } = useTranslation("components");
  const { choices, checked, visible } = model;
  const selected = choices.filter((m) => checked.has(m.id)).length;
  if (!visible.length)
    return (
      <div className={styles.empty}>
        <span role="status">{t("settings.models.noMatches")}</span>
        <Button
          size="sm"
          onClick={() => {
            model.setQuery("");
            model.setFilter("all");
          }}
        >
          {t("settings.models.reset")}
        </Button>
      </div>
    );
  return (
    <>
      <div className={styles.listHead}>
        <CheckboxField
          checked={selected > 0 && selected === choices.length}
          indeterminate={selected > 0 && selected !== choices.length}
          disabled={disabled || !choices.length}
          onCheckedChange={(value) => model.toggle(choices, value)}
          label={t("settings.models.checkAll", { amount: choices.length })}
        />
        <span>{t("settings.models.shown", { amount: visible.length })}</span>
      </div>
      <div
        className={styles.list}
        role="list"
        aria-label={t("settings.tabs.models")}
      >
        {visible.map((file) => (
          <ModelRow
            key={file.id}
            file={file}
            model={model}
            disabled={disabled}
          />
        ))}
      </div>
    </>
  );
}
