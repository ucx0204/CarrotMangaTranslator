import { createAppUpdateCommands } from "../lib/appUpdateCommands";
import { buildOutputCommands } from "../lib/appOutputCommands";
import { buildWorkContextCommand } from "../lib/workContextCommand";
import {
  buildLinkedResultsCommands,
  type LinkedResultsCommandSource,
} from "../lib/linkedResultsCommands";
import { buildInpaintingCommands } from "../lib/appInpaintingCommands";
import { useMemo } from "react";
import {
  buildRedactionPreparationCommands,
  type RedactionPreparationActions,
} from "../lib/redactionPreparation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import {
  createAppCommandRegistry,
  type AppCommandMap,
  type AppCommandRegistry,
} from "../lib/appCommandTypes";

type UseAppCommandsOptions = {
  redactionPreparation?: RedactionPreparationActions;
  startRegionTranslation?: () => void;
  selectSampledTool?: (tool: "clone" | "heal") => void;
  currentChapter: ChapterSnapshot | null;
  hasLibraryWorks: boolean;
  jobActive: boolean;
  /** AI is unavailable, or a running job blocks the current provider. */
  translationUnavailable?: boolean;
  runAnalysis: (runMode: "pending" | "all") => void;
  openTranslateOptions: () => void;
  openChat?: () => void;
  editBlockText?: () => void;
  generateIdeogramLettering?: () => void;
  openWorkContext?: (workId: string) => void;
  linkedResults?: LinkedResultsCommandSource;
  runCurrentPageInpainting: () => void;
  cancelJob: () => void;
  openImportPreview: (mode: "zip-folder") => Promise<void>;
  openShareImportPreview: () => Promise<void>;
  openSettings: () => Promise<void> | void;
  openLibraryFolder: () => void;
  openLogFolder: () => void;
  openErrorReport: () => void;
  openTranslationSource: () => void;
  openAddChapterPages?: () => void;
  openPageEditor?: () => void;
  openShareExport: () => void;
  openExportOptions?: (kind: "raster" | "psd") => void;
  openShortcutHelp: () => void;
  openTextView: () => void;
  toggleBlockChrome: () => void;
  toggleTextBlocks: () => void;
};

export function useAppCommands(
  options: UseAppCommandsOptions,
): AppCommandRegistry {
  const { t } = useTranslation("renderer");
  const { t: componentText } = useTranslation("components");
  return useMemo(
    () =>
      buildAppCommandRegistry({
        t,
        componentText,
        redactionPreparation: options.redactionPreparation,
        startRegionTranslation: options.startRegionTranslation,
        selectSampledTool: options.selectSampledTool,
        cancelJob: options.cancelJob,
        currentChapter: options.currentChapter,
        hasLibraryWorks: options.hasLibraryWorks,
        jobActive: options.jobActive,
        translationUnavailable: options.translationUnavailable,
        openErrorReport: options.openErrorReport,
        openImportPreview: options.openImportPreview,
        openLibraryFolder: options.openLibraryFolder,
        openLogFolder: options.openLogFolder,
        openSettings: options.openSettings,
        openShareExport: options.openShareExport,
        openExportOptions: options.openExportOptions,
        openShareImportPreview: options.openShareImportPreview,
        openShortcutHelp: options.openShortcutHelp,
        openTextView: options.openTextView,
        openTranslateOptions: options.openTranslateOptions,
        openChat: options.openChat,
        editBlockText: options.editBlockText,
        generateIdeogramLettering: options.generateIdeogramLettering,
        openWorkContext: options.openWorkContext,
        linkedResults: options.linkedResults,
        openTranslationSource: options.openTranslationSource,
        openAddChapterPages: options.openAddChapterPages,
        openPageEditor: options.openPageEditor,
        runAnalysis: options.runAnalysis,
        runCurrentPageInpainting: options.runCurrentPageInpainting,
        toggleBlockChrome: options.toggleBlockChrome,
        toggleTextBlocks: options.toggleTextBlocks,
      }),
    [
      t,
      componentText,
      options.redactionPreparation,
      options.startRegionTranslation,
      options.selectSampledTool,
      options.cancelJob,
      options.currentChapter,
      options.hasLibraryWorks,
      options.jobActive,
      options.translationUnavailable,
      options.openErrorReport,
      options.openImportPreview,
      options.openLibraryFolder,
      options.openLogFolder,
      options.openSettings,
      options.openShareExport,
      options.openExportOptions,
      options.openShareImportPreview,
      options.openShortcutHelp,
      options.openTextView,
      options.openTranslateOptions,
      options.openChat,
      options.editBlockText,
      options.generateIdeogramLettering,
      options.openWorkContext,
      options.linkedResults,
      options.openTranslationSource,
      options.openAddChapterPages,
      options.openPageEditor,
      options.runAnalysis,
      options.runCurrentPageInpainting,
      options.toggleBlockChrome,
      options.toggleTextBlocks,
    ],
  );
}

