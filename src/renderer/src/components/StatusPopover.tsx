import React from "react";
import { AppUpdateStatus } from "./AppUpdateSection";
import { hasAppUpdateNews, useAppUpdate } from "../hooks/useAppUpdate";
import { IconBug, IconRefresh, IconTrash, IconX } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import type { JobState } from "../../../shared/jobTypes";
import type { CompletionSoundPreferences } from "../hooks/useCompletionSound";
import { IconButton } from "./ui/IconButton";
import { Button } from "./ui/Button";
import type { AppOperationActivityEvent } from "../../../shared/appOperationTypes";
import type { StatusCenterHistoryEntry } from "../lib/statusCenterHistoryStore";
import { StatusJobHistory } from "./StatusPopoverDetails";
import { ConcurrentTaskStatus } from "./ConcurrentTaskStatus";
import { ModelTaskList, RunningTaskTitle } from "./ModelTaskList";
import { useModelTaskScopeDialog } from "./useModelTaskScopeDialog";
import { CompletionSoundControl } from "./CompletionSoundControl";
import type { StatusLogContext, StatusLogEntry } from "../hooks/useStatusLog";
import {
  useStatusCenterFrame,
  type StatusCenterFrame,
} from "../hooks/useStatusCenterTasks";
import { ControlTooltip } from "./ui/ControlTooltip";
import styles from "./StatusPopover.module.css";

const STATUS_LOG_BATCH_SIZE = 16;
const STATUS_LOG_BOTTOM_THRESHOLD_PX = 8;
const STATUS_LOG_ROWS = 5;

export type StatusFailedPage = {
  id: string;
  name: string;
  error?: string;
};

type StatusPopoverProps = StatusCenterFrame & {
  id: string;
  operationActivity?: AppOperationActivityEvent | null;
  completionSoundMuted: boolean;
  completionSoundVolume: number;
  completionSoundTranslationMuted: boolean;
  completionSoundSoundEffectMuted: boolean;
  completionSoundSourceErasingMuted: boolean;
  completionSoundResearchMuted: boolean;
  completionSoundFailureMuted: boolean;
  onCancelJob: () => void;
  onCancelOperation?: () => void;
  onClear: () => void;
  onCompletionSoundChange: (preferences: CompletionSoundPreferences) => void;
  onClose: () => void;
  onOpenExport?: () => void;
  onOpenErrorReport?: () => void;
  onRetryPage?: (pageId: string) => void;
  onReviewResults?: () => void;
  failedPages?: StatusFailedPage[];
  jobHistory?: StatusCenterHistoryEntry[];
};

export function StatusPopover({
  id,
  operationActivity = null,
  completionSoundMuted,
  completionSoundVolume,
  completionSoundTranslationMuted,
  completionSoundSoundEffectMuted,
  completionSoundSourceErasingMuted,
  completionSoundResearchMuted,
  completionSoundFailureMuted,
  onCancelJob,
  onCancelOperation,
  onClear,
  onCompletionSoundChange,
  onClose,
  onOpenExport,
  onOpenErrorReport,
  onRetryPage,
  onReviewResults,
  failedPages = [],
  jobHistory = [],
  ...progress
}: StatusPopoverProps): React.JSX.Element {
  const {
    statusEntries: entries,
    currentLine,
    ...display
  } = useStatusCenterFrame(progress);
  const scope = useModelTaskScopeDialog(display.taskController);
  const statusEntries = usePreviousEntries(entries, currentLine);
  const titleId = React.useId();
  const updateVisible = hasAppUpdateNews(useAppUpdate());
  const soundPreferences = {
    muted: completionSoundMuted,
    volume: completionSoundVolume,
    translationMuted: completionSoundTranslationMuted,
    soundEffectMuted: completionSoundSoundEffectMuted,
    sourceErasingMuted: completionSoundSourceErasingMuted,
    researchMuted: completionSoundResearchMuted,
    failureMuted: completionSoundFailureMuted,
  };
  return (
    <section
      id={id}
      className={`status-popover ${scope.hasQueue ? styles.queued : ""}`}
      aria-controls={scope.dialogId}
      aria-labelledby={titleId}
      role="region"
    >
      <StatusPopoverHeader
        titleId={titleId}
        statusCount={statusEntries.length}
        historyCount={jobHistory.length}
        soundPreferences={soundPreferences}
        onClear={onClear}
        onCompletionSoundChange={onCompletionSoundChange}
        onClose={onClose}
        onOpenErrorReport={onOpenErrorReport}
      />
      <AppUpdateStatus />
      <RunningTaskTitle scope={scope.current} openScope={scope.open} />
      <ConcurrentTaskStatus
        {...display}
        hideIdle={updateVisible}
        operationActivity={operationActivity}
        onCancelJob={onCancelJob}
        onCancelOperation={onCancelOperation}
        onOpenExport={onOpenExport}
        onReviewResults={onReviewResults}
      />
      <ModelTaskList fallbackId={titleId} openScope={scope.open} />
      {scope.dialog}
      <FailedPageList pages={failedPages} onRetryPage={onRetryPage} />
      <StatusJobHistory entries={jobHistory} />
      <StatusPopoverLog
        {...statusLogProps(display.jobState, statusEntries, scope.hasQueue)}
      />
    </section>
  );
}

