import React from "react";
import { IconRefresh, IconTrash, IconX } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { formatModelBytes } from "../../lib/jobProgressFormatting";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { InlineMessage } from "../ui/InlineMessage";
import { Modal } from "../ui/Modal";
import { ProgressBar } from "../ui/ProgressBar";
import { SectionHeader } from "../ui/Section";

import {
  DownloadedModelList,
  ModelTools,
  ModelDescription,
} from "./DownloadedModelList";
import { ModelRemovalActions } from "./SettingsModalFooter";
import { settingsPageIds } from "./settingsPages";
import {
  canRemove,
  totalBytes,
  type ModelStorage,
} from "./useDownloadedModels";
import styles from "./DownloadedModels.module.css";

type ModelProps = { model: ModelStorage };
function RemovalNotice({ model }: ModelProps) {
  const { t, i18n } = useTranslation("components");
  const { error, receipt } = model;
  if (error)
    return (
      <div className={styles.notice}>
        <InlineMessage variant="danger" title={t(`settings.models.${error}`)} />
        <IconButton size="sm" label={t("common.close")} onClick={model.dismiss}>
          <IconX size={16} />
        </IconButton>
      </div>
    );
  if (!receipt) return null;
  const failures = receipt.failures;
  const removed = receipt.files.filter((file) =>
    receipt.removed.includes(file.id),
  );
  const cancelled =
    failures.length > 0 && failures.every((f) => f.reason === "cancelled");
  const outcome = removed.length
    ? t("settings.models.removed", {
        amount: removed.length,
        size: formatModelBytes(totalBytes(removed), i18n.language),
      })
    : t(cancelled ? "settings.models.cancelled" : "settings.models.notRemoved");
  return (
    <div className={styles.notice}>
      <InlineMessage
        variant={cancelled ? "info" : failures.length ? "warning" : "success"}
        title={outcome}
        detail={
          cancelled || !failures.length
            ? undefined
            : failures.map(({ id, reason }) => (
                <span className={styles.failure} key={id}>
                  {receipt.files.find((m) => m.id === id)?.name} ·{" "}
                  {t(`settings.models.reasons.${reason}`)}
                </span>
              ))
        }
      />
      <IconButton size="sm" label={t("common.close")} onClick={model.dismiss}>
        <IconX size={16} />
      </IconButton>
    </div>
  );
}

