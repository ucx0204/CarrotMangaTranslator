import React from "react";
import { IconCircleCheck, IconDownload, IconEye } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import type { JobState } from "../../../shared/jobTypes";
import type { ProgressSnapshot } from "../lib/jobProgress";
import { JobProgressReadout } from "./JobProgressReadout";
import { Button } from "./ui/Button";
import { InlineMessage } from "./ui/InlineMessage";
import styles from "./StatusPopover.module.css";

export function RunJobFeedback({
  jobState,
  progressSnapshot,
  showProgressBar,
  onOpenExport,
  onReviewResults,
}: {
  jobState: JobState;
  progressSnapshot: ProgressSnapshot | null;
  showProgressBar: boolean;
  onOpenExport?: () => void;
  onReviewResults?: () => void;
}): React.JSX.Element | null {
  if (jobState.status === "failed") {
    return (
      <InlineMessage
        title={jobState.progressText}
        detail={jobState.detail?.trim() || undefined}
        variant="danger"
      />
    );
  }
  if (jobState.status === "partial") {
    return (
      <InlineMessage
        title={jobState.progressText}
        detail={resultDetail(jobState)}
        variant="warning"
      />
    );
  }
  if (jobState.status === "completed") {
    return (
      <CompletedJobCard
        jobState={jobState}
        onOpenExport={onOpenExport}
        onReviewResults={onReviewResults}
      />
    );
  }
  if (!showProgressBar || !progressSnapshot) return null;
  return (
    <div className={`progress-card ${styles.progress}`}>
      <JobProgressReadout
        jobState={jobState}
        progressSnapshot={progressSnapshot}
      />
    </div>
  );
}

function resultDetail(jobState: JobState) {
  const text = jobState.detail?.trim();
  return text && text !== jobState.progressText.trim() ? text : undefined;
}

function CompletedJobCard({
  jobState,
  onOpenExport,
  onReviewResults,
}: {
  jobState: JobState;
  onOpenExport?: () => void;
  onReviewResults?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  const pageCount =
    jobState.workflowProgress?.pageCount ??
    jobState.pageTotal ??
    jobState.progressTotal;
  const showResultActions = jobState.kind !== "page-export";
  const detail = resultDetail(jobState);
  return (
    <div className="job-completed-card" role="status">
      <div className="job-completed-heading">
        <IconCircleCheck size={22} stroke={2.2} aria-hidden="true" />
        <div>
          <strong>{t("statusDock.completedTitle")}</strong>
          {pageCount ? (
            <span>{t("statusDock.completedPages", { count: pageCount })}</span>
          ) : null}
        </div>
      </div>
      {detail ? <p>{detail}</p> : null}
      {showResultActions && (onReviewResults || onOpenExport) ? (
        <div className="job-completed-actions">
          {onReviewResults ? (
            <Button
              fullWidth
              size="sm"
              iconLeft={<IconEye size={16} stroke={2.1} />}
              onClick={onReviewResults}
            >
              {t("statusDock.reviewResults")}
            </Button>
          ) : null}
          {onOpenExport ? (
            <Button
              fullWidth
              size="sm"
              variant="primary"
              iconLeft={<IconDownload size={16} stroke={2.1} />}
              onClick={onOpenExport}
            >
              {t("inpainting.export.resultAction")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
