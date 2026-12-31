import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JobState } from "../../../shared/jobTypes";
import type { AppOperationActivityEvent } from "../../../shared/appOperationTypes";
import { appGateway } from "../api/appGateway";
import { analysisGateway } from "../api/analysisGateway";
import {
  isDownloadPhase,
  isLogOnlyEvent,
  isTerminalJobStatus,
} from "../../../shared/jobContracts";
import { isAppOperationActive } from "../lib/appOperationPresentation";
import type { ProgressSnapshot } from "../lib/jobProgress";
import type { StatusLogEntry } from "./useStatusLog";

const RECENT_TASK_LIMIT = 60;
const PROGRESS_SETTLE_MS = 220;
const MAX_PROGRESS_DELAY_MS = 500;

type TaskVersion = {
  updatedAt?: number;
  finishedAttempts?: Set<string>;
};

export type StatusCenterTask = {
  id: string;
  job?: JobState;
  operation?: AppOperationActivityEvent;
};

/** Keeps selection stable while independently arriving jobs update their own row. */
export function useStatusCenterTasks(
  foreground: JobState,
  operation?: AppOperationActivityEvent | null,
) {
  const [tasks, setTasks] = useState<StatusCenterTask[]>([]);
  const [selectedId, select] = useState<string | null>(null);
  // A resumed workflow reuses its ID. Keep finished attempts even after their rows expire.
  const versions = useRef(new Map<string, TaskVersion>());
  useEffect(() => {
    let disposed = false;
    const update = (task: StatusCenterTask, live: boolean) => {
      // Installer output must not hide a transfer or supersede its pending startup snapshot.
      if (disposed || (task.job && isLogOnlyEvent(task.job))) return;
      if (!live && versions.current.has(task.id)) return;
      const version = versions.current.get(task.id) ?? {};
      if (!advanceTaskVersion(version, task)) return;
      versions.current.set(task.id, version);
      setTasks((current) => {
        const previous = current.find((entry) => entry.id === task.id);
        const rest = current.filter((entry) => entry.id !== task.id);
        const next =
          previous && !isFinishedTask(task)
            ? current.map((entry) => (entry.id === task.id ? task : entry))
            : [...rest, task];
        // Finished rows must never evict a still-running task.
        const finished = next.filter(isFinishedTask).slice(-RECENT_TASK_LIMIT);
        return next.filter(
          (entry) => !isFinishedTask(entry) || finished.includes(entry),
        );
      });
    };
    const unsubJob = analysisGateway.onJobEvent((job) =>
      update({ id: job.id, job }, true),
    );
    const unsubOperation = appGateway.onAppOperationActivity((operation) =>
      update({ id: operation.id, operation }, true),
    );
    void Promise.all([
      appGateway.getActiveJobs(),
      appGateway.getActiveAppOperations(),
    ])
      .then(([jobs, operations]) => {
        jobs.forEach((job) => update({ id: job.id, job }, false));
        operations.forEach((operation) =>
          update({ id: operation.id, operation }, false),
        );
      })
      .catch((error) =>
        console.error("Could not load concurrent tasks", error),
      );
    return () => {
      disposed = true;
      unsubJob();
      unsubOperation();
    };
  }, []);
  return useMemo(() => {
    const selection = resolveStatusCenterSelection(
      tasks,
      selectedId,
      foreground,
      operation,
    );
    return {
      ...selection,
      // With no visible task, selection is the foreground placeholder.
      idle:
        selection.tasks.length === 0 &&
        selection.selected.job?.status === "idle",
      completed: tasks.filter(isFinishedTask),
      select,
    };
  }, [tasks, selectedId, foreground, operation]);
}

export type StatusCenterFrame = {
  currentLine?: string;
  taskController: ReturnType<typeof useStatusCenterTasks>;
  jobState: JobState;
  progressSnapshot: ProgressSnapshot | null;
  showProgressBar: boolean;
  statusEntries: StatusLogEntry[];
};

