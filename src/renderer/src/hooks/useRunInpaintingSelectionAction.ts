import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { InpaintingPostprocessOptions } from "../../../shared/inpaintingTypes";
import type { AutoInpaintingChapterSelection } from "../lib/autoInpaintingSelection";
import { inpaintingGateway as mangaGateway } from "../api/inpaintingGateway";
import { formatErrorMessage } from "../lib/errorPresentation";
import {
  refreshLibraryWithStatus,
  saveDirtyChangesOrReportFailure,
  type UseInpaintingActionsOptions,
} from "./inpaintingActionTypes";
import {
  runInpaintingSelectionsSequentially,
  type SequentialInpaintingResult,
} from "./inpaintingSelectionFlow";
import {
  createRendererPageTimingSession,
  finishRendererPageTimingSession,
} from "../lib/pageTimingSession";

export function useRunInpaintingSelectionAction(
  options: UseInpaintingActionsOptions,
): (
  selections: AutoInpaintingChapterSelection[],
  postprocess?: InpaintingPostprocessOptions,
  workId?: string,
) => Promise<void> {
  const { t } = useTranslation("renderer");
  return useCallback(
    async (selections, postprocess, workId) =>
      runSelectedInpainting(options, selections, postprocess, t, workId),
    [options, t],
  );
}

// eslint-disable-next-line complexity -- action timing must settle across every early terminal path
async function runSelectedInpainting(
  options: UseInpaintingActionsOptions,
  selections: AutoInpaintingChapterSelection[],
  postprocess: InpaintingPostprocessOptions | undefined,
  t: TFunction<"renderer">,
  workId = options.currentChapter?.workId,
): Promise<void> {
  if (!workId || options.jobActive || selections.length === 0) {
    return;
  }
  if (options.flowCancellationRef) {
    options.flowCancellationRef.current = false;
  }
  const timingStartedAtEpochMs = Date.now();
  const timingSession =
    selections.length === 1
      ? createRendererPageTimingSession(timingStartedAtEpochMs)
      : undefined;
  let timingState: "completed" | "interrupted" = "interrupted";
  const includesEditor = () =>
    selections.some((item) => item.chapterId === openChapterId(options));
  options.setFlowActive(true);
  try {
    const ready = await prepareSelectedInpainting(options, t, includesEditor);
    if (!ready) return;
    if (options.flowCancellationRef?.current) {
      reportSelectionResult(cancelledSelectionResult(), options, t);
      return;
    }
    const outcome = await runInpaintingSelectionsSequentially({
      workId,
      selections,
      postprocess,
      shouldCancel: () => options.flowCancellationRef?.current === true,
      timingSession,
      timingStartedAtEpochMs,
      onResult: (result, selection) =>
        applySelectionResult(result, selection.chapterId, options, t),
    });
    if (includesEditor())
      hideEditChromeAfterBubbleLayout(outcome.status, postprocess, options);
    await refreshLibraryWithStatus(
      options.refreshLibrary,
      options.pushStatus,
      t("library.refreshAfterJobFailed"),
    );
    reportSelectionResult(outcome, options, t);
    timingState = outcome.status === "completed" ? "completed" : "interrupted";
  } catch (error) {
    reportSelectionFailure(
      formatErrorMessage(error, t("inpainting.erase.startFailed")),
      options,
      t,
    );
  } finally {
    if (timingSession && selections[0]) {
      await finishRendererPageTimingSession(
        selections[0].chapterId,
        timingSession,
        timingState,
      );
    }
    options.setFlowActive(false);
  }
}

function openChapterId(options: UseInpaintingActionsOptions) {
  return (
    options.currentChapterRef
      ? options.currentChapterRef.current
      : options.currentChapter
  )?.id;
}

function cancelledSelectionResult(): SequentialInpaintingResult {
  return {
    status: "cancelled",
    pagesChanged: 0,
    blocksErased: 0,
    pagesIncomplete: 0,
    blocksIncomplete: 0,
  };
}

function applySelectionResult(
  result: Awaited<ReturnType<typeof mangaGateway.startInpainting>>,
  chapterId: string,
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
): void {
  const currentChapter = result.chapters?.find(
    (chapter) => chapter.id === openChapterId(options),
  );
  if (currentChapter) {
    options.clearRetouchHistory();
    options.clearPageImageCache();
    options.mergeLiveChapter(currentChapter);
  }
  if (result.historyTransaction) {
    options.workspaceHistory.recordImageEdit({
      label: t("workspaceHistory.autoInpainting"),
      transactionId: result.historyTransaction.transactionId,
      targets: result.historyTransaction.targets,
      chapterId,
    });
  }
}

function hideEditChromeAfterBubbleLayout(
  status: SequentialInpaintingResult["status"],
  postprocess: InpaintingPostprocessOptions | undefined,
  options: UseInpaintingActionsOptions,
): void {
  if (status === "completed" && postprocess?.bubbleLayout?.enabled) {
    options.setShowBlockChrome(false);
  }
}

async function prepareSelectedInpainting(
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
  includesEditor: () => boolean,
): Promise<boolean> {
  const saved = await saveDirtyChangesOrReportFailure(
    options.dirty,
    options.saveNow,
    (error) =>
      reportSelectionFailure(
        formatErrorMessage(error, t("inpainting.erase.saveFailed")),
        options,
        t,
        t("inpainting.common.saveFailedTitle"),
      ),
  );
  if (!saved) return false;
  if (includesEditor()) options.setPeekOriginal(false);
  options.setJobState({
    id: "pending-inpainting",
    kind: "inpainting",
    status: "starting",
    progressText: t("inpainting.erase.preparing"),
    phase: "inpainting_preparing",
  });
  return true;
}

function reportSelectionResult(
  result: SequentialInpaintingResult,
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
): void {
  if (result.status === "completed") {
    const message = t("inpainting.erase.success", {
      pages: result.pagesChanged ?? 0,
      blocks: result.blocksErased ?? 0,
    });
    options.setJobState({
      id: "inpainting-flow-completed",
      kind: "inpainting",
      status: "completed",
      progressText: message,
      phase: "inpainting_done",
    });
    options.pushStatus(message);
    return;
  }
  if (result.status === "partial") {
    const message = t("inpainting.erase.partial", {
      incompleteBlocks: result.blocksIncomplete,
    });
    options.setJobState({
      id: "inpainting-flow-partial",
      kind: "inpainting",
      status: "partial",
      progressText: message,
      detail: message,
      phase: "partial",
    });
    options.pushStatus(message);
    return;
  }
  if (result.status === "failed") {
    reportSelectionFailure(
      result.error?.trim() || t("inpainting.erase.failed"),
      options,
      t,
    );
    return;
  }
  if (result.status === "cancelled") {
    options.setJobState({
      id: "inpainting-flow-cancelled",
      kind: "inpainting",
      status: "cancelled",
      progressText: t("job.phase.cancelled"),
      phase: "cancelled",
    });
  }
}

function reportSelectionFailure(
  message: string,
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
  progressText = t("inpainting.common.jobFailedTitle"),
): void {
  options.setJobState({
    id: "inpainting-flow-failed",
    kind: "inpainting",
    status: "failed",
    progressText,
    detail: message,
    phase: "failed",
  });
  options.pushStatus(message);
}