type LocalizedCommandOptions = UseAppCommandsOptions & {
  t: TFunction<"renderer">;
  componentText: TFunction<"components">;
};

function buildAppCommandRegistry(
  options: LocalizedCommandOptions,
): AppCommandRegistry {
  const byId = {
    ...createAppUpdateCommands(options.componentText),
    ...buildTranslationCommands(options),
    ...buildInpaintingCommands(options),
    ...buildJobCommands(options),
    ...buildChapterCommands(options),
    ...buildOutputCommands(options),
    ...buildGlobalCommands(options),
    ...buildRedactionPreparationCommands(
      options.currentChapter,
      false,
      options.redactionPreparation,
      options.componentText,
    ),
    "open-work-context": buildWorkContextCommand(
      options.currentChapter?.workId ?? null,
      options.openWorkContext,
      options.componentText,
    ),
    ...buildLinkedResultsCommands(
      options.currentChapter,
      options.linkedResults,
      options.componentText,
    ),
  } satisfies AppCommandMap;
  return createAppCommandRegistry(byId);
}

type TranslationCommandId =
  | "edit-block-text"
  | "translate-region"
  | "open-translate-options"
  | "open-chat"
  | "translate-pending"
  | "translate-all";

function buildTranslationCommands({
  editBlockText,
  componentText,
  startRegionTranslation,
  currentChapter,
  translationUnavailable,
  openTranslateOptions,
  openChat,
  runAnalysis,
  t,
}: LocalizedCommandOptions): Pick<AppCommandMap, TranslationCommandId> {
  const paletteVisible = Boolean(currentChapter) && !translationUnavailable;
  return {
    "open-translate-options": {
      id: "open-translate-options",
      label: t("commands.translate.label"),
      hint: t("commands.translate.hint"),
      keywords: t("commands.translate.keywords"),
      paletteVisible: Boolean(currentChapter),
      run: openTranslateOptions,
    },
    "open-chat": {
      id: "open-chat",
      label: t("commands.chat.label"),
      paletteVisible: true,
      run: () => openChat?.(),
    },
    "edit-block-text": {
      id: "edit-block-text",
      label: componentText("format.characterFormat.editText"),
      paletteVisible: Boolean(currentChapter && editBlockText),
      run: () => editBlockText?.(),
    },
    "translate-region": {
      id: "translate-region",
      label: t("regionTranslation.title"),
      paletteVisible: paletteVisible && Boolean(startRegionTranslation),
      run: () => startRegionTranslation?.(),
    },
    "translate-pending": {
      id: "translate-pending",
      label: t("commands.translatePending.label"),
      hint: t("commands.translatePending.hint"),
      keywords: t("commands.translatePending.keywords"),
      paletteVisible,
      run: () => void runAnalysis("pending"),
    },
    "translate-all": {
      id: "translate-all",
      label: t("commands.translateAll.label"),
      hint: t("commands.translateAll.hint"),
      keywords: t("commands.translateAll.keywords"),
      paletteVisible,
      run: () => void runAnalysis("all"),
    },
  };
}

function buildJobCommands({
  jobActive,
  cancelJob,
  t,
}: LocalizedCommandOptions): Pick<AppCommandMap, "cancel-job"> {
  return {
    "cancel-job": {
      id: "cancel-job",
      label: t("commands.cancelJob.label"),
      keywords: t("commands.cancelJob.keywords"),
      paletteVisible: jobActive,
      run: cancelJob,
    },
  };
}

type ChapterCommandId =
  | "add-chapter-pages"
  | "edit-pages"
  | "toggle-block-chrome"
  | "toggle-text-blocks"
  | "gather-text";

