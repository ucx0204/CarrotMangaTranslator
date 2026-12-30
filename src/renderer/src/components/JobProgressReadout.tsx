import React from "react";
import { useTranslation } from "react-i18next";
import type { JobState } from "../../../shared/jobTypes";
import { isDownloadPhase } from "../../../shared/jobContracts";
import type { ProgressSnapshot } from "../lib/jobProgress";
import { formatModelBytes } from "../lib/jobProgressFormatting";
import { useEtaText } from "../hooks/useEtaText";
import { ProgressBar } from "./ui/ProgressBar";
import { OverflowTooltipText } from "./ui/OverflowTooltipText";
import { CodexJobPreview } from "./CodexJobPreview";
import { formatWorkflowProgress } from "../lib/workflowJobProgress";

export type JobProgressReadoutProps = {
  jobState: JobState;
  progressSnapshot: ProgressSnapshot | null;
  /** Extra chips shown under the bar, e.g. transferred bytes. */
  stats?: React.ReactNode;
  /**
   * Replaces the standard "in progress" wording when the surface knows something
   * more specific, e.g. an installer that only has log output to go on.
   */
  indeterminateLabel?: string;
  /** Replaces only the displayed/accessible value while preserving numeric progress. */
  valueText?: string;
  showDetail?: boolean;
  showEta?: boolean;
};

/**
 * The single job progress readout: headline, count, detail, ETA, and bar.
 *
 * Every progress surface renders this so the bar always means the same thing.
 * In particular the bar is always fed counts (`value`/`max`), never a ratio, so
 * `aria-valuenow` reports "3 of 10" rather than "0.3 of 1".
 */
export function JobProgressReadout({
  jobState,
  progressSnapshot,
  stats,
  indeterminateLabel,
  valueText: valueTextOverride,
  showDetail = true,
  showEta = true,
}: JobProgressReadoutProps): React.JSX.Element {
  const { t, i18n } = useTranslation("components");
  const { t: rendererT } = useTranslation("renderer");
  const counts = resolveProgressCounts(jobState, progressSnapshot);
  const bar = counts
    ? { mode: "determinate" as const, value: counts.current, max: counts.total }
    : { mode: "indeterminate" as const };
  const etaText = useEtaText(
    jobState.codexProgress || isDownloadPhase(jobState.phase)
      ? null
      : progressSnapshot,
  );
  const headline = resolveProgressHeadline(jobState.progressText, counts);
  const { valueText, detail } = resolveReadoutText(jobState, counts, {
    indeterminateLabel: indeterminateLabel ?? t("common.inProgress"),
    showDetail,
    valueTextOverride,
    rendererT,
    locale: i18n.language,
  });

  return (
    <>
      <div className="progress-meta">
        <OverflowTooltipText content={headline}>{headline}</OverflowTooltipText>
        {valueText && <strong>{valueText}</strong>}
      </div>
      <ProgressNotes detail={detail} etaText={showEta ? etaText : null} />
      <ProgressBar {...bar} label={headline} valueText={valueText ?? detail} />
      {stats ? <div className="progress-stats">{stats}</div> : null}
      <CodexJobPreview
        key={jobState.id}
        preview={jobState.codexProgress?.preview}
        history={jobState.codexPreviewHistory}
      />
    </>
  );
}

/** Count label and detail line; page workflows count stage operations. */
function resolveReadoutText(
  jobState: JobState,
  counts: { current: number; total: number } | null,
  options: {
    indeterminateLabel: string;
    showDetail: boolean;
    valueTextOverride: string | undefined;
    rendererT: ReturnType<typeof useTranslation<"renderer">>["t"];
    locale: string;
  },
): { valueText: string | undefined; detail: string | undefined } {
  if (isDownloadPhase(jobState.phase)) {
    const detail = options.showDetail
      ? formatJobByteStats(jobState, options.locale)
      : undefined;
    // With no known total the headline already says the transfer is active.
    const value = counts
      ? `${Math.round((counts.current / counts.total) * 100)}%`
      : detail
        ? undefined
        : options.indeterminateLabel;
    return {
      valueText: options.valueTextOverride ?? value,
      detail,
    };
  }
  const workflow = formatWorkflowProgress(jobState, counts, options.rendererT);
  const detail = options.showDetail
    ? progressDetail(jobState, options.rendererT)
    : undefined;
  return {
    valueText: resolveCountLabel(
      options.valueTextOverride ?? workflow?.operations ?? undefined,
      counts,
      options.indeterminateLabel,
    ),
    detail: workflow
      ? [workflow.scope, detail?.trim()].filter(Boolean).join(" · ")
      : detail,
  };
}

function formatJobByteStats(
  jobState: JobState,
  locale: string,
): string | undefined {
  const current = formatModelBytes(jobState.progressBytes, locale);
  const total = formatModelBytes(jobState.progressTotalBytes, locale);
  if (current && total) return `${current} / ${total}`;
  return current ?? undefined;
}

function resolveProgressHeadline(
  progressText: string,
  counts: { current: number; total: number } | null,
): string {
  if (!counts) return progressText;
  const prefix = `${counts.current} / ${counts.total} `;
  return progressText.startsWith(prefix)
    ? progressText.slice(prefix.length)
    : progressText;
}

function ProgressNotes({
  detail,
  etaText,
}: {
  detail: string | undefined;
  etaText: string | null;
}): React.JSX.Element {
  const trimmedDetail = detail?.trim();
  return (
    <>
      {trimmedDetail ? (
        <small className="progress-detail">
          <OverflowTooltipText content={trimmedDetail}>
            {trimmedDetail}
          </OverflowTooltipText>
        </small>
      ) : null}
      {etaText ? <small className="progress-eta">{etaText}</small> : null}
    </>
  );
}

/** Determinate counts from the raw job counters, when no snapshot exists yet. */
function resolveJobStateCounts(
  jobState: JobState,
): { current: number; total: number } | null {
  const { progressCurrent: current, progressTotal: total } = jobState;
  if (
    !Number.isFinite(current) ||
    !Number.isFinite(total) ||
    (total ?? 0) <= 0
  ) {
    return null;
  }
  return { current: current ?? 0, total: total ?? 0 };
}

/**
 * Determinate counts, or null when the job has no countable progress yet.
 * Falls back to the raw job counters when no snapshot has been derived.
 */
function resolveProgressCounts(
  jobState: JobState,
  progressSnapshot: ProgressSnapshot | null,
): { current: number; total: number } | null {
  if (progressSnapshot?.mode === "determinate") {
    return {
      current: progressSnapshot.current,
      total: progressSnapshot.total,
    };
  }
  if (progressSnapshot || isDownloadPhase(jobState.phase)) return null;
  return resolveJobStateCounts(jobState);
}

function progressDetail(
  job: JobState,
  rendererT: ReturnType<typeof useTranslation<"renderer">>["t"],
) {
  const progress = job.codexProgress;
  if (!progress) return job.detail;
  return [
    progress.page ? rendererT("job.codex.page", { page: progress.page }) : null,
    rendererT(`job.codex.steps.${progress.step}`, {
      attempt: progress.attempt,
      seconds: progress.delaySeconds,
    }),
    progress.part ? `${progress.part} / ${progress.parts}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function resolveCountLabel(
  override: string | undefined,
  counts: { current: number; total: number } | null,
  pending: string,
): string {
  return override ?? (counts ? `${counts.current} / ${counts.total}` : pending);
}
