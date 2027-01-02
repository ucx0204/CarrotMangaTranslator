import React from "react";
import { useAppUpdateNotice } from "../hooks/useAppUpdate";
import { IconBell } from "@tabler/icons-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { JobState } from "../../../shared/jobTypes";
import { isTerminalJobStatus } from "../../../shared/jobContracts";
import type { ProgressSnapshot } from "../lib/jobProgress";
import type { CompletionSoundPreferences } from "../hooks/useCompletionSound";
import type { AppOperationActivityEvent } from "../../../shared/appOperationTypes";
import {
  formatAppOperationActivity,
  isAppOperationActive,
} from "../lib/appOperationPresentation";
import { IconButton } from "./ui/IconButton";
import { usePopupController } from "./ui/usePopupController";
import { StatusPopover, type StatusFailedPage } from "./StatusPopover";
import type { StatusCenterHistoryEntry } from "../lib/statusCenterHistoryStore";
import { useStatusJobHistory } from "../hooks/useStatusJobHistory";
import { OPEN_STATUS_CENTER_EVENT } from "../lib/statusCenterEvents";
import type { StatusLogEntry } from "../hooks/useStatusLog";
import { useStatusCenterTasks } from "../hooks/useStatusCenterTasks";
import { ModelTaskQueueContext } from "../hooks/modelTaskQueue";
import styles from "./StatusPopover.module.css";

type StatusDockButtonProps = {
  jobState: JobState;
  progressSnapshot: ProgressSnapshot | null;
  showProgressBar: boolean;
  statusEntries?: StatusLogEntry[];
  statusLines: string[];
  completionSoundMuted?: boolean;
  completionSoundVolume?: number;
  completionSoundTranslationMuted?: boolean;
  completionSoundSoundEffectMuted?: boolean;
  completionSoundSourceErasingMuted?: boolean;
  completionSoundResearchMuted?: boolean;
  completionSoundFailureMuted?: boolean;
  onCancelJob: () => void;
  operationActivity?: AppOperationActivityEvent | null;
  onCancelOperation?: () => void;
  onClear: () => void;
  onCompletionSoundChange?: (preferences: CompletionSoundPreferences) => void;
  onOpenExport?: () => void;
  onOpenErrorReport?: () => void;
  onRetryPage?: (pageId: string) => void;
  onReviewResults?: () => void;
  failedPages?: StatusFailedPage[];
};

