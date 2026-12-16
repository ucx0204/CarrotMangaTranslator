import { useCallback } from "react";
import { hashStableValue } from "../../../shared/blockFingerprint";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { inpaintingGateway as mangaGateway } from "../api/inpaintingGateway";
import { formatErrorMessage } from "../lib/errorPresentation";
import { captureWorkspaceMaskSnapshot } from "../lib/workspaceHistory";
import {
  failInpaintingJob,
  refreshLibraryWithStatus,
  saveDirtyChangesOrReportFailure,
  type UseInpaintingActionsOptions,
} from "./inpaintingActionTypes";

export function useDrawnPatternInpaintingAction(
  options: UseInpaintingActionsOptions,
): (engine?: "codex") => Promise<void> {
  const { t } = useTranslation("renderer");
  return useCallback(
    async (engine?: "codex") => {
      if (engine === "codex") {
        if (!options.codexErasureAvailable || options.codexErasureBusy) return;
      } else if (options.modelResourceBusy || options.aiUnavailable) return;
      await runDrawnPatternInpainting(options, t, engine);
    },
    [options, t],
  );
}

async function runDrawnPatternInpainting(
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
  engine?: "codex",
): Promise<void> {
  const { currentChapter, selectedPage } = options;
  if (
    !currentChapter ||
    !selectedPage ||
    options.jobActive ||
    options.patternMaskStrokes.length === 0
  ) {
    return;
  }
  const ready = await prepareDrawnInpainting(options, t);
  if (!ready) {
    return;
  }
  await runDrawnInpaintingRequest({
    engine,
    chapterId: currentChapter.id,
    clearPageImageCache: options.clearPageImageCache,
    clearRetouchHistory: options.clearRetouchHistory,
    mergeLiveChapter: options.mergeLiveChapter,
    patternMaskStrokes: structuredClone(options.patternMaskStrokes),
    getPatternMaskStrokes: options.getPatternMaskStrokes,
    pushStatus: options.pushStatus,
    refreshLibrary: options.refreshLibrary,
    selectedPageId: selectedPage.id,
    setJobState: options.setJobState,
    setPatternMaskStrokesByPage: options.setPatternMaskStrokesByPage,
    workspaceHistory: options.workspaceHistory,
    t,
  });
}

async function prepareDrawnInpainting(
  options: UseInpaintingActionsOptions,
  t: TFunction<"renderer">,
): Promise<boolean> {
  const { savePageNow, currentChapter, selectedPage } = options;
  const saved = await saveDirtyChangesOrReportFailure(
    options.dirty,
    savePageNow && currentChapter && selectedPage
      ? () => savePageNow(currentChapter.id, selectedPage.id)
      : options.saveNow,
    (error) =>
      failInpaintingJob(
        options.setJobState,
        options.pushStatus,
        t("inpainting.common.saveFailedTitle"),
        formatErrorMessage(error, t("inpainting.drawn.saveFailed")),
      ),
  );
  if (!saved) return false;
  const confirmed = await options.askConfirm(
    t("inpainting.drawn.title"),
    t("inpainting.drawn.message"),
    t("inpainting.drawn.detail"),
  );
  if (!confirmed) {
    return false;
  }
  options.setPeekOriginal(false);
  options.setInpaintingTool("none");
  options.setJobState((current) =>
    current.status === "running" || current.status === "cancelling"
      ? current
      : {
          id: "pending-inpainting",
          kind: "inpainting",
          status: "starting",
          progressText: t("inpainting.drawn.preparing"),
          phase: "inpainting_preparing",
          progressCurrent: 0,
          progressTotal: 1,
        },
  );
  return true;
}

type DrawnInpaintingRequestContext = {
  engine?: "codex";
  chapterId: string;
  clearPageImageCache: () => void;
  clearRetouchHistory: () => void;
  mergeLiveChapter: UseInpaintingActionsOptions["mergeLiveChapter"];
  patternMaskStrokes: UseInpaintingActionsOptions["patternMaskStrokes"];
  getPatternMaskStrokes: UseInpaintingActionsOptions["getPatternMaskStrokes"];
  pushStatus: UseInpaintingActionsOptions["pushStatus"];
  refreshLibrary: UseInpaintingActionsOptions["refreshLibrary"];
  selectedPageId: string;
  setJobState: UseInpaintingActionsOptions["setJobState"];
  setPatternMaskStrokesByPage: UseInpaintingActionsOptions["setPatternMaskStrokesByPage"];
  workspaceHistory: UseInpaintingActionsOptions["workspaceHistory"];
  t: TFunction<"renderer">;
};

