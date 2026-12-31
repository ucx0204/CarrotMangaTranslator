import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Dispatch, SetStateAction } from "react";
import type { ChapterSnapshot } from "../../../../shared/libraryTypes";
import type { JobState } from "../../../../shared/jobTypes";
import { isTerminalJobStatus } from "../../../../shared/jobContracts";
import type { ErrorReportContext } from "../../../../shared/errorReportTypes";
import type { RegionSelectionState } from "../../lib/appHelpers";
import { toast } from "../../lib/toastStore";
import { formatJobLabel } from "../../lib/jobProgress";
import { useEventCallback } from "../../hooks/useEventCallback";
import type { CompletionSoundCategory } from "../../hooks/useCompletionSound";
import { isAggregateFlowTerminal } from "../../hooks/jobEventFlowGuard";
import { isMcpJob } from "../../lib/mcpNotificationBatch";

type OpenErrorReport = (
  context: ErrorReportContext,
  options?: { force?: boolean },
) => unknown;

type UseAppSessionLifecycleEffectsArgs = {
  currentChapter: ChapterSnapshot | null;
  jobState: JobState;
  onAudibleCompletion?: (category: CompletionSoundCategory) => void;
  onJobStart: () => void;
  onPageChange: () => void;
  openErrorReport: OpenErrorReport;
  refreshLibrary: () => void | Promise<void>;
  resetChapterScopedUi: () => void;
  selectedPageId: string | null;
  setRegionSelection: Dispatch<SetStateAction<RegionSelectionState | null>>;
  translationFlowActive: boolean;
};

export function useAppSessionLifecycleEffects({
  currentChapter,
  jobState,
  onAudibleCompletion,
  onJobStart,
  onPageChange,
  openErrorReport,
  refreshLibrary,
  resetChapterScopedUi,
  selectedPageId,
  setRegionSelection,
  translationFlowActive,
}: UseAppSessionLifecycleEffectsArgs): (job: JobState) => void {
  const { t } = useTranslation("renderer");
  const reportedJobIdRef = useRef<string | null>(null);
  const previousPageIdRef = useRef(selectedPageId);
  const notifyJobTerminal = useAudibleJobCompletion(
    onAudibleCompletion,
    translationFlowActive,
  );
  const refreshLibraryState = useEventCallback(() => {
    void refreshLibrary();
  });
  const notifyPageChange = useEventCallback(onPageChange);
  const resetCurrentChapterUi = useEventCallback(resetChapterScopedUi);
  const notifyJobStatusChange = useEventCallback(() => {
    handleJobStatusChange({
      jobState,
      onJobTerminal: notifyJobTerminal,
      onJobStart,
      openErrorReport,
      reportedJobIdRef,
      t,
      translationFlowActive,
    });
  });
  const currentChapterId = currentChapter?.id ?? null;

  useInitialLibraryRefresh(refreshLibraryState);

  useEffect(() => {
    setRegionSelection(null);
  }, [currentChapterId, selectedPageId, setRegionSelection]);

  useEffect(() => {
    if (previousPageIdRef.current === selectedPageId) return;
    previousPageIdRef.current = selectedPageId;
    notifyPageChange();
  }, [notifyPageChange, selectedPageId]);

  useEffect(() => {
    if (!currentChapterId) {
      resetCurrentChapterUi();
    }
  }, [currentChapterId, resetCurrentChapterUi]);

  useJobStatusTransitions(
    jobState,
    translationFlowActive,
    refreshLibraryState,
    notifyJobStatusChange,
  );
  return notifyJobTerminal;
}

function useJobStatusTransitions(
  jobState: JobState,
  translationFlowActive: boolean,
  refreshLibraryState: () => void,
  notifyJobStatusChange: () => void,
): void {
  const prevJobStatusRef = useRef<{
    status: JobState["status"];
    execution: string;
  }>({ status: "idle", execution: "" });
  const prevFlowActiveRef = useRef(translationFlowActive);
  const jobStatus = jobState.status;
  const execution = jobState.executionId ?? jobState.id;
  useEffect(() => {
    const previous = prevJobStatusRef.current.status;
    const executionChanged = prevJobStatusRef.current.execution !== execution;
    const next = jobStatus;
    const flowJustFinished =
      prevFlowActiveRef.current && !translationFlowActive;
    prevFlowActiveRef.current = translationFlowActive;
    if (
      isTerminalJobStatus(next) &&
      !translationFlowActive &&
      (previous !== next || executionChanged || flowJustFinished)
    ) {
      refreshLibraryState();
    }
    if (
      previous === next &&
      !executionChanged &&
      !(flowJustFinished && isTerminalJobStatus(next))
    ) {
      return;
    }
    prevJobStatusRef.current = { status: next, execution };
    notifyJobStatusChange();
  }, [
    jobStatus,
    execution,
    notifyJobStatusChange,
    refreshLibraryState,
    translationFlowActive,
  ]);
}

