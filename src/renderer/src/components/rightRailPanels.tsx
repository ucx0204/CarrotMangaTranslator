import React from "react";
import { useTranslation } from "react-i18next";
import type { CurrentViewContext } from "../../../shared/chatTypes";
import type { ChapterSnapshot, MangaPage } from "../../../shared/libraryTypes";
import type { JobState } from "../../../shared/jobTypes";
import type { TranslationBlock } from "../../../shared/textTypes";
import type { ProgressSnapshot } from "../lib/jobProgress";
import type { AutoInpaintingEntryScope } from "../lib/autoInpaintingSelection";
import { isRetouchTool, type WorkspaceTool } from "../lib/stageTool";
import { EditorPanelSlot } from "../panels/EditorPanelSlot";
import { InpaintingControlPanel } from "./InpaintingControlPanel";
import { ChapterTaskHub } from "./RunStatusPanels";
import { PageBlockListPanel } from "./PageBlockListPanel";
import type { RightRailMode } from "../app/session/useAppSessionUiState";
import type { BlockReadingDirection } from "../../../shared/blockReadingOrder";
import type { ChapterSaveStatus } from "../hooks/chapterPersistenceTypes";
import type { LinkedWorkspaceStatus } from "../../../shared/linkedWorkspaceTypes";
import type { CompletionSoundPreferences } from "../hooks/useCompletionSound";
import type { AppOperationActivityEvent } from "../../../shared/appOperationTypes";
import type { StatusLogEntry } from "../hooks/useStatusLog";
import {
  resolveAppCommandLabel,
  type AppCommandLabels,
} from "../lib/appCommandTypes";

export type UnifiedRightRailProps = {
  chatOpen?: boolean;
  commandLabels?: AppCommandLabels;
  onOpenChat?: () => void;
  onCloseChat?: () => void;
  chatContext?: CurrentViewContext;
  getChatContextForSend?: () => CurrentViewContext;
  blockReadingSize?: number;
  onBlockReadingSizeChange?: (size: number) => void;
  aiUnavailable?: boolean;
  codexErasureAvailable?: boolean;
  codexErasureBusy?: boolean;
  brushColor: string;
  brushRadius: number;
  canRedo: boolean;
  canUndo: boolean;
  compareAvailable: boolean;
  completionSoundMuted: boolean;
  completionSoundVolume: number;
  completionSoundTranslationMuted?: boolean;
  completionSoundSoundEffectMuted?: boolean;
  completionSoundSourceErasingMuted?: boolean;
  completionSoundResearchMuted?: boolean;
  completionSoundFailureMuted?: boolean;
  currentChapter: ChapterSnapshot | null;
  flowActive: boolean;
  editorDisabled: boolean;
  exclusiveActivityActive?: boolean;
  jobActive: boolean;
  jobState: JobState;
  operationActivity?: AppOperationActivityEvent | null;
  maskStrokeCount: number;
  linkedWorkspaceStatus?: LinkedWorkspaceStatus | null;
  linkedWorkspaceViewBusy?: boolean;
  linkedWorkspaceOrganizing?: boolean;
  peeking: boolean;
  progressSnapshot: ProgressSnapshot | null;
  redoLabel?: string | null;
  resetAvailable: boolean;
  selectedBlock: TranslationBlock | null;
  selectedBlockId: string | null;
  selectedBlockIds?: string[];
  selectedPage: MangaPage | null;
  rightRailMode: RightRailMode;
  saveStatus: ChapterSaveStatus;
  blockReadingDirection: BlockReadingDirection;
  canRunBubbleLayout: boolean;
  showBlockChrome: boolean;
  showProgressBar: boolean;
  showTextBlocks: boolean;
  stageTool: WorkspaceTool;
  statusEntries?: StatusLogEntry[];
  statusLines: string[];
  undoLabel?: string | null;
  onBrushColorChange: (value: string) => void;
  onBrushRadiusChange: (value: number) => void;
  onAdjustPatternMask?: (deltaPx: number) => void;
  onCancelJob: () => void;
  onCancelOperation?: () => void;
  onClearStatusLines: () => void;
  onCompletionSoundChange: (preferences: CompletionSoundPreferences) => void;
  onClearPatternMask: () => void;
  onOpenExport: () => void;
  onOpenPsdExport?: () => void;
  onViewLinkedResults?: () => void;
  onRetryLinkedResults?: () => void;
  onOpenPreviousLinkedResults?: () => void;
  onOpenErrorReport: () => void;
  onReviewResults: () => void;
  onRetryPage: (pageId: string) => void;
  onOpenStyleGuide: () => void;
  onOpenTextView: () => void;
  onOpenTranslateOptions: () => void;
  onOpenBlockEditor: (blockId: string) => void;
  onPeekToggle: () => void;
  onRedo: () => void;
  onResetPage: () => void;
  onRunDrawnPattern: (engine?: "codex") => void;
  onRunBubbleLayout: () => void;
  onRetrySave: () => void;
  onToggleBlocks: () => void;
  onToggleChrome: () => void;
  onUndo: () => void;
  onSelectBlock: (blockId: string) => void;
  onChangeBlockSelection?: (
    blockIds: string[],
    primaryBlockId: string | null,
  ) => void;
  onMoveBlockInReadingOrder?: (blockId: string, direction: -1 | 1) => void;
  onSortReadingOrder?: () => void;
  onUpdateBlock: (blockId: string, patch: Partial<TranslationBlock>) => void;
  onOpenAutoInpaintingOptions: (scope: AutoInpaintingEntryScope) => void;
};