async function runDrawnInpaintingRequest(
  context: DrawnInpaintingRequestContext,
): Promise<void> {
  try {
    const result = await mangaGateway.startInpainting({
      chapterId: context.chapterId,
      mode: "page-pattern-drawn",
      pageId: context.selectedPageId,
      strokes: context.patternMaskStrokes,
      featherPx: 8,
      ...(context.engine ? { engine: context.engine } : {}),
    });
    await handleDrawnInpaintingResult(result, context);
  } catch (error) {
    failInpaintingJob(
      context.setJobState,
      context.pushStatus,
      context.t("inpainting.common.jobFailedTitle"),
      formatErrorMessage(error, context.t("inpainting.drawn.startFailed")),
      crypto.randomUUID(),
    );
  }
}

async function handleDrawnInpaintingResult(
  result: Awaited<ReturnType<typeof mangaGateway.startInpainting>>,
  context: DrawnInpaintingRequestContext,
): Promise<void> {
  if (result.chapter) {
    context.clearRetouchHistory();
    context.clearPageImageCache();
    context.mergeLiveChapter(result.chapter);
  }
  const draftUnchanged =
    !context.getPatternMaskStrokes ||
    hashStableValue(context.getPatternMaskStrokes(context.selectedPageId)) ===
      hashStableValue(context.patternMaskStrokes);
  recordDrawnInpaintingHistory(result, context, draftUnchanged);
  void refreshLibraryWithStatus(
    context.refreshLibrary,
    context.pushStatus,
    context.t("library.refreshAfterJobFailed"),
  );
  reportDrawnInpaintingResult(
    result,
    context.selectedPageId,
    context.patternMaskStrokes,
    context.t,
    {
      pushStatus: context.pushStatus,
      setJobState: context.setJobState,
      setPatternMaskStrokesByPage: context.setPatternMaskStrokesByPage,
    },
  );
}

function recordDrawnInpaintingHistory(
  result: Awaited<ReturnType<typeof mangaGateway.startInpainting>>,
  context: DrawnInpaintingRequestContext,
  draftUnchanged: boolean,
): void {
  if (!result.historyTransaction) return;
  context.workspaceHistory.recordImageEdit({
    label: context.t("workspaceHistory.drawnInpainting"),
    transactionId: result.historyTransaction.transactionId,
    targets: result.historyTransaction.targets,
    ...(draftUnchanged
      ? {
          mask: {
            before: captureWorkspaceMaskSnapshot(
              context.chapterId,
              context.selectedPageId,
              context.patternMaskStrokes,
            ),
            after: captureWorkspaceMaskSnapshot(
              context.chapterId,
              context.selectedPageId,
              result.status === "completed" ? [] : context.patternMaskStrokes,
            ),
          },
        }
      : {}),
  });
}

function reportDrawnInpaintingResult(
  result: Awaited<ReturnType<typeof mangaGateway.startInpainting>>,
  selectedPageId: string,
  submittedStrokes: UseInpaintingActionsOptions["patternMaskStrokes"],
  t: TFunction<"renderer">,
  {
    pushStatus,
    setJobState,
    setPatternMaskStrokesByPage,
  }: Pick<
    UseInpaintingActionsOptions,
    "pushStatus" | "setJobState" | "setPatternMaskStrokesByPage"
  >,
): void {
  if (result.status === "completed") {
    setPatternMaskStrokesByPage((current) => {
      if (
        hashStableValue(current[selectedPageId] ?? []) !==
        hashStableValue(submittedStrokes)
      )
        return current;
      const next = { ...current };
      delete next[selectedPageId];
      return next;
    });
    pushStatus(
      t("inpainting.drawn.success", {
        pages: result.pagesChanged ?? 0,
        regions: result.blocksErased ?? 0,
      }),
    );
  } else if (result.status === "partial") {
    const message = t("inpainting.erase.partial", {
      incompleteBlocks: result.blocksIncomplete ?? 0,
    });
    pushStatus(message);
  } else if (result.status === "failed") {
    if (result.error) console.error(result.error);
    failInpaintingJob(
      setJobState,
      pushStatus,
      t("inpainting.common.jobFailedTitle"),
      result.error?.trim() || t("inpainting.drawn.failed"),
    );
  }
}