function useAudibleJobCompletion(
  onAudibleCompletion: UseAppSessionLifecycleEffectsArgs["onAudibleCompletion"],
  translationFlowActive: boolean,
): (job: JobState) => void {
  const terminalJobIdsRef = useRef(new Set<string>());
  const flowGenerationRef = useRef(0);
  useEffect(() => {
    if (translationFlowActive) flowGenerationRef.current += 1;
  }, [translationFlowActive]);
  return useEventCallback((job: JobState) => {
    if (!isTerminalJobStatus(job.status)) return;
    // Aggregate flows reuse synthetic IDs; each invocation owns one sound.
    const key = isAggregateFlowTerminal(job)
      ? `${job.id}:${flowGenerationRef.current}`
      : (job.executionId ?? job.id);
    if (terminalJobIdsRef.current.has(key)) return;
    terminalJobIdsRef.current.add(key);
    const category = resolveCompletionSoundCategory(job);
    if (!category) return;
    if (job.status === "completed") onAudibleCompletion?.(category);
    else if (job.status === "failed" || job.status === "partial")
      onAudibleCompletion?.("failure");
  });
}

function useInitialLibraryRefresh(refreshLibrary: () => void): void {
  const refreshStartedRef = useRef(false);
  useEffect(() => {
    if (refreshStartedRef.current) return;
    refreshStartedRef.current = true;
    refreshLibrary();
  }, [refreshLibrary]);
}

type JobStatusChangeArgs = {
  jobState: JobState;
  onJobTerminal: (job: JobState) => void;
  onJobStart: () => void;
  openErrorReport: OpenErrorReport;
  reportedJobIdRef: { current: string | null };
  t: TFunction<"renderer">;
  translationFlowActive: boolean;
};

function handleJobStatusChange({
  jobState,
  onJobTerminal,
  onJobStart,
  openErrorReport,
  reportedJobIdRef,
  t,
  translationFlowActive,
}: JobStatusChangeArgs): void {
  const next = jobState.status;
  if (next === "starting" || next === "running") {
    onJobStart();
    return;
  }
  if (translationFlowActive && isTerminalJobStatus(next)) return;
  // MCP jobs report once, as a batch, when all MCP and chat work settles.
  if (isMcpJob(jobState.id)) {
    if (next === "completed") onJobTerminal(jobState);
    return;
  }
  if (next === "completed") {
    handleCompletedJob(jobState, onJobTerminal, t);
    return;
  }
  if (next === "partial") {
    return handlePartialJob(jobState, onJobTerminal, t);
  }
  if (next === "failed") {
    handleFailedJob({
      onJobTerminal,
      jobState,
      openErrorReport,
      reportedJobIdRef,
      t,
    });
    return;
  }
  if (next === "cancelled") {
    toast.info(t("job.notifications.cancelled"));
  }
}

function handlePartialJob(
  jobState: JobState,
  onJobTerminal: (job: JobState) => void,
  t: TFunction<"renderer">,
) {
  onJobTerminal(jobState);
  // useRunPageWorkflow reports the combined result, even for concurrent runs.
  if (!jobState.workflowProgress)
    toast.warn(formatJobLabel(jobState, t) || t("job.notifications.partial"));
}

function handleCompletedJob(
  jobState: JobState,
  onJobTerminal: (job: JobState) => void,
  t: TFunction<"renderer">,
): void {
  toast.success(
    formatJobLabel(jobState, t) || t("job.notifications.completed"),
  );
  onJobTerminal(jobState);
}

function resolveCompletionSoundCategory(
  jobState: JobState,
): CompletionSoundCategory | null {
  // IPC jobs already announced their terminal event. Only locally settled
  // requests carry an execution ID on the renderer's display-only states.
  if (
    !jobState.executionId &&
    (jobState.id.startsWith("failed-") ||
      jobState.id === "sound-effect-translation-result")
  )
    return null;
  if (jobState.kind === "sound-effect-translation") return "sound-effect";
  if (jobState.kind === "inpainting") return "source-erasing";
  if (jobState.kind === "internet-research") return "research";
  if (
    jobState.kind === "gemma-analysis" &&
    !jobState.id.startsWith("work-context-")
  ) {
    return "translation";
  }
  return null;
}

function handleFailedJob({
  onJobTerminal,
  jobState,
  openErrorReport,
  reportedJobIdRef,
  t,
}: Pick<
  JobStatusChangeArgs,
  "onJobTerminal" | "jobState" | "openErrorReport" | "reportedJobIdRef" | "t"
>): void {
  onJobTerminal(jobState);
  const executionKey = jobState.executionId ?? jobState.id;
  if (reportedJobIdRef.current === executionKey) {
    return;
  }
  reportedJobIdRef.current = executionKey;
  const summary = formatJobLabel(jobState, t) || t("job.notifications.failed");
  if (jobState.failureGuidance) {
    toast.error(summary);
    return;
  }
  const context = createFailedJobContext(jobState, summary);
  /*
   * A failed job already shows in the run status panel and the status log.
   * The toast is the interrupting surface, and its action is the way into the
   * report — opening the dialog unprompted would steal focus from whatever the
   * user moved on to while the job ran.
   */
  toast.error(summary, {
    action: {
      label: t("job.notifications.reportError"),
      onClick: () => openErrorReport(context, { force: true }),
    },
  });
}

function createFailedJobContext(
  jobState: JobState,
  summary: string,
): ErrorReportContext {
  return {
    source: "job-failure",
    jobId: jobState.id,
    executionId: jobState.executionId,
    incidentAt: new Date().toISOString(),
    summary,
    message: jobState.detail || jobState.progressText || summary,
    jobStage: jobState.phase || jobState.progressText || undefined,
  };
}