function buildChapterCommands({
  currentChapter,
  jobActive,
  componentText,
  openAddChapterPages,
  openPageEditor,
  openTextView,
  toggleBlockChrome,
  toggleTextBlocks,
  t,
}: LocalizedCommandOptions): Pick<AppCommandMap, ChapterCommandId> {
  const paletteVisible = Boolean(currentChapter);
  return {
    "add-chapter-pages": {
      id: "add-chapter-pages",
      label: componentText("import.addPages"),
      paletteVisible: Boolean(
        currentChapter && !jobActive && openAddChapterPages,
      ),
      run: () => {
        if (currentChapter && !jobActive) openAddChapterPages?.();
      },
    },

    "edit-pages": {
      id: "edit-pages",
      label: componentText("pageEditor.title"),
      paletteVisible: Boolean(currentChapter && !jobActive && openPageEditor),
      run: () => {
        if (currentChapter && !jobActive) openPageEditor?.();
      },
    },
    "toggle-block-chrome": {
      id: "toggle-block-chrome",
      label: t("commands.toggleBlockChrome.label"),
      keywords: t("commands.toggleBlockChrome.keywords"),
      paletteVisible,
      run: toggleBlockChrome,
    },
    "toggle-text-blocks": {
      id: "toggle-text-blocks",
      label: t("commands.toggleTextBlocks.label"),
      keywords: t("commands.toggleTextBlocks.keywords"),
      paletteVisible,
      run: toggleTextBlocks,
    },
    "gather-text": {
      id: "gather-text",
      label: t("commands.gatherText.label"),
      hint: t("commands.gatherText.hint"),
      keywords: t("commands.gatherText.keywords"),
      paletteVisible,
      run: openTextView,
    },
  };
}

type GlobalCommandId =
  | "open-translate-source"
  | "open-batch"
  | "open-share-import"
  | "open-share-export"
  | "open-settings"
  | "open-library-folder"
  | "open-log-folder"
  | "report-problem"
  | "show-shortcuts";

function buildGlobalCommands({
  hasLibraryWorks,
  openImportPreview,
  openShareImportPreview,
  openSettings,
  openLibraryFolder,
  openLogFolder,
  openErrorReport,
  openTranslationSource,
  openShareExport,
  openShortcutHelp,
  t,
}: LocalizedCommandOptions): Pick<AppCommandMap, GlobalCommandId> {
  return {
    "open-translate-source": {
      id: "open-translate-source",
      label: t("commands.importSource.label"),
      hint: t("commands.importSource.hint"),
      keywords: t("commands.importSource.keywords"),
      paletteVisible: true,
      run: openTranslationSource,
    },
    "open-batch": {
      id: "open-batch",
      label: t("commands.batchTranslate.label"),
      keywords: t("commands.batchTranslate.keywords"),
      paletteVisible: true,
      run: () => void openImportPreview("zip-folder"),
    },
    "open-share-import": {
      id: "open-share-import",
      label: t("commands.importShare.label"),
      keywords: t("commands.importShare.keywords"),
      paletteVisible: true,
      run: () => void openShareImportPreview(),
    },
    "open-share-export": {
      id: "open-share-export",
      label: t("commands.exportShare.label"),
      keywords: t("commands.exportShare.keywords"),
      paletteVisible: hasLibraryWorks,
      run: hasLibraryWorks ? openShareExport : () => undefined,
    },
    "open-settings": {
      id: "open-settings",
      label: t("commands.openSettings.label"),
      keywords: t("commands.openSettings.keywords"),
      paletteVisible: true,
      run: () => void openSettings(),
    },
    "open-library-folder": {
      id: "open-library-folder",
      label: t("commands.openLibrary.label"),
      keywords: t("commands.openLibrary.keywords"),
      paletteVisible: true,
      run: openLibraryFolder,
    },
    "open-log-folder": {
      id: "open-log-folder",
      label: t("commands.openLogs.label"),
      keywords: t("commands.openLogs.keywords"),
      paletteVisible: true,
      run: openLogFolder,
    },
    "report-problem": {
      id: "report-problem",
      label: t("commands.reportProblem.label"),
      keywords: t("commands.reportProblem.keywords"),
      paletteVisible: true,
      run: openErrorReport,
    },
    "show-shortcuts": {
      id: "show-shortcuts",
      label: t("commands.shortcutHelp.label"),
      keywords: t("commands.shortcutHelp.keywords"),
      paletteVisible: true,
      run: openShortcutHelp,
    },
  };
}
