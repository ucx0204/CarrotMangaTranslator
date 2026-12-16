import type { JobState } from "../../../shared/jobTypes";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { WheelZoomSensitivityPercent } from "../../../shared/settingsTypes";
import type { ProgressSnapshot } from "../lib/jobProgress";
import type { RetouchTool, WorkspaceTool } from "../lib/stageTool";
import type {
  WorkspaceFitMode,
  WorkspaceZoomController,
} from "../lib/workspaceZoom";
import type { WorkspaceInteractionPreviewStore } from "../lib/workspaceInteractionPreview";
import type { ImageStageProps } from "./ImageStage";
import type { AppCommandLabels } from "../lib/appCommandTypes";

export type AppWorkspaceProps = {
  letteringRetouch?: ImageStageProps["letteringRetouch"];
  commandLabels?: AppCommandLabels;
  hasLibraryWorks?: boolean;
  workspacePanelRef: React.RefObject<HTMLElement | null>;
  workspaceZoomControllerRef: React.RefObject<WorkspaceZoomController | null>;
  workspaceFitMode: WorkspaceFitMode;
  workspaceZoom: number;
  wheelZoomSensitivityPercent: WheelZoomSensitivityPercent;
  selectedPage: MangaPage | null;
  selectedPageImageDataUrl: string;
  selectedPageImageLoading?: boolean;
  selectedPageImagePageId: string | null;
  imageRef: ImageStageProps["imageRef"];
  stageRef: ImageStageProps["stageRef"];
  stageSize: ImageStageProps["stageSize"];
  interactionPreviewStore: WorkspaceInteractionPreviewStore;
  selectedBlockId: string | null;
  selectedBlockIds: string[];
  showTextBlocks: boolean;
  showBlockChrome: boolean;
  showSoundEffectReview?: boolean;
  selectedSoundEffectReviewRegionId?: string | null;
  showingOriginalPeek: boolean;
  brushColor: string;
  retouchCursor: ImageStageProps["retouchCursor"];
  retouchOriginalImageDataUrl: string;
  originalImageOpacity: number;
  originalImageOpacityAvailable: boolean;
  maskStrokes: ImageStageProps["maskStrokes"];
  regionBatch?: import("../lib/regionBatchSelection").RegionBatchControls;
  regionSelectionActive: boolean;
  regionTranslationAvailable: boolean;
  regionSelectionRect: ImageStageProps["regionSelectionRect"];
  lastRetouchTool: RetouchTool;
  stageTool: WorkspaceTool;
  stageToolbarHidden: boolean;
  jobActive: boolean;
  jobState: JobState;
  progressSnapshot: ProgressSnapshot | null;
  onSelectStageTool: (tool: WorkspaceTool) => void;
  onToggleRegionTranslation: () => void;
  onToggleStageToolbarHidden: () => void;
  onChangeWorkspaceFitMode: (fitMode: WorkspaceFitMode) => void;
  onChangeWorkspaceZoom: (zoom: number) => void;
  onChangeOriginalImageOpacity: (opacity: number) => void;
  onResetWorkspaceZoom: () => void;
  onZoomInWorkspace: () => void;
  onZoomOutWorkspace: () => void;
  onEffectiveScaleChange?: (scale: number) => void;
  onStagePointerMove: ImageStageProps["onStagePointerMove"];
  onStagePointerUp: ImageStageProps["onStagePointerUp"];
  onStagePointerDown: ImageStageProps["onStagePointerDown"];
  onStagePointerLeave: ImageStageProps["onStagePointerLeave"];
  onApplyBubbleLayoutDraft: NonNullable<
    ImageStageProps["onApplyBubbleLayoutDraft"]
  >;
  onCancelBubbleLayoutDraft: NonNullable<
    ImageStageProps["onCancelBubbleLayoutDraft"]
  >;
  onUndoBubbleLayoutPoint: NonNullable<
    ImageStageProps["onUndoBubbleLayoutPoint"]
  >;
  onBlockPointerDown: ImageStageProps["onBlockPointerDown"];
  onEditBlockText?: () => void;
  onWarpTransformCommit?: ImageStageProps["onWarpTransformCommit"];
  onSelectSoundEffectReviewRegion?: ImageStageProps["onSelectSoundEffectReviewRegion"];
  onDismissSoundEffectReviewRegion?: ImageStageProps["onDismissSoundEffectReviewRegion"];
  onOpenSoundEffectTranslation?: ImageStageProps["onOpenSoundEffectTranslation"];
  onExitSoundEffectReview?: ImageStageProps["onExitSoundEffectReview"];
  onTranslateSoundEffectReviewRegion?: ImageStageProps["onTranslateSoundEffectReviewRegion"];
  onOpenTranslationSource: () => void;
  onOpenBatchImport: () => void;
  onOpenShareImport: () => void;
  onOpenSettings: () => void;
};
