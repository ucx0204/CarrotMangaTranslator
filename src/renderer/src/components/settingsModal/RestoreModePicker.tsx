import type { BackupPreview } from "../../../../shared/environmentBackup";
import { formatBytes } from "../../lib/jobProgressFormatting";
import React from "react";
import { useTranslation } from "react-i18next";
import { SegmentedControl } from "../ui/SegmentedControl";
import { CheckboxField } from "../ui/CheckboxField";
import { CollapsibleSection } from "../ui/Section";
import styles from "./EnvironmentBackupSection.module.css";

type Mode = "add" | "replace" | "";
export function RestoreModePicker({
  mode,
  onChange,
  disabled,
  hasWorks,
}: {
  mode: Mode;
  onChange: (mode: Mode) => void;
  disabled: boolean;
  hasWorks: boolean;
}) {
  const { t } = useTranslation("components");
  return (
    <>
      <SegmentedControl<Mode>
        ariaLabel={t("settings.backup.mode")}
        value={mode}
        disabled={disabled}
        onChange={onChange}
        options={[
          {
            id: "add",
            label: t("settings.backup.addMode"),
            disabled: !hasWorks,
          },
          { id: "replace", label: t("settings.backup.replaceMode") },
        ]}
      />
      {mode === "add" && <p>{t("settings.backup.addDescription")}</p>}
      {mode === "replace" && <p>{t("settings.backup.confirmDescription")}</p>}
      {!hasWorks && !mode && <p>{t("settings.backup.empty")}</p>}
    </>
  );
}

export function BackupWorkSelection({
  works,
  ids,
  onChange,
  disabled,
}: {
  works: { id: string; title: string }[];
  ids: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("components");
  const [expanded, setExpanded] = React.useState(false);
  const selected = new Set(ids);
  return (
    <CollapsibleSection
      density="compact"
      title={t("settings.backup.selectedWorks", {
        selected: ids.length,
        total: works.length,
      })}
      expanded={expanded}
      onExpandedChange={setExpanded}
      bodyClassName={styles.content}
    >
      {expanded && (
        <>
          {works.length > 1 && (
            <CheckboxField
              label={t("settings.backup.selectAll")}
              checked={ids.length === works.length}
              indeterminate={ids.length > 0 && ids.length < works.length}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange(checked ? works.map((work) => work.id) : [])
              }
            />
          )}
          {works.map((work) => (
            <CheckboxField
              key={work.id}
              className={styles.path}
              label={work.title}
              checked={selected.has(work.id)}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...ids, work.id]
                    : ids.filter((id) => id !== work.id),
                )
              }
            />
          ))}
        </>
      )}
    </CollapsibleSection>
  );
}
export function FullRestoreContent({
  preview,
  mode,
}: {
  preview: BackupPreview;
  mode: string;
}) {
  const { t, i18n } = useTranslation("components");
  const [expanded, setExpanded] = React.useState(false);
  return (
    <>
      <CollapsibleSection
        density="compact"
        title={t("settings.backup.details")}
        expanded={expanded}
        onExpandedChange={setExpanded}
        bodyClassName={styles.content}
      >
        {preview.previousEnvironment ? (
          <p className={styles.path}>{preview.previousEnvironment}</p>
        ) : (
          <p className={styles.muted}>
            {new Date(preview.createdAt).toLocaleString(i18n.language)} · v
            {preview.appVersion} · {formatBytes(preview.bytes, i18n.language)}
          </p>
        )}
        {mode === "replace" && (
          <div>
            <span className={styles.muted}>
              {t("settings.backup.previousLocation")}
            </span>
            <p className={styles.path}>{preview.recoveryPath}</p>
          </div>
        )}
        {mode === "replace" && preview.connections.length > 0 && (
          <div>
            <span className={styles.muted}>
              {t("settings.backup.reconnectFolders")}
            </span>
            {preview.connections.map((connection) => (
              <p className={styles.path} key={connection}>
                {connection}
              </p>
            ))}
          </div>
        )}
      </CollapsibleSection>
    </>
  );
}
