import {
  activityResourcesConflict,
  modelRuntimeResource,
  pageContentResource,
} from "../../../shared/appActivityTypes";
import { useAppActivities } from "../hooks/useAppActivities";
import React from "react";
import { useTranslation } from "react-i18next";
import type { SoundEffectImageRecovery } from "../../../shared/analysisTypes";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import { analysisGateway } from "../api/analysisGateway";
import { handoffActiveModalToWorkCenter } from "../lib/modalWorkCenterHandoff";
import { Button } from "./ui/Button";

export function SoundEffectImageRecoveryAction({
  chapter,
  disabled,
  codexAvailable,
  modelResourceBusy,
  onResume,
}: {
  chapter: ChapterSnapshot;
  disabled: boolean;
  codexAvailable?: boolean;
  modelResourceBusy?: boolean;
  onResume: (recovery: SoundEffectImageRecovery) => void;
}) {
  const { t } = useTranslation("components");
  const activities = useAppActivities();
  const [recovery, setRecovery] =
    React.useState<SoundEffectImageRecovery | null>(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let current = true;
    void analysisGateway.getSoundEffectImageRecovery(chapter.id).then(
      (value) => {
        if (current) {
          setRecovery(value);
          setError("");
        }
      },
      (reason: unknown) => {
        if (current)
          setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [chapter.id, chapter.updatedAt]);
  if (error)
    return (
      <span role="status">
        {t("soundEffectReview.resumeReadFailed", { error })}
      </span>
    );
  if (!recovery || recovery.chapterId !== chapter.id) return null;
  const local = recovery.ideogramLettering;
  const unavailable = local ? modelResourceBusy : codexAvailable === false;
  const resources = [
    local
      ? modelRuntimeResource(true)
      : { kind: "codex-auth" as const, scope: "*", access: "read" as const },
    ...recovery.targets.map((target) =>
      pageContentResource(chapter.id, target.pageId),
    ),
  ];
  const conflict = activities?.activities.some((activity) =>
    activityResourcesConflict(resources, activity.resources),
  );
  const resume = () => {
    handoffActiveModalToWorkCenter();
    onResume(recovery);
  };
  return (
    <Button
      disabled={disabled || unavailable || conflict}
      title={t("soundEffectReview.resumeImagesHint")}
      onClick={resume}
    >
      {t("soundEffectReview.resumeImages", {
        engine: local ? t("ideogram.name") : "Codex",
        pages: recovery.targets.length,
      })}
    </Button>
  );
}
