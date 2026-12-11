import { useCallback, useRef } from "react";
import type { LibraryWorkSummary } from "../../../shared/libraryTypes";
import { useTranslation } from "react-i18next";
import { reorderByTarget } from "../lib/appHelpers";
import { moveChapterSelection } from "../lib/chapterBulkSelection";
import { formatErrorMessage } from "../lib/errorPresentation";
import { toast } from "../lib/toastStore";
import { libraryGateway } from "../api/libraryGateway";
import type {
  LibraryReorderActions,
  UseLibraryActionsOptions,
} from "./libraryActionTypes";
import {
  isSameStringOrder,
  reorderChapterSummaries,
  reconcileChapterOrder,
} from "./libraryOrderHelpers";

type ReorderChaptersActionOptions = Pick<
  UseLibraryActionsOptions,
  "library" | "pushStatus" | "setLibrary"
>;

export function useReorderChaptersAction({
  library,
  pushStatus,
  setLibrary,
}: ReorderChaptersActionOptions): LibraryReorderActions["reorderChapterInLibrary"] {
  const { t } = useTranslation("renderer");
  const pending = useRef(new Map<string, Promise<LibraryWorkSummary>>());
  return useCallback(
    (workId, source, targetChapterId) => {
      const work = library.works.find((candidate) => candidate.id === workId);
      if (!work) {
        return;
      }
      const previousOrder = work.chapterOrder;
      const nextOrder =
        typeof source === "string"
          ? reorderByTarget(previousOrder, source, targetChapterId)
          : moveChapterSelection(previousOrder, source, targetChapterId);
      if (isSameStringOrder(previousOrder, nextOrder)) return;
      setLibrary((current) =>
        reorderChapterSummaries(current, workId, nextOrder),
      );
      const previousSave = pending.current.get(workId) ?? Promise.resolve(work);
      const save = previousSave.then(async (lastConfirmed) => {
        try {
          const saved = await libraryGateway.reorderChapters(workId, nextOrder);
          return (
            saved.works.find((candidate) => candidate.id === workId) ??
            lastConfirmed
          );
        } catch (error) {
          const message = formatErrorMessage(
            error,
            t("library.order.chapterSaveFailed"),
          );
          pushStatus(t("library.order.rolledBackAfterError", { message }));
          toast.error(message);
          return lastConfirmed;
        }
      });
      pending.current.set(workId, save);
      void save.then((confirmed) => {
        if (pending.current.get(workId) !== save) return;
        pending.current.delete(workId);
        setLibrary((current) =>
          reconcileChapterOrder(current, nextOrder, confirmed),
        );
      });
    },
    [library.works, pushStatus, setLibrary, t],
  );
}
