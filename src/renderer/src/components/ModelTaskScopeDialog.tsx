import React from "react";
import { useTranslation } from "react-i18next";
import {
  IconAlertCircle,
  IconChevronRight,
  IconCircleCheck,
  IconClock,
  IconChecks,
  IconPlayerPlay,
  IconStack2,
} from "@tabler/icons-react";
import { readSelectedPageNumbers } from "../hooks/translationChapterSelections";
import {
  countScopePages,
  chapterPageGroups,
  scopeTotals,
  type ModelTaskScope,
} from "../hooks/modelTaskScope";
import type { TaskChapter } from "../hooks/modelTaskQueue";
import {
  pageRangeLabel,
  taskChapterLabel,
  taskScopeLabels,
  workflowEffectSummary,
} from "./modelTaskScopeLabels";
import { OverflowTooltipText } from "./ui/OverflowTooltipText";
import { Modal } from "./ui/Modal";
import { useEscapeStackEntry } from "./ui/popupStack";
import styles from "./ModelTaskScopeDialog.module.css";

export function ModelTaskScopeDialog({
  scope,
  onClose,
}: {
  scope: ModelTaskScope;
  onClose: () => void;
}) {
  const { t } = useTranslation("components");
  useEscapeStackEntry(true);
  const waiting = scope.status === "waiting";
  const chapters = usePagePositions(scope);
  const list = React.useRef<HTMLOListElement>(null);
  React.useLayoutEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-current="step"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <Modal
      title={t(waiting ? "taskScope.waitingTitle" : "taskScope.title")}
      width="min(680px, 100%)"
      maxHeight="690px"
      closeOnBackdrop
      onClose={onClose}
      bodyLayout="bare"
      bodyClassName={styles.body}
    >
      <ScopeSummary scope={scope} />
      <ol className={styles.list} ref={list}>
        {chapters.map((chapter) => (
          <ChapterScopeRow key={chapter.id} chapter={chapter} scope={scope} />
        ))}
      </ol>
    </Modal>
  );
}

function ScopeSummary({ scope }: { scope: ModelTaskScope }) {
  const { t } = useTranslation("components");
  const { chapters } = scope;
  const waiting = scope.status === "waiting";
  const { steps, action } = taskScopeLabels(t, scope);
  const { total, done, remaining, failed } = scopeTotals(scope);
  return (
    <div className={styles.summary}>
      <div className={styles.heading}>
        <h3>
          <OverflowTooltipText
            className={styles.workTitle}
            content={scope.workTitle || action}
          >
            {scope.workTitle || action}
          </OverflowTooltipText>
        </h3>
        <span className={styles.total}>
          {t("taskScope.chapters", { count: chapters.length })}
          {total !== undefined &&
            " · " + t("modelQueue.pages", { count: total })}
        </span>
      </div>
      <div className={styles.steps}>
        {steps.map((text, index) => (
          <span key={scope.stages[index]} className={styles.step}>
            {index > 0 && <IconChevronRight size={13} aria-hidden="true" />}
            <span data-current={scope.active?.stage === scope.stages[index]}>
              {text}
              {scope.stages[index] === "sfx" &&
                scope.lettering &&
                " · " + workflowEffectSummary(t, scope)}
            </span>
          </span>
        ))}
      </div>
      {!waiting && (
        <div className={styles.counts}>
          <Status
            kind="done"
            text={t("taskScope.doneCount", { count: done })}
          />
          {remaining !== undefined && (
            <Status
              kind="waiting"
              text={t("taskScope.leftCount", { count: remaining })}
            />
          )}
          {failed > 0 && (
            <Status
              kind="failed"
              text={t("taskScope.issueCount", { count: failed })}
            />
          )}
        </div>
      )}
    </div>
  );
}

const icons = {
  done: IconCircleCheck,
  running: IconPlayerPlay,
  processed: IconChecks,
  waiting: IconClock,
  failed: IconAlertCircle,
  selected: IconStack2,
};

function Status({ kind, text }: { kind: keyof typeof icons; text: string }) {
  const Icon = icons[kind];
  return (
    <span className={styles.status} data-kind={kind}>
      <Icon size={16} aria-hidden="true" />
      {text}
    </span>
  );
}

function ChapterScope({
  scope,
  chapter,
}: {
  scope: ModelTaskScope;
  chapter: TaskChapter;
}) {
  const { t } = useTranslation("components");
  const active =
    scope.active?.chapterId === chapter.id ? scope.active : undefined;
  const waiting = scope.status === "waiting";
  const count = countScopePages(chapter);
  const status = waiting ? "selected" : active ? "running" : "waiting";
  const stage = active
    ? t(`pageList.timing.workflow.stages.${active.stage}`)
    : "";
  const rows = chapterPageGroups(scope, chapter);
  return (
    <li className={styles.chapter} aria-current={active ? "step" : undefined}>
      <div className={styles.chapterTitle}>
        <strong>{chapter.title}</strong>
        {active ? (
          <span className={styles.active}>{stage}</span>
        ) : (
          count !== undefined && <span>{t("modelQueue.pages", { count })}</span>
        )}
      </div>
      <div className={styles.groups}>
        {!rows ? (
          <div className={styles.group}>
            <Status kind={status} text={t(`taskScope.${status}`)} />
            <span>
              {active?.page
                ? pageRangeLabel(t, [active.page])
                : taskChapterLabel(t, chapter, true)}
            </span>
          </div>
        ) : (
          rows.map(([kind, pages]) => (
            <div className={styles.group} key={kind}>
              <Status kind={kind} text={t(`taskScope.${kind}`)} />
              <span>{pageRangeLabel(t, pages)}</span>
            </div>
          ))
        )}
      </div>
    </li>
  );
}

// Chapters already in the queue or complete keep their page lists across
// progress updates. Rebuild only changed chapters and the live stage.
const ChapterScopeRow = React.memo(
  ChapterScope,
  (before, after) =>
    before.chapter === after.chapter &&
    before.scope.status === after.scope.status &&
    before.scope.active?.chapterId !== before.chapter.id &&
    after.scope.active?.chapterId !== after.chapter.id,
);

/** Classic selections made in other chapters may have only IDs. Resolve just
 * those while the details are open, without reading an image or the editor. */
function usePagePositions({ entry, chapters }: ModelTaskScope) {
  const [positions, setPositions] = React.useState(new Map<string, number[]>());
  React.useEffect(() => {
    if (!entry) return;
    let closed = false;
    async function load() {
      if (!entry) return;
      for (const chapter of entry.chapters) {
        if (closed) return;
        if (chapter.selectedCount === undefined) continue;
        const selection = entry.task.request.selection.find(
          (item) => item.chapterId === chapter.id,
        );
        if (!selection || !("pageIds" in selection)) continue;
        try {
          const numbers = await readSelectedPageNumbers(
            entry.source.workId,
            chapter.id,
            selection.pageIds,
          );
          if (!closed && numbers.length === selection.pageIds.length)
            setPositions((old) => new Map(old).set(chapter.id, numbers));
        } catch (error) {
          console.error("Could not read selected page positions", error);
        }
      }
    }
    void load();
    return () => {
      closed = true;
    };
  }, [entry]);
  return chapters.map((chapter) => {
    const pages = positions.get(chapter.id);
    return pages && chapter.selectedCount !== undefined
      ? { ...chapter, pages, selectedCount: undefined }
      : chapter;
  });
}