// eslint-disable-next-line max-lines-per-function -- popup focus, unread state, completion controls, and result actions share one dock lifecycle
export function StatusDockButton({
  jobState,
  progressSnapshot,
  showProgressBar,
  statusEntries,
  statusLines,
  completionSoundMuted = true,
  completionSoundVolume = 0.55,
  completionSoundTranslationMuted,
  completionSoundSoundEffectMuted,
  completionSoundSourceErasingMuted,
  completionSoundResearchMuted,
  completionSoundFailureMuted,
  onCancelJob,
  operationActivity = null,
  onCancelOperation,
  onClear,
  onCompletionSoundChange = NOOP_COMPLETION_SOUND_CHANGE,
  onOpenExport,
  onOpenErrorReport,
  onRetryPage,
  onReviewResults,
  failedPages = [],
}: StatusDockButtonProps): React.JSX.Element {
  const { t } = useTranslation("components");
  const { t: rendererT } = useTranslation("renderer");
  const popoverId = React.useId();
  const taskController = useStatusCenterTasks(jobState, operationActivity);
  const operationLine = resolveActiveOperationLine(
    operationActivity,
    rendererT,
  );
  const resolvedStatusEntries = React.useMemo(
    () => statusEntries ?? statusLines.map((message) => ({ message })),
    [statusEntries, statusLines],
  );
  const latest = useAppUpdateNotice(
    resolveLatestStatusLine(operationLine, resolvedStatusEntries),
  );
  const {
    closePopover,
    open,
    rootRef,
    setOpen,
    setUnread,
    triggerRef,
    unread,
  } = useStatusDockController(latest);
  const jobHistory = useStatusJobHistory(
    jobState,
    operationActivity,
    rendererT,
    taskController.completed,
  );
  const resultActions = createStatusResultActions({
    onOpenExport,
    onReviewResults,
    onRetryPage,
    setOpen,
  });

  const running = taskController.tasks.some((task) =>
    ["starting", "running", "cancelling"].includes(
      task.job?.status ?? task.operation?.status ?? "",
    ),
  );
  const indicator = running
    ? "running"
    : resolveStatusIndicator(
        jobState,
        operationActivity,
        unread,
        failedPages.length,
      );
  const { caption, tooltip, badge } = useQueueBadge(latest, running);
  return (
    <div className="status-dock" ref={rootRef}>
      <IconButton
        ref={triggerRef}
        data-work-center-handoff-target=""
        className={`status-dock-button ${indicator}`}
        label={[t("statusDock.open"), caption].filter(Boolean).join(" · ")}
        title={tooltip}
        aria-controls={popoverId}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="status-dock-bell" aria-hidden="true">
          <IconBell size={18} />
        </span>
        <span className="status-dock-indicator" aria-hidden="true" />
        {badge}
      </IconButton>
      <span className="visually-hidden" role="status" aria-live="polite">
        {latest ?? jobState.progressText}
      </span>
      {open ? (
        <StatusPopover
          taskController={taskController}
          completionSoundMuted={completionSoundMuted}
          completionSoundVolume={completionSoundVolume}
          completionSoundTranslationMuted={Boolean(
            completionSoundTranslationMuted,
          )}
          completionSoundSoundEffectMuted={Boolean(
            completionSoundSoundEffectMuted,
          )}
          completionSoundSourceErasingMuted={Boolean(
            completionSoundSourceErasingMuted,
          )}
          completionSoundResearchMuted={Boolean(completionSoundResearchMuted)}
          completionSoundFailureMuted={Boolean(completionSoundFailureMuted)}
          id={popoverId}
          jobState={jobState}
          operationActivity={
            isAppOperationActive(operationActivity) ? operationActivity : null
          }
          progressSnapshot={progressSnapshot}
          showProgressBar={showProgressBar}
          statusEntries={resolvedStatusEntries}
          currentLine={operationLine ?? resolveActiveJobLine(jobState)}
          failedPages={failedPages}
          jobHistory={resolveVisibleHistory(jobHistory.entries, jobState)}
          onCancelJob={onCancelJob}
          onCancelOperation={onCancelOperation}
          onClear={() => {
            onClear();
            jobHistory.clear();
            setUnread(false);
          }}
          onCompletionSoundChange={onCompletionSoundChange}
          onClose={() => closePopover(true)}
          onOpenExport={resultActions.onOpenExport}
          onOpenErrorReport={onOpenErrorReport}
          onRetryPage={resultActions.onRetryPage}
          onReviewResults={resultActions.onReviewResults}
        />
      ) : null}
    </div>
  );
}

function resolveVisibleHistory(
  entries: StatusCenterHistoryEntry[],
  jobState: JobState,
): StatusCenterHistoryEntry[] {
  return isTerminalJobStatus(jobState.status)
    ? entries.filter((entry) => entry.id !== jobState.id)
    : entries;
}

function resolveActiveOperationLine(
  activity: AppOperationActivityEvent | null,
  t: TFunction<"renderer">,
): string | undefined {
  return activity && isAppOperationActive(activity)
    ? formatAppOperationActivity(activity, t)
    : undefined;
}

function resolveLatestStatusLine(
  operationLine: string | undefined,
  statusEntries: readonly StatusLogEntry[],
): string | undefined {
  return operationLine ?? statusEntries[0]?.message;
}

function resolveActiveJobLine(jobState: JobState): string | undefined {
  return ["starting", "running", "cancelling"].includes(jobState.status)
    ? jobState.progressText
    : undefined;
}

const NOOP_COMPLETION_SOUND_CHANGE = (
  _preferences: CompletionSoundPreferences,
): void => undefined;