export function UnifiedRightRail(
  props: UnifiedRightRailProps,
): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <>
      {props.currentChapter ? (
        <ChapterTaskHub
          translateLabel={resolveAppCommandLabel(
            props.commandLabels,
            "open-translate-options",
            t("translationOptions.workspaceAction"),
          )}
          chatTranslateLabel={resolveAppCommandLabel(
            props.commandLabels,
            "open-chat",
            t("chat.translateInChat"),
          )}
          currentChapter={props.currentChapter}
          canRunBubbleLayout={props.canRunBubbleLayout}
          hasSelectedPage={Boolean(props.selectedPage)}
          flowActive={props.flowActive}
          jobActive={props.jobActive}
          exportLabel={resolveAppCommandLabel(
            props.commandLabels,
            "open-export-options",
            t("inpainting.export.resultAction"),
          )}
          psdExportLabel={resolveAppCommandLabel(
            props.commandLabels,
            "open-psd-export-options",
            t("inpainting.export.psdAction"),
          )}
          onOpenExport={props.onOpenExport}
          onOpenPsdExport={props.onOpenPsdExport ?? NOOP}
          onOpenTranslateOptions={props.onOpenTranslateOptions}
          onOpenChat={props.onOpenChat}
          onOpenAutoInpaintingOptions={props.onOpenAutoInpaintingOptions}
          onRunBubbleLayout={props.onRunBubbleLayout}
          linkedWorkspaceStatus={props.linkedWorkspaceStatus ?? null}
          linkedWorkspaceViewBusy={props.linkedWorkspaceViewBusy ?? false}
          linkedWorkspaceOrganizing={props.linkedWorkspaceOrganizing ?? false}
          viewResultsLabel={resolveAppCommandLabel(
            props.commandLabels,
            "view-linked-results",
            t("inpainting.export.viewResults"),
          )}
          onViewLinkedResults={props.onViewLinkedResults ?? NOOP}
          onRetryLinkedResults={props.onRetryLinkedResults ?? NOOP}
          onOpenPreviousLinkedResults={
            props.onOpenPreviousLinkedResults ?? NOOP
          }
        />
      ) : null}
      <ContextualRightRailPanel {...props} />
    </>
  );
}

function ContextualRightRailPanel(
  props: UnifiedRightRailProps,
): React.JSX.Element | null {
  if (isRetouchTool(props.stageTool)) {
    return (
      <InpaintingControlPanel
        aiUnavailable={props.aiUnavailable}
        codexErasureAvailable={props.codexErasureAvailable}
        codexErasureBusy={props.codexErasureBusy}
        brushColor={props.brushColor}
        brushRadius={props.brushRadius}
        hasSelectedPage={Boolean(props.selectedPage)}
        jobActive={props.jobActive}
        jobState={props.jobState}
        maskStrokeCount={props.maskStrokeCount}
        mode="retouch"
        onBrushColorChange={props.onBrushColorChange}
        onBrushRadiusChange={props.onBrushRadiusChange}
        onAdjustPatternMask={props.onAdjustPatternMask ?? NOOP_ADJUST_MASK}
        onCancelJob={props.onCancelJob}
        onClearPatternMask={props.onClearPatternMask}
        onRunDrawnPattern={props.onRunDrawnPattern}
        progressSnapshot={props.progressSnapshot}
        tool={props.stageTool}
      />
    );
  }
  if (props.rightRailMode === "block-editor" && props.selectedBlock) {
    return <EditorPanelSlot />;
  }
  if (props.selectedPage) {
    return (
      <PageBlockListPanel
        readingSize={props.blockReadingSize}
        onReadingSizeChange={props.onBlockReadingSizeChange}
        disabled={props.editorDisabled}
        page={props.selectedPage}
        readingDirection={props.blockReadingDirection}
        selectedBlockId={props.selectedBlockId}
        selectedBlockIds={props.selectedBlockIds ?? []}
        onChangeSelection={props.onChangeBlockSelection}
        onMoveBlock={props.onMoveBlockInReadingOrder}
        onOpenEditor={props.onOpenBlockEditor}
        onSelectBlock={props.onSelectBlock}
        onSortReadingOrder={props.onSortReadingOrder}
        onUpdateBlock={props.onUpdateBlock}
      />
    );
  }
  return null;
}

const NOOP = (): void => undefined;
const NOOP_ADJUST_MASK = (): void => undefined;