function SelectedModels({
  model,
  disabled,
}: ModelProps & { disabled: boolean }) {
  const { t, i18n } = useTranslation("components");
  const { selected, visible } = model;
  const hidden = selected.filter((item) => !visible.includes(item)).length;
  const size = formatModelBytes(totalBytes(selected), i18n.language);
  if (!selected.length) return null;
  return (
    <div className={styles.selection}>
      <div className={styles.description} role="status">
        <strong>
          {t("settings.models.estimate", { amount: selected.length, size })}
        </strong>
        {hidden > 0 && (
          <span className={styles.legacy}>
            {t("settings.models.hidden", { amount: hidden })}
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => model.toggle(selected, false)}
      >
        {t("settings.models.clear")}
      </Button>
      <Button
        size="sm"
        variant="danger"
        disabled={disabled}
        data-modal-initial-focus=""
        iconLeft={<IconTrash size={16} />}
        onClick={() => {
          model.dismiss();
          model.setReview(selected);
        }}
      >
        {t("settings.models.remove")}
      </Button>
    </div>
  );
}

function StorageStatus({
  model,
  settingsDirty,
}: ModelProps & { settingsDirty?: boolean }) {
  const { t } = useTranslation("components");
  const {
    inventory: { incomplete, busy },
    state,
  } = model;
  return (
    <>
      {" "}
      {state === "error" && (
        <InlineMessage
          variant="danger"
          title={t("settings.models.listFailed")}
        />
      )}
      {incomplete && (
        <InlineMessage
          variant="warning"
          title={t("settings.models.incomplete")}
        />
      )}
      {busy && <InlineMessage title={t("settings.models.busy")} />}
      {settingsDirty && <InlineMessage title={t("settings.models.dirty")} />}
    </>
  );
}

export function DownloadedModelsPanel({
  model,
  settingsDirty,
  disabled,
}: ModelProps & { disabled: boolean; settingsDirty?: boolean }) {
  const { t, i18n } = useTranslation("components");
  const {
    inventory: { items, busy },
    state,
  } = model;
  const { panelId, tabId } = settingsPageIds("models");
  const size = formatModelBytes(totalBytes(items), i18n.language);
  const available = formatModelBytes(
    totalBytes(items.filter(canRemove)),
    i18n.language,
  );
  const blocked = disabled || busy || state !== "ready";
  return (
    <div
      role="tabpanel"
      id={panelId}
      aria-labelledby={tabId}
      className={styles.panel}
    >
      <div className={styles.body} aria-busy={state === "loading"}>
        <SectionHeader
          title={
            items.length
              ? t("settings.models.summary", { amount: items.length, size })
              : t("settings.tabs.models")
          }
          description={
            items.length
              ? t("settings.models.available", { size: available })
              : undefined
          }
          actions={
            <Button
              size="sm"
              iconLeft={<IconRefresh size={16} />}
              disabled={state === "loading"}
              onClick={() => void model.refresh()}
            >
              {t("settings.models.refresh")}
            </Button>
          }
        />
        <RemovalNotice model={model} />
        <StorageStatus model={model} settingsDirty={settingsDirty} />
        {items.length > 0 ? (
          <>
            <ModelTools model={model} />
            <DownloadedModelList model={model} disabled={blocked} />
          </>
        ) : (
          state !== "error" && (
            <div className={styles.empty} role="status">
              {t(
                state === "loading"
                  ? "settings.models.loading"
                  : "settings.models.empty",
              )}
            </div>
          )
        )}
      </div>
      <SelectedModels model={model} disabled={blocked} />
    </div>
  );
}

function VerificationProgress({ model }: ModelProps) {
  const { t, i18n } = useTranslation("components");
  const {
    progressCurrent: value,
    progressTotal: max,
    cancellable,
  } = model.activity ?? {};
  const label = t(
    cancellable === false
      ? "settings.models.removing"
      : "settings.models.verifying",
  );
  return (
    <div className={styles.progress}>
      <span role="status">
        {label}
        {max
          ? ` · ${formatModelBytes(value ?? 0, i18n.language)} / ${formatModelBytes(max, i18n.language)}`
          : null}
      </span>
      <ProgressBar
        label={label}
        mode={max ? "determinate" : "indeterminate"}
        value={value}
        max={max}
      />
      {model.error === "cancelFailed" && (
        <InlineMessage
          variant="danger"
          title={t("settings.models.cancelFailed")}
        />
      )}
    </div>
  );
}

export function ModelRemovalReview({ model }: ModelProps) {
  const { t, i18n } = useTranslation("components");
  const { review = [], running, activity } = model;
  const size = formatModelBytes(totalBytes(review), i18n.language);
  return (
    <Modal
      size="md"
      title={t("settings.models.review")}
      onClose={() => void model.cancel()}
      closeDisabled={running}
      footer={
        <ModelRemovalActions
          running={running}
          cancellable={activity?.status === "running" && activity.cancellable}
          onCancel={() => void model.cancel()}
          onConfirm={() => void model.submit()}
        />
      }
    >
      <SectionHeader
        title={t("settings.models.estimate", { amount: review.length, size })}
        description={t("settings.models.warning")}
      />
      {running && <VerificationProgress model={model} />}
      <ul className={styles.review}>
        {review.map((file) => (
          <li key={file.id}>
            <div className={styles.rowTop}>
              <ModelDescription file={file} />
              <span className={styles.size}>
                {formatModelBytes(file.bytes, i18n.language)}
              </span>
            </div>
            <span className={styles.path}>{file.path}</span>
            {file.legacy && !file.availableInPreset && (
              <span className={styles.legacy}>
                {t("settings.models.retired")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
