import type { RedactionPreparationActions } from "../../lib/redactionPreparation";
import { type Dispatch, type SetStateAction } from "react";
import type { ChapterSnapshot } from "../../../../shared/libraryTypes";
import type { AppCommandRegistry } from "../../lib/appCommandTypes";
import { useAppCommands } from "../../hooks/useAppCommands";
import type { LinkedResultsController } from "../../hooks/useLinkedWorkspaceController";

type UseAppSessionCommandControllerArgs = {
  redactionPreparation: RedactionPreparationActions;
  startRegionTranslation: () => void;
  selectSampledTool?: (tool: "clone" | "heal") => void;
  cancelJob: () => void;
  currentChapter: ChapterSnapshot | null;
  hasLibraryWorks: boolean;
  jobActive: boolean;
  /** A running job the current translation provider cannot run beside. */
  translationBlocked?: boolean;
  aiUnavailable?: boolean;
  openImportPreview: (mode: "zip-folder") => Promise<void>;
  openLibraryFolder: () => void;
  openLogFolder: () => void;
  openErrorReport: () => void;
  openSettings: () => Promise<void> | void;
  openShareImportPreview: () => Promise<void>;
  runAnalysis: (runMode: "pending" | "all") => void;
  runCurrentPageInpainting: () => void;
  setShareExportOpen: Dispatch<SetStateAction<boolean>>;
  openExportOptions: (kind: "raster" | "psd") => void;
  setShortcutHelpOpen: Dispatch<SetStateAction<boolean>>;
  openTextView: () => void;
  openPageEditor?: () => void;
  setShowBlockChrome: Dispatch<SetStateAction<boolean>>;
  setShowTextBlocks: Dispatch<SetStateAction<boolean>>;
  openTranslateOptions: () => void;
  openChat?: () => void;
  editBlockText?: () => void;
  generateIdeogramLettering?: () => void;
  openWorkContext?: (workId: string) => void;
  linkedResults?: LinkedResultsController;
  setTranslationSourceOpen: Dispatch<SetStateAction<boolean>>;
  setAddPagesChapter: Dispatch<SetStateAction<ChapterSnapshot | null>>;
};

export function useAppSessionCommandController({
  selectSampledTool,
  redactionPreparation,
  startRegionTranslation,
  cancelJob,
  currentChapter,
  hasLibraryWorks,
  jobActive,
  translationBlocked,
  aiUnavailable,
  openImportPreview,
  openLibraryFolder,
  openLogFolder,
  openErrorReport,
  openSettings,
  openShareImportPreview,
  runAnalysis,
  runCurrentPageInpainting,
  setShareExportOpen,
  openExportOptions,
  setShortcutHelpOpen,
  openTextView,
  openPageEditor,
  setShowBlockChrome,
  setShowTextBlocks,
  openTranslateOptions,
  openChat,
  editBlockText,
  generateIdeogramLettering,
  openWorkContext,
  linkedResults,
  setTranslationSourceOpen,
  setAddPagesChapter,
}: UseAppSessionCommandControllerArgs): AppCommandRegistry {
  return useAppCommands({
    selectSampledTool,
    redactionPreparation,
    startRegionTranslation,
    cancelJob,
    currentChapter,
    hasLibraryWorks,
    jobActive,
    translationUnavailable:
      Boolean(aiUnavailable) || (translationBlocked ?? jobActive),
    openImportPreview: (mode) => {
      setAddPagesChapter(null);
      return openImportPreview(mode);
    },
    openLibraryFolder,
    openLogFolder,
    openErrorReport,
    openSettings,
    openShareExport: () => setShareExportOpen(true),
    openExportOptions,
    openShareImportPreview,
    openShortcutHelp: () => setShortcutHelpOpen(true),
    openTextView,
    openPageEditor,
    toggleBlockChrome: () => setShowBlockChrome((visible) => !visible),
    toggleTextBlocks: () => setShowTextBlocks((visible) => !visible),
    openTranslateOptions,
    openChat,
    editBlockText,
    generateIdeogramLettering,
    openWorkContext,
    linkedResults,
    openTranslationSource: () => {
      setAddPagesChapter(null);
      setTranslationSourceOpen(true);
    },
    openAddChapterPages: () => {
      setAddPagesChapter(currentChapter);
      setTranslationSourceOpen(true);
    },
    runAnalysis,
    runCurrentPageInpainting,
  });
}
