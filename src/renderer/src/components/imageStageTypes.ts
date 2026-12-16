import type {
  BBox,
  TranslationBlock,
  WarpTransform,
} from "../../../shared/textTypes";
import type { InpaintingMaskStroke } from "../../../shared/inpaintingTypes";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { DragMode } from "../lib/workspaceInteractionTypes";
import type { ViewportSize } from "../lib/overlayLayout";
import type { StageTool } from "../lib/stageTool";
import type { WorkspaceInteractionPreviewStore } from "../lib/workspaceInteractionPreview";
import type { SoundEffectReviewRegion } from "../../../shared/soundEffectReview";

export type ImageStageProps = {
  letteringRetouch?: import("./GeneratedLetteringRetouchLayer").LetteringRetouchProps;
  page: MangaPage;
  imageDataUrl: string;
  imageLoading?: boolean;
  imageRef: React.RefObject<HTMLImageElement | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  stageSize: ViewportSize | null;
  textLayoutStageSize: ViewportSize | null;
  interactionPreviewStore: WorkspaceInteractionPreviewStore;
  selectedBlockId: string | null;
  selectedBlockIds?: string[];
  showTextBlocks: boolean;
  showBlockChrome: boolean;
  showSoundEffectReview?: boolean;
  selectedSoundEffectReviewRegionId?: string | null;
  hideEditingOverlays?: boolean;
  blockPointerDisabled?: boolean;
  blockEditingDisabled?: boolean;
  retouchCursor?: {
    radiusPx: number;
    mode:
      | "clone"
      | "heal"
      | "brush"
      | "rectangle"
      | "ellipse"
      | "eraser"
      | "eraser-rectangle"
      | "mask";
    color: string;
  } | null;
  retouchOriginalImageDataUrl?: string;
  originalImageDataUrl?: string;
  originalImageOpacity?: number;
  maskStrokes?: InpaintingMaskStroke[];
  regionBatch?: import("../lib/regionBatchSelection").RegionBatchControls;
  regionSelectionActive: boolean;
  regionSelectionRect: BBox | null;
  stageTool?: StageTool;
  onStagePointerMove: (event: React.PointerEvent) => void;
  onStagePointerUp: (event: React.PointerEvent) => void;
  onStagePointerDown: (event: React.PointerEvent) => void;
  onStagePointerLeave?: (event: React.PointerEvent) => void;
  onApplyBubbleLayoutDraft?: () => void;
  onCancelBubbleLayoutDraft?: () => void;
  onUndoBubbleLayoutPoint?: () => void;
  onEditBlockText?: () => void;
  onBlockPointerDown: (
    event: React.PointerEvent,
    block: TranslationBlock,
    mode: DragMode,
  ) => void;
  onWarpTransformCommit?: (blockId: string, transform: WarpTransform) => void;
  onSelectSoundEffectReviewRegion?: (regionId: string | null) => void;
  onDismissSoundEffectReviewRegion?: (regionId: string) => void;
  onOpenSoundEffectTranslation?: () => void;
  onExitSoundEffectReview?: () => void;
  onTranslateSoundEffectReviewRegion?: (
    region: SoundEffectReviewRegion,
  ) => void;
};

export type RetouchStageModel = {
  maskStrokePaths: Array<{ path: string; width: number }>;
};