function resolveStatusTooltip(
  latest: string | undefined,
  t: TFunction<"components">,
): string {
  return latest
    ? t("statusDock.latest", { line: latest })
    : t("statusDock.open");
}

function createStatusResultActions({
  onOpenExport,
  onReviewResults,
  onRetryPage,
  setOpen,
}: {
  onOpenExport?: () => void;
  onReviewResults?: () => void;
  onRetryPage?: (pageId: string) => void;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
}): {
  closeAfter: (action?: () => void) => (() => void) | undefined;
  onOpenExport?: () => void;
  onReviewResults?: () => void;
  onRetryPage?: (pageId: string) => void;
} {
  const closeAfter = (action?: () => void): (() => void) | undefined =>
    action
      ? () => {
          action();
          setOpen(false);
        }
      : undefined;
  return {
    closeAfter,
    onOpenExport: closeAfter(onOpenExport),
    onReviewResults: closeAfter(onReviewResults),
    onRetryPage: onRetryPage
      ? (pageId) => {
          onRetryPage(pageId);
          setOpen(false);
        }
      : undefined,
  };
}

function useStatusDockController(latest: string | undefined) {
  const previousLatestRef = React.useRef<string | undefined>(undefined);
  const [open, setOpen] = React.useState(false);
  const [unread, setUnread] = React.useState(false);
  const {
    close: closePopover,
    rootRef,
    triggerRef,
  } = usePopupController({
    initialFocus: false,
    isInsidePopup: isStatusChildSurfaceTarget,
    open,
    onOpenChange: setOpen,
  });

  React.useEffect(() => {
    if (latest && latest !== previousLatestRef.current && !open) {
      setUnread(true);
    }
    previousLatestRef.current = latest;
  }, [latest, open]);
  React.useEffect(() => {
    if (open) setUnread(false);
  }, [open]);
  React.useEffect(() => {
    const openStatusCenter = (): void => setOpen(true);
    window.addEventListener(OPEN_STATUS_CENTER_EVENT, openStatusCenter);
    return () =>
      window.removeEventListener(OPEN_STATUS_CENTER_EVENT, openStatusCenter);
  }, []);
  return {
    closePopover,
    open,
    rootRef,
    setOpen,
    setUnread,
    triggerRef,
    unread,
  };
}

function isStatusChildSurfaceTarget(target: Node, root: HTMLElement): boolean {
  const element = target instanceof Element ? target : target.parentElement;
  if (element?.closest(".status-sound-popover")) return true;
  return [...root.querySelectorAll("[aria-controls]")].some((control) =>
    control
      .getAttribute("aria-controls")
      ?.split(/\s+/)
      .some((id) => document.getElementById(id)?.contains(target)),
  );
}

function resolveStatusIndicator(
  jobState: JobState,
  operationActivity: AppOperationActivityEvent | null,
  unread: boolean,
  failedPageCount: number,
): string {
  if (failedPageCount > 0) return "failed";
  if (jobState.status === "failed") return "failed";
  if (jobState.status === "partial") return "partial";
  if (operationActivity?.status === "failed") return "failed";
  return unread ? "unread" : "idle";
}

function useQueueBadge(
  latest: Parameters<typeof resolveStatusTooltip>[0],
  running: boolean,
) {
  const { t } = useTranslation("components");
  const queue = React.useContext(ModelTaskQueueContext);
  const pending = queue?.waiting.length ?? 0;
  const caption = [
    pending ? t("modelQueue.count", { count: pending }) : "",
    queue?.paused && t("modelQueue.paused"),
  ]
    .filter(Boolean)
    .join(" · ");
  const tooltip = [resolveStatusTooltip(latest, t), caption]
    .filter(Boolean)
    .join(" · ");

  const badge = pending > 0 && (
    <span
      className={styles.queueCount}
      data-running={running}
      aria-hidden="true"
    >
      {pending > 99 ? "99+" : pending}
    </span>
  );
  return { caption, tooltip, badge };
}
