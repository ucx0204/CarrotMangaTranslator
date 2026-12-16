import React from "react";
import { useTranslation } from "react-i18next";
import {
  removeRegion,
  type RegionBatchControls,
} from "../lib/regionBatchSelection";
import { Button } from "./ui/Button";
import { RegionSelectionOverlay } from "./ui/RegionSelectionOverlay";
import styles from "./RegionBatchBar.module.css";

export function RegionBatchBar({
  selection,
  disabled,
  change,
  run,
}: RegionBatchControls) {
  const { t } = useTranslation("components");
  const { items, summary } = selection;
  const title = summary
    ? t("regionBatch.summary", summary)
    : t("regionBatch.title");
  const numbers = items.map((item) => item.number).join(", ");
  return (
    <section className={styles.bar} aria-label={title}>
      <div className={styles.info} role="status">
        <strong>{title}</strong>
        {summary?.failed ? (
          <span className={styles.failed}>
            {t("regionBatch.failed", { numbers })}
          </span>
        ) : !summary ? (
          <span>{t("regionBatch.hint")}</span>
        ) : null}
        {summary?.empty ? (
          <span>{t("regionBatch.empty", { count: summary.empty })}</span>
        ) : null}
      </div>
      <RegionBatchActions
        selection={selection}
        disabled={disabled}
        change={change}
        run={run}
      />
    </section>
  );
}

function RegionBatchActions({
  selection,
  disabled,
  change,
  run,
}: RegionBatchControls) {
  const { t } = useTranslation("components");
  const { items, selectedId, summary } = selection;
  return (
    <div className={styles.actions}>
      {!summary && (
        <>
          <Button
            size="sm"
            disabled={disabled || !selectedId}
            onClick={() => change(removeRegion(selection, selectedId))}
          >
            {t("regionBatch.remove")}
          </Button>
          <Button
            size="sm"
            disabled={disabled || !items.length}
            onClick={() => change(removeRegion(selection, items.at(-1)?.id))}
          >
            {t("regionBatch.undo")}
          </Button>
          <Button
            size="sm"
            disabled={disabled || !items.length}
            onClick={() =>
              change({ ...selection, items: [], selectedId: null })
            }
          >
            {t("regionBatch.clear")}
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={!!selection.pending}
        onClick={() => change(null)}
      >
        {t("regionBatch.close")}
      </Button>
      {(!summary || !!summary.failed) && (
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || !items.length}
          onClick={() => void run()}
        >
          {summary
            ? t("regionBatch.retry")
            : t("regionBatch.translate", { count: items.length })}
        </Button>
      )}
    </div>
  );
}
export function RegionBatchOverlays({
  selection,
  disabled,
  change,
}: RegionBatchControls) {
  const { t } = useTranslation("components");
  return (
    <>
      {selection.items.map((item) => (
        <RegionSelectionOverlay
          key={item.id}
          regionId={item.id}
          bbox={item.bbox}
          label={t("regionBatch.region", { number: item.number })}
          selected={selection.selectedId === item.id}
          disabled={disabled}
          targetProps={{
            onClick: () => change({ ...selection, selectedId: item.id }),
          }}
          resizeProps={() => ({})}
        >
          <span className={styles.number}>{item.number}</span>
        </RegionSelectionOverlay>
      ))}
    </>
  );
}
