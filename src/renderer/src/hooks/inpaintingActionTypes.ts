import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { InpaintingMaskStroke } from "../../../shared/inpaintingTypes";
import type { JobState } from "../../../shared/jobTypes";
import type { ChapterSnapshot, MangaPage } from "../../../shared/libraryTypes";
import type { InpaintingTool } from "../inpainting/inpaintingTypes";
import { formatErrorMessage } from "../lib/errorPresentation";
import type { WorkspaceHistoryController } from "./useWorkspaceHistory";

export type InpaintingScope = "page" | "chapter";

export type InpaintingActionTarget = {
  chapterId: string;
  page: MangaPage | null;
  pageId: string | null;
};

export type UseInpaintingActionsOptions = {
  aiUnavailable?: boolean;
  codexErasureAvailable?: boolean;
  codexErasureBusy?: boolean;
  askConfirm: (
    title: string,
    message: string,
    detail?: string,
  ) => Promise<boolean>;
  clearPageImageCache: () => void;
  clearRetouchHistory: () => void;
  currentChapter: ChapterSnapshot | null;
  currentChapterRef?: MutableRefObject<ChapterSnapshot | null>;
  dirty: boolean;
  flowCancellationRef?: MutableRefObject<boolean>;
  jobActive: boolean;
  modelResourceBusy?: boolean;
  getPatternMaskStrokes?: (pageId: string) => InpaintingMaskStroke[];
  mergeLiveChapter: (chapter: ChapterSnapshot) => void;
  patternMaskStrokes: InpaintingMaskStroke[];
  pushStatus: (line: string) => void;
  refreshLibrary: () => Promise<void>;
  saveNow: () => Promise<void>;
  savePageNow?: (chapterId: string, pageId: string) => Promise<void>;
  selectedPage: MangaPage | null;
  setInpaintingTool: Dispatch<SetStateAction<InpaintingTool>>;
  setFlowActive: (active: boolean, mode?: "exclusive" | "shared") => void;
  setJobState: Dispatch<SetStateAction<JobState>>;
  setPatternMaskStrokesByPage: Dispatch<
    SetStateAction<Record<string, InpaintingMaskStroke[]>>
  >;
  setPeekOriginal: Dispatch<SetStateAction<boolean>>;
  setShowBlockChrome: (visible: boolean) => void;
  workspaceHistory: Pick<WorkspaceHistoryController, "recordImageEdit">;
};

export function failInpaintingJob(
  setJobState: Dispatch<SetStateAction<JobState>>,
  pushStatus: (line: string) => void,
  progressText: string,
  message: string,
  executionId?: string,
): void {
  setJobState((current) =>
    current.status === "running" || current.status === "cancelling"
      ? current
      : {
          id: "failed-inpainting",
          executionId,
          kind: "inpainting",
          status: "failed",
          progressText,
          detail: message,
        },
  );
  pushStatus(message);
}

export function failExportJob(
  setJobState: Dispatch<SetStateAction<JobState>>,
  pushStatus: (line: string) => void,
  message: string,
  progressText = "결과물 출력 실패",
): void {
  setJobState((current) =>
    current.status === "running" || current.status === "cancelling"
      ? current
      : {
          id: "failed-export",
          kind: "page-export",
          status: "failed",
          progressText,
          detail: message,
        },
  );
  pushStatus(message);
}

export function resolveInpaintingTarget(
  currentChapter: ChapterSnapshot | null,
  selectedPage: MangaPage | null,
  scope: InpaintingScope,
): InpaintingActionTarget | null {
  if (!currentChapter) {
    return null;
  }
  const page = scope === "page" ? selectedPage : null;
  const pageId = page?.id ?? null;
  if (scope === "page" && !pageId) {
    return null;
  }
  return {
    chapterId: currentChapter.id,
    page,
    pageId,
  };
}

export async function saveDirtyChanges(
  dirty: boolean,
  saveNow: () => Promise<void>,
): Promise<unknown> {
  if (!dirty) {
    return null;
  }
  return saveNow();
}

export async function saveDirtyChangesOrReportFailure(
  dirty: boolean,
  saveNow: () => Promise<void>,
  reportFailure: (error: unknown) => void,
): Promise<boolean> {
  try {
    await saveDirtyChanges(dirty, saveNow);
    return true;
  } catch (error) {
    reportFailure(error);
    return false;
  }
}

export async function refreshLibraryWithStatus(
  refreshLibrary: () => Promise<void>,
  pushStatus: (line: string) => void,
  fallback = "보관함 목록을 새로고침하지 못했습니다.",
): Promise<void> {
  try {
    await refreshLibrary();
  } catch (error) {
    pushStatus(formatErrorMessage(error, fallback));
  }
}
