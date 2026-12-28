import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type {
  ChapterSnapshot,
  LibraryIndex,
} from "../../../shared/libraryTypes";
import type { RenameTarget } from "../lib/libraryRenameTypes";
import type { ConfirmDialogState } from "./useConfirmDialog";
import type { InpaintingMaskStroke } from "../../../shared/inpaintingTypes";
import type { ChapterBulkDeleteController } from "./chapterBulkDeleteTypes";
import type { LibraryResultActions } from "../lib/libraryResultMenuItems";
import type { ChapterGroupMove } from "../lib/chapterBulkSelection";

type AskConfirm = (
  title: string,
  message: string,
  detail?: string,
  option?: ConfirmDialogState["option"],
) => Promise<boolean>;

export type UseLibraryActionsOptions = {
  askConfirm: AskConfirm;
  clearDirtyTracking: () => void;
  currentChapter: ChapterSnapshot | null;
  currentChapterRef: MutableRefObject<ChapterSnapshot | null>;
  dirty: boolean;
  hasPendingInpaintingMask?: boolean;
  patternMaskStrokesByPage?: Record<string, InpaintingMaskStroke[]>;
  library: LibraryIndex;
  onChapterOpened?: () => void;
  pushStatus: (line: string) => void;
  resetSaveBaseline: (chapter?: ChapterSnapshot | null) => void;
  saveNow: () => Promise<void>;
  clearPendingInpaintingMasks?: () => void;
  setCurrentChapter: Dispatch<SetStateAction<ChapterSnapshot | null>>;
  setLibrary: Dispatch<SetStateAction<LibraryIndex>>;
  setSelectedBlockId: Dispatch<SetStateAction<string | null>>;
  setSelectedPageId: Dispatch<SetStateAction<string | null>>;
};

export type ApplyChapterAction = (
  chapter: ChapterSnapshot | undefined,
  fallbackStatus?: string,
) => void;

export type LibraryChapterSelectionActions = {
  applyChapter: ApplyChapterAction;
  clearCurrentChapter: () => void;
  openChapter: (chapterId: string) => Promise<void>;
  refreshLibrary: () => Promise<void>;
};

export type LibraryRenameActions = {
  chapterBulkDelete: ChapterBulkDeleteController;
  deleteRenameTarget: (target?: RenameTarget) => Promise<void>;
  renameBusy: boolean;
  renameChapter: (chapterId: string) => void;
  renameTarget: RenameTarget | null;
  renameWork: (workId: string) => void;
  setRenameTarget: Dispatch<SetStateAction<RenameTarget | null>>;
  submitRename: (title: string, moveResultFolders?: boolean) => Promise<void>;
};

export type LibraryReorderActions = {
  openPageEditor: () => void;
  pageEditor: {
    chapter: ChapterSnapshot;
    workTitle: string;
    onClose: () => void;
    onReload: () => Promise<ChapterSnapshot>;
    onSave: (
      request: import("../../../shared/pageOrganization").EditPageOrganizationRequest,
    ) => Promise<void>;
  } | null;
  reorderChapterInLibrary: (
    workId: string,
    source: string | ChapterGroupMove,
    targetChapterId: string,
  ) => void;
  reorderPageInChapter: (sourcePageId: string, targetPageId: string) => void;
};

export type UseLibraryActionsResult = LibraryChapterSelectionActions &
  LibraryRenameActions &
  LibraryReorderActions & {
    saveSoundEffectText: (
      request: import("../../../shared/ipcSoundEffectReviewSchemas").SaveSoundEffectTextRequest,
    ) => Promise<ChapterSnapshot>;
    restoreSoundEffectReview: (
      request: import("../../../shared/analysisTypes").RestoreSoundEffectReviewRequest,
    ) => Promise<ChapterSnapshot>;
    dismissSoundEffectReviewRegion: (
      pageId: string,
      regionId: string,
    ) => Promise<void>;
    removePage: (pageId: string) => Promise<void>;
  };

export type LibraryContextActions = {
  selection: ChapterBulkDeleteController;
  openContext: (workId: string) => void;
  deleteTarget: (target: RenameTarget) => void;
  results?: LibraryResultActions;
};
