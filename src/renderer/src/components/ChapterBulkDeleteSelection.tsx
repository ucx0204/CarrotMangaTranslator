import React from "react";
import { useTranslation } from "react-i18next";
import type {
  LibraryChapterSummary,
  LibraryWorkSummary,
} from "../../../shared/libraryTypes";
import type { ChapterBulkDeleteController } from "../hooks/chapterBulkDeleteTypes";
import type { LibraryReorderActions } from "../hooks/libraryActionTypes";
import { useChapterSelectionDrag } from "./useChapterSelectionDrag";
import { resolveChapterStatusLabel } from "../lib/chapterStatusLabel";
import { Button } from "./ui/Button";
import { InlineMessage } from "./ui/InlineMessage";
import { SelectionCard } from "./ui/SelectionCard";
import styles from "./ChapterBulkDeleteSelection.module.css";

type ChapterBulkDeleteSelectionProps = {
  id?: string;
  heading?: React.ReactNode;
  controller: ChapterBulkDeleteController & { work: LibraryWorkSummary };
  currentChapterId: string | null;
  jobActive: boolean;
  onReorderChapter: LibraryReorderActions["reorderChapterInLibrary"];
};

/** Select chapters of one work for reordering or deletion. */
export function ChapterBulkDeleteSelection({
  id,
  heading,
  controller,
  currentChapterId,
  jobActive,
  onReorderChapter,
}: ChapterBulkDeleteSelectionProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const { work, busy, selectedIds } = controller;
  const canMove =
    !busy && !jobActive && selectedIds.length < work.chapters.length;
  const selected = new Set(selectedIds);
  const failed = failedIds(controller);
  const hintId = React.useId();
  const { rowProps, sectionProps, controlsRef, listRef, moving, countRef } =
    useChapterSelectionDrag(
      work,
      selectedIds,
      busy || jobActive,
      onReorderChapter,
    );
  return (
    <section
      id={id}
      className={styles.body}
      aria-label={t("library.selectChapters")}
      {...sectionProps}
    >
      <div className={styles.selectionControls} ref={controlsRef}>
        {heading}
        <SelectionActions controller={controller} jobActive={jobActive} />
        <BulkDeleteToolbar
          controller={controller}
          moving={moving}
          countRef={countRef}
        />
        {jobActive || (canMove && selected.size > 0) ? (
          <p id={hintId} className={styles.footerNote}>
            {t(
              jobActive
                ? "chapterBulkDelete.jobActive"
                : "chapterBulkDelete.moveHint",
            )}
          </p>
        ) : null}
      </div>
      <BulkDeleteNotices controller={controller} />
      <div
        ref={listRef}
        className={styles.list}
        role="group"
        aria-label={t("chapterBulkDelete.listLabel", { title: work.title })}
        aria-busy={busy || undefined}
      >
        {work.chapters.map((chapter) => (
          <div
            key={chapter.id}
            className={styles.dropRow}
            {...rowProps(chapter.id)}
          >
            <ChapterRow
              chapter={chapter}
              checked={selected.has(chapter.id)}
              current={chapter.id === currentChapterId}
              disabled={busy || jobActive}
              failed={failed.has(chapter.id)}
              onToggle={controller.toggle}
              hintId={canMove && selected.has(chapter.id) ? hintId : undefined}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function SelectionActions({
  controller,
  jobActive,
}: {
  controller: ChapterBulkDeleteController;
  jobActive: boolean;
}) {
  const { t } = useTranslation("components");
  const { busy, selectedIds } = controller;
  const count = selectedIds.length;
  return (
    <div className={styles.toolbarActions}>
      <Button
        size="sm"
        variant="danger"
        disabled={busy || jobActive || count === 0}
        onClick={() => void controller.submit()}
      >
        {busy
          ? t("chapterBulkDelete.deleting")
          : t("chapterBulkDelete.delete", { count })}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={controller.close}
      >
        {t("common.cancel")}
      </Button>
    </div>
  );
}

function BulkDeleteNotices({
  controller,
}: {
  controller: ChapterBulkDeleteController & { work: LibraryWorkSummary };
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const { outcome } = controller;
  return (
    <>
      {outcome?.kind === "partial" ? (
        <InlineMessage
          variant="danger"
          title={t("chapterBulkDelete.partialTitle", {
            deleted: outcome.deleted,
            failed: outcome.failures.length,
          })}
          detail={t("chapterBulkDelete.partialDetail")}
        />
      ) : null}
      {outcome?.kind === "failed" ? (
        <InlineMessage
          variant="danger"
          title={t("chapterBulkDelete.failedTitle")}
          detail={t("chapterBulkDelete.failedDetail")}
        />
      ) : null}
    </>
  );
}

function BulkDeleteToolbar({
  controller,
  moving,
  countRef,
}: {
  controller: ChapterBulkDeleteController & { work: LibraryWorkSummary };
  moving: boolean;
  countRef: React.Ref<HTMLSpanElement>;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const { busy, selectedIds, work } = controller;
  const pages = work.chapters
    .filter((chapter) => selectedIds.includes(chapter.id))
    .reduce((total, chapter) => total + chapter.pageCount, 0);
  const allSelected =
    work.chapters.length > 0 && selectedIds.length === work.chapters.length;
  return (
    <div className={styles.toolbar}>
      <span
        className={styles.count}
        aria-live="polite"
        ref={countRef}
        data-moving={moving || undefined}
      >
        <span aria-hidden={moving}>
          {t("chapterBulkDelete.selection", {
            count: selectedIds.length,
            total: work.chapters.length,
            pages,
          })}
        </span>
        {moving && (
          <span>
            {t("chapterBulkDelete.moving", { count: selectedIds.length })}
          </span>
        )}
      </span>
      <div className={styles.toolbarActions}>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || allSelected}
          onClick={() => controller.setAll(true)}
        >
          {t("common.selectAll")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || selectedIds.length === 0}
          onClick={() => controller.setAll(false)}
        >
          {t("common.clearAll")}
        </Button>
      </div>
    </div>
  );
}

function ChapterRow({
  chapter,
  checked,
  current,
  disabled,
  failed,
  onToggle,
  hintId,
}: {
  chapter: LibraryChapterSummary;
  checked: boolean;
  current: boolean;
  disabled: boolean;
  failed: boolean;
  onToggle: ChapterBulkDeleteController["toggle"];
  hintId?: string;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const shiftRef = React.useRef(false);
  return (
    <SelectionCard
      className={styles.row}
      variant="row"
      inputType="checkbox"
      inputAriaDescribedBy={hintId}
      checked={checked}
      disabled={disabled}
      inputAriaLabel={t("chapterBulkDelete.selectChapter", {
        title: chapter.title,
      })}
      inputOnClick={(event) => {
        shiftRef.current = event.shiftKey;
      }}
      onChange={(next) => {
        onToggle(chapter.id, next, shiftRef.current);
        shiftRef.current = false;
      }}
    >
      <span className={styles.rowText}>
        <span className={styles.rowTitle} title={chapter.title}>
          {chapter.title}
        </span>
        <small className={styles.rowMeta}>
          {t("common.pageCount", { count: chapter.pageCount })} ·{" "}
          {resolveChapterStatusLabel(chapter.status, t)}
        </small>
      </span>
      {failed ? (
        <span className={styles.tag} data-tone="danger">
          {t("chapterBulkDelete.failedTag")}
        </span>
      ) : current ? (
        <span className={styles.tag}>{t("chapterBulkDelete.currentTag")}</span>
      ) : null}
    </SelectionCard>
  );
}

function failedIds(controller: ChapterBulkDeleteController): Set<string> {
  return new Set(
    controller.outcome?.kind === "partial"
      ? controller.outcome.failures.map((failure) => failure.chapterId)
      : [],
  );
}
