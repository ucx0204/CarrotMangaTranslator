import React from "react";
import { useTranslation } from "react-i18next";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { TriState } from "../lib/translationSelection";
import { usePageThumbnail, type ObservePageThumbnail } from "./pageThumbnails";
import styles from "./ChapterPagePicker.module.css";
import { CheckboxField } from "./ui/CheckboxField";
import {
  PageThumbSelectionCard,
  type PageThumbSelectionState,
  type PageThumbToggleInteraction,
} from "./PageThumbSelectionCard";

export const PageThumb = React.memo(function PageThumb({
  page,
  index,
  checked,
  current = false,
  selectionState,
  selectionTooltip,
  showTranslatedStatus = true,
  observeThumbnail,
  onToggle,
}: {
  page: MangaPage;
  index: number;
  checked: boolean;
  current?: boolean;
  selectionState?: PageThumbSelectionState;
  selectionTooltip?: string;
  showTranslatedStatus?: boolean;
  observeThumbnail: ObservePageThumbnail | null;
  onToggle: (interaction: PageThumbToggleInteraction, pageId: string) => void;
}): React.JSX.Element {
  const done = showTranslatedStatus && page.analysisStatus === "completed";
  const selection = {
    checked,
    current,
    onToggle: (interaction: PageThumbToggleInteraction) =>
      onToggle(interaction, page.id),
    selectionState,
    selectionTooltip,
  };
  if (!observeThumbnail) {
    return (
      <PageThumbSelectionCard
        {...selection}
        variant="row"
        className={styles.pageRow}
      >
        <PageFileLabel
          name={page.name}
          index={index}
          current={current}
          done={done}
          resume={selectionState === "resume"}
        />
      </PageThumbSelectionCard>
    );
  }
  return (
    <PageThumbSelectionCard
      {...selection}
      className={[
        "translate-page-thumb",
        done ? "done" : "",
        current ? "current" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <ThumbnailImage
        page={page}
        observeThumbnail={observeThumbnail}
        done={done}
      />
      <span className="translate-page-thumb-cap" title={page.name}>
        <span className="translate-page-thumb-no" aria-hidden="true">
          #{index + 1}
        </span>
        <span className="translate-page-thumb-name">{page.name}</span>
      </span>
    </PageThumbSelectionCard>
  );
});

function PageFileLabel({
  name,
  index,
  current,
  done,
  resume,
}: {
  name: string;
  index: number;
  current: boolean;
  done: boolean;
  resume: boolean;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <>
      <span className={styles.pageNumber} aria-hidden="true">
        #{index + 1}
      </span>
      <span className={styles.fileName} title={name}>
        {name}
      </span>
      {(current || done || resume) && (
        <span className={styles.pageStatus}>
          {current && (
            <span className={styles.current}>
              {t("chapterPicker.currentPage")}
            </span>
          )}
          {done && (
            <span className={styles.done}>{t("chapterPicker.translated")}</span>
          )}
          {resume && <span>{t("chapterPicker.resume")}</span>}
        </span>
      )}
    </>
  );
}

function ThumbnailImage({
  page,
  observeThumbnail,
  done,
}: {
  page: MangaPage;
  observeThumbnail: ObservePageThumbnail;
  done: boolean;
}): React.JSX.Element {
  const {
    frameRef,
    state: loadState,
    markLoaded,
    markErrored,
  } = usePageThumbnail<HTMLSpanElement>(page, observeThumbnail);
  const { t } = useTranslation("components");
  const url = loadState.url;
  return (
    <span
      ref={frameRef}
      className="translate-page-thumb-img"
      data-image-state={loadState.status}
      aria-busy={loadState.status === "loading" || undefined}
    >
      {loadState.status === "error" ? (
        <span
          className="translate-page-thumb-error"
          role="img"
          aria-label={t("chapterPicker.thumbnailLoadFailed")}
        >
          {t("chapterPicker.thumbnailLoadFailed")}
        </span>
      ) : url ? (
        <img
          src={url}
          alt={page.name}
          loading="lazy"
          draggable={false}
          onLoad={() => markLoaded(url)}
          onError={() => markErrored(url)}
        />
      ) : (
        <span className="translate-page-thumb-skeleton" aria-hidden="true" />
      )}
      {done ? (
        <span
          className="translate-page-thumb-badge"
          aria-label={t("chapterPicker.translated")}
        >
          ✓
        </span>
      ) : null}
    </span>
  );
}

export function TriCheckbox({
  state,
  label,
  onChange,
}: {
  state: TriState;
  label: string;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  return (
    <CheckboxField
      className="translate-chapter-check"
      ariaLabel={label}
      checked={state === "all"}
      indeterminate={state === "some"}
      onCheckedChange={onChange}
    />
  );
}