// Task events and the foreground progress/log reducer arrive on different clocks.
// Sample them together without delaying the underlying job, history or controls.
export function useStatusCenterFrame({
  taskController,
  jobState,
  progressSnapshot,
  showProgressBar,
  currentLine,
  statusEntries,
}: StatusCenterFrame): StatusCenterFrame {
  const next = useMemo(
    () => ({
      taskController,
      jobState,
      progressSnapshot,
      showProgressBar,
      currentLine,
      statusEntries,
    }),
    [
      taskController,
      jobState,
      progressSnapshot,
      showProgressBar,
      currentLine,
      statusEntries,
    ],
  );
  const [shown, setShown] = useState(next);
  const pendingSince = useRef<number | null>(null);
  const pending = shown !== next && canGroupProgress(shown, next);
  useLayoutEffect(() => {
    if (!pending) {
      pendingSince.current = null;
      if (shown !== next) setShown(next);
      return;
    }
    // Prefer the end of a burst, but never starve a continuous stream.
    const now = performance.now();
    pendingSince.current ??= now;
    const remaining = MAX_PROGRESS_DELAY_MS - (now - pendingSince.current);
    const timer = window.setTimeout(
      () => {
        pendingSince.current = null;
        setShown(next);
      },
      Math.max(0, Math.min(PROGRESS_SETTLE_MS, remaining)),
    );
    return () => window.clearTimeout(timer);
  }, [pending, next, shown]);
  return pending ? shown : next;
}

function canGroupProgress(
  previous: StatusCenterFrame,
  next: StatusCenterFrame,
) {
  const before = previous.taskController;
  const { selected, tasks } = next.taskController;
  return (
    (selected.job?.status === "running" ||
      selected.operation?.status === "running") &&
    before.selected.id === selected.id &&
    sameJobStage(previous.jobState, next.jobState) &&
    (next.statusEntries.length > 0 || previous.statusEntries.length === 0) &&
    before.tasks.length === tasks.length &&
    tasks.every((task, i) => {
      const old = before.tasks[i];
      return (
        old.id === task.id &&
        sameJobStage(old.job, task.job) &&
        old.operation?.status === task.operation?.status &&
        old.operation?.cancellable === task.operation?.cancellable &&
        old.operation?.waitingForUser === task.operation?.waitingForUser
      );
    })
  );
}

function sameJobStage(before?: JobState, after?: JobState): boolean {
  if (!before || !after) return before === after;
  if (before.id !== after.id || before.executionId !== after.executionId)
    return false;
  // Show a transfer as soon as it starts, gains a known total, or ends.
  if (isDownloadPhase(before.phase) || isDownloadPhase(after.phase))
    return (
      before.status === after.status &&
      before.phase === after.phase &&
      before.progressMode === after.progressMode &&
      before.progressTotalBytes === after.progressTotalBytes
    );
  return before.status === after.status || startsWorkflow(before, after);
}

// The first detection event, filename and OCR label arrive separately.
// Include the transition out of workflow preparation in that same burst.
function startsWorkflow(before: JobState, after: JobState): boolean {
  return (
    before.status === "starting" &&
    after.status === "running" &&
    Boolean(before.workflowProgress && after.workflowProgress)
  );
}

function advanceTaskVersion(
  version: TaskVersion,
  task: StatusCenterTask,
): boolean {
  const attempt = task.job?.executionId;
  if (
    version.finishedAttempts &&
    (!attempt || version.finishedAttempts.has(attempt))
  )
    return false;
  if (task.operation) {
    if (
      version.updatedAt !== undefined &&
      version.updatedAt > task.operation.updatedAt
    )
      return false;
    version.updatedAt = task.operation.updatedAt;
  }
  if (isFinishedTask(task)) {
    version.finishedAttempts ??= new Set();
    if (attempt) version.finishedAttempts.add(attempt);
  }
  return true;
}

function isFinishedTask(task: StatusCenterTask): boolean {
  return task.job
    ? isTerminalJobStatus(task.job.status)
    : Boolean(task.operation && !isAppOperationActive(task.operation));
}

function resolveStatusCenterSelection(
  tasks: StatusCenterTask[],
  selectedId: string | null,
  foreground: JobState,
  operation?: AppOperationActivityEvent | null,
) {
  const fallback = tasks.find((task) => task.id === foreground.id) ?? {
    id: foreground.id,
    job: foreground,
  };
  const visible = tasks.filter(
    (task) =>
      task.id === selectedId ||
      (task.job
        ? !isTerminalJobStatus(task.job.status)
        : task.operation?.status === "running" ||
          task.operation?.status === "cancelling"),
  );
  if (
    !visible.some((task) => task.id === foreground.id) &&
    foreground.status !== "idle" &&
    !isFinishedTask(fallback)
  )
    visible.unshift(fallback);
  if (
    operation &&
    (operation.id === selectedId ||
      ["running", "cancelling"].includes(operation.status)) &&
    !tasks.some((task) => task.id === operation.id)
  )
    visible.push({ id: operation.id, operation });
  const selected =
    visible.find((task) => task.id === selectedId) ??
    visible.find((task) => task.id === foreground.id) ??
    visible[0] ??
    fallback;
  return { tasks: visible, selected };
}