function usePreviousEntries(entries: StatusLogEntry[], currentLine?: string) {
  return React.useMemo(
    () => removeCurrentStatusEntry(entries, currentLine),
    [entries, currentLine],
  );
}

function removeCurrentStatusEntry(
  entries: StatusLogEntry[],
  currentLine: string | undefined,
): StatusLogEntry[] {
  const current = currentLine?.trim();
  if (!current) return entries;
  const index = entries.findIndex((entry) => entry.message.trim() === current);
  return index < 0 ? entries : entries.filter((_, i) => i !== index);
}

function statusLogProps(
  job: JobState,
  entries: StatusLogEntry[],
  hasQueue: boolean,
) {
  const active = ["starting", "running", "cancelling"].includes(job.status);
  if (active && job.kind === "internet-research" && job.research)
    return { hasQueue, entries: [], workflowActive: false };
  return {
    hasQueue,
    entries,
    workflowActive: active && Boolean(job.workflowProgress),
  };
}

function StatusPopoverHeader({
  titleId,
  statusCount,
  historyCount,
  soundPreferences,
  onClear,
  onCompletionSoundChange,
  onClose,
  onOpenErrorReport,
}: {
  titleId: string;
  statusCount: number;
  historyCount: number;
  soundPreferences: Required<CompletionSoundPreferences>;
  onClear: () => void;
  onCompletionSoundChange: (preferences: CompletionSoundPreferences) => void;
  onClose: () => void;
  onOpenErrorReport?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <header>
      <div>
        <h2 id={titleId} tabIndex={-1}>
          {t("statusDock.title")}
        </h2>
        {statusCount > 0 ? (
          <span>{t("statusDock.recentCount", { count: statusCount })}</span>
        ) : null}
      </div>
      <div className="status-popover-actions">
        <CompletionSoundControl
          preferences={soundPreferences}
          onChange={onCompletionSoundChange}
        />
        {onOpenErrorReport ? (
          <IconButton
            size="sm"
            label={t("statusDock.reportProblem")}
            title={t("statusDock.reportProblem")}
            onClick={onOpenErrorReport}
          >
            <IconBug size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
        <IconButton
          size="sm"
          label={t("statusDock.clear")}
          title={t("statusDock.clear")}
          disabled={statusCount + historyCount === 0}
          onClick={onClear}
        >
          <IconTrash size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          size="sm"
          label={t("statusDock.close")}
          title={t("statusDock.close")}
          onClick={onClose}
        >
          <IconX size={16} aria-hidden="true" />
        </IconButton>
      </div>
    </header>
  );
}

function FailedPageList({
  onRetryPage,
  pages,
}: {
  onRetryPage?: (pageId: string) => void;
  pages: StatusFailedPage[];
}): React.JSX.Element | null {
  const { t } = useTranslation("components");
  if (!pages.length) return null;
  return (
    <section
      className="status-failed-pages"
      aria-label={t("statusDock.failedPages")}
    >
      <header>
        <h3>{t("statusDock.failedPages")}</h3>
        <span>{pages.length}</span>
      </header>
      <ul>
        {pages.map((page) => (
          <li key={page.id}>
            <div>
              <strong>{page.name}</strong>
              {page.error ? <small>{page.error}</small> : null}
            </div>
            {onRetryPage ? (
              <Button
                size="sm"
                iconLeft={<IconRefresh size={14} aria-hidden="true" />}
                onClick={() => onRetryPage(page.id)}
              >
                {t("statusDock.retryPage")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const StatusPopoverLog = React.memo(function StatusPopoverLog({
  entries,
  workflowActive,
  hasQueue,
}: {
  hasQueue: boolean;
  entries: StatusLogEntry[];
  workflowActive: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation("components");

  const [visibleCount, setVisibleCount] = React.useState(STATUS_LOG_BATCH_SIZE);
  // This popover grows upwards. Keep the initial viewport during a page run
  // so the first log entries cannot move the progress or cancel controls.
  const [openingRows] = React.useState(() =>
    Math.min(STATUS_LOG_ROWS, Math.max(3, entries.length)),
  );
  const rows = workflowActive ? openingRows : STATUS_LOG_ROWS;
  React.useEffect(() => {
    if (entries.length === 0) {
      setVisibleCount(STATUS_LOG_BATCH_SIZE);
    }
  }, [entries.length]);
  if (!workflowActive && entries.length === 0) return null;
  const visibleEntries = entries.slice(0, visibleCount);
  const occurrences = new Map<string, number>();
  const hasOlderLines = visibleCount < entries.length;
  const scrollable = visibleEntries.length > rows;
  const loadOlderLinesAtBottom = (event: React.UIEvent<HTMLDivElement>) => {
    const log = event.currentTarget;
    const distanceFromBottom =
      log.scrollHeight - log.scrollTop - log.clientHeight;
    if (!hasOlderLines || distanceFromBottom > STATUS_LOG_BOTTOM_THRESHOLD_PX) {
      return;
    }
    setVisibleCount((current) =>
      Math.min(entries.length, current + STATUS_LOG_BATCH_SIZE),
    );
  };
  return (
    <section
      className={
        hasQueue
          ? `status-log-section ${styles.withQueue}`
          : "status-log-section"
      }
      aria-label={t("statusDock.statusHistory")}
    >
      <div className="status-log-section-heading">
        <h3>{t("statusDock.statusHistory")}</h3>
      </div>
      <div
        className={`status-popover-log ${scrollable ? "scrollable" : ""}`}
        style={
          workflowActive
            ? { height: `calc(var(--status-log-row-height) * ${rows})` }
            : undefined
        }
        role="log"
        aria-live="off"
        data-visible-limit={rows}
        data-loaded-count={visibleEntries.length}
        onScroll={loadOlderLinesAtBottom}
      >
        {visibleEntries.length === 0 && (
          <span className={styles.emptyLog}>{t("status.empty")}</span>
        )}
        {visibleEntries.map((entry) => {
          const key = JSON.stringify([entry.context?.chapterId, entry.message]);
          const occurrence = occurrences.get(key) ?? 0;
          occurrences.set(key, occurrence + 1);
          return (
            <p key={`${key}-${occurrence}`}>
              <span className="status-log-message">{entry.message}</span>
              <StatusLogContextLabel context={entry.context} />
            </p>
          );
        })}
      </div>
    </section>
  );
});

function StatusLogContextLabel({
  context,
}: {
  context?: StatusLogContext;
}): React.JSX.Element | null {
  if (!context) return null;
  const label = `· ${context.chapterTitle}`;
  if (!context.workTitle) {
    return <span className="status-log-context-label">{label}</span>;
  }
  return (
    <ControlTooltip
      className="status-log-context-tooltip"
      content={context.workTitle}
      placement="left"
    >
      <span className="status-log-context-label" tabIndex={0}>
        {label}
      </span>
    </ControlTooltip>
  );
}
