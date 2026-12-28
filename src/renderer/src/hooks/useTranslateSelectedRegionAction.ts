import { useCallback, useMemo, useRef } from "react";
import type {
  RegionAnalysisRequest,
  RegionBatchResult,
  RegionSelectionItem,
} from "../../../shared/analysisTypes";
import { createPageRevision } from "../../../shared/pageRevision";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { BBox } from "../../../shared/textTypes";
import { isUsableRegionBbox } from "../../../shared/region";
import { analysisGateway } from "../api/analysisGateway";
import type { NotificationPort } from "../lib/notificationPort";
import type { UseTranslationActionsOptions } from "./translationActionTypes";
import {
  failAnalysisJob,
  formatTranslationActionError,
  handleTranslateRegionResult,
  mergeTranslatedRegionResult,
  refreshLibraryWithWarning,
  regionTranslationStartingState,
} from "./translationActionUtils";

type RegionTranslationContext = Pick<
  UseTranslationActionsOptions,
  | "recordImageEdit"
  | "beforeTranslate"
  | "currentChapter"
  | "currentChapterRef"
  | "jobActive"
  | "mergeLiveChapter"
  | "pushStatus"
  | "refreshLibrary"
  | "saveNow"
  | "selectedPage"
  | "setJobState"
  | "setSelectedBlockId"
  | "syncSavedPageVersion"
> & {
  notificationPort: NotificationPort;
  t: TFunction<"renderer">;
};

export function useTranslateSelectedRegionAction(
  options: UseTranslationActionsOptions,
  notificationPort: NotificationPort,
): (bbox: BBox, request?: Partial<RegionAnalysisRequest>) => Promise<boolean> {
  const { t } = useTranslation("renderer");
  const context = useRegionTranslationContext(options, notificationPort, t);
  return useCallback(
    (bbox: BBox, request?: Partial<RegionAnalysisRequest>) =>
      translateSelectedRegion(bbox, context, request),
    [context],
  );
}

export function useTranslateRegionsAction(
  options: UseTranslationActionsOptions,
  notificationPort: NotificationPort,
) {
  const { t } = useTranslation("renderer");
  const context = useRegionTranslationContext(options, notificationPort, t);
  const busy = useRef(false);
  return useCallback(
    async (regions: RegionSelectionItem[], textReviewSessionId?: string) => {
      if (busy.current || !regions.length) return;
      busy.current = true;
      try {
        return await runRegionTranslation(
          { regions, textReviewSessionId },
          context,
        );
      } finally {
        busy.current = false;
      }
    },
    [context],
  );
}

function useRegionTranslationContext(
  {
    recordImageEdit,
    beforeTranslate,
    currentChapter,
    currentChapterRef,
    jobActive,
    mergeLiveChapter,
    pushStatus,
    refreshLibrary,
    saveNow,
    selectedPage,
    setJobState,
    setSelectedBlockId,
    syncSavedPageVersion,
  }: UseTranslationActionsOptions,
  notificationPort: NotificationPort,
  t: TFunction<"renderer">,
): RegionTranslationContext {
  return useMemo(
    () => ({
      recordImageEdit,
      beforeTranslate,
      currentChapter,
      currentChapterRef,
      jobActive,
      mergeLiveChapter,
      notificationPort,
      pushStatus,
      refreshLibrary,
      saveNow,
      selectedPage,
      setJobState,
      setSelectedBlockId,
      syncSavedPageVersion,
      t,
    }),
    [
      recordImageEdit,
      beforeTranslate,
      currentChapter,
      currentChapterRef,
      jobActive,
      mergeLiveChapter,
      notificationPort,
      pushStatus,
      refreshLibrary,
      saveNow,
      selectedPage,
      setJobState,
      setSelectedBlockId,
      syncSavedPageVersion,
      t,
    ],
  );
}

async function translateSelectedRegion(
  bbox: BBox,
  context: RegionTranslationContext,
  request?: Partial<RegionAnalysisRequest>,
): Promise<boolean> {
  if (!isUsableRegionBbox(bbox, 10)) {
    context.pushStatus(context.t("regionTranslation.tooSmall"));
    return false;
  }
  const result = await runRegionTranslation({ ...request, bbox }, context);
  return result?.status === "completed";
}

async function runRegionTranslation(
  input:
    | { regions: RegionSelectionItem[]; textReviewSessionId?: string }
    | (Partial<RegionAnalysisRequest> & { bbox: BBox }),
  context: RegionTranslationContext,
): Promise<RegionBatchResult | undefined> {
  const { currentChapter, selectedPage } = context;
  if (!currentChapter || !selectedPage || context.jobActive) return;
  try {
    await prepareSelectedRegionTranslation(context);
    const target = regionTarget(
      context,
      currentChapter.id,
      selectedPage,
      "regions" in input,
    );
    const result: RegionBatchResult =
      "regions" in input
        ? await analysisGateway.translateRegions({ ...input, ...target })
        : await analysisGateway.translateRegion({ ...input, ...target });
    if (
      (result.status === "completed" || result.status === "partial") &&
      result.history
    )
      context.recordImageEdit({
        label: context.t("regionTranslation.title"),
        transactionId: result.history.transactionId,
        chapterId: currentChapter.id,
      });
    mergeTranslatedRegionResult(result, {
      currentChapterRef: context.currentChapterRef,
      mergeLiveChapter: context.mergeLiveChapter,
      selectedPageId: selectedPage.id,
      syncSavedPageVersion: context.syncSavedPageVersion,
    });
    await refreshLibraryWithWarning(
      context.refreshLibrary,
      context.pushStatus,
      context.t,
      context.notificationPort,
    );
    reportRegionResult(result, context);
    return result;
  } catch (error) {
    const message = formatTranslationActionError(
      error,
      context.t("regionTranslation.startFailed"),
    );
    context.notificationPort.error(message);
    failAnalysisJob(
      context.setJobState,
      context.pushStatus,
      context.t("regionTranslation.failedTitle"),
      message,
      undefined,
      crypto.randomUUID(),
    );
    return undefined;
  }
}

function regionTarget(
  context: RegionTranslationContext,
  chapterId: string,
  selectedPage: NonNullable<RegionTranslationContext["selectedPage"]>,
  batch: boolean,
) {
  const latest = context.currentChapterRef.current;
  const page = latest?.pages.find((item) => item.id === selectedPage.id);
  if (batch && (!page || latest?.id !== chapterId))
    throw new Error(context.t("regionTranslation.startFailed"));
  return {
    pageRevision: createPageRevision(page ?? selectedPage),
    chapterId,
    pageId: selectedPage.id,
  };
}

function reportRegionResult(
  result: RegionBatchResult,
  context: RegionTranslationContext,
) {
  if (result.outcomes) {
    const failed = result.outcomes.filter(
      (item) => item.status === "failed",
    ).length;
    const empty = result.outcomes.filter(
      (item) => item.status === "empty",
    ).length;
    context.pushStatus(
      context.t("regionTranslation.batchSummary", {
        done: result.outcomes.length - failed - empty,
        failed,
        empty,
      }),
    );
    return;
  }
  handleTranslateRegionResult(
    result,
    {
      pushStatus: context.pushStatus,
      setJobState: context.setJobState,
      setSelectedBlockId: context.setSelectedBlockId,
    },
    context.t,
  );
}
async function prepareSelectedRegionTranslation(
  context: RegionTranslationContext,
) {
  await context.saveNow();
  context.setJobState(regionTranslationStartingState(context.t));
  await context.beforeTranslate?.();
}
