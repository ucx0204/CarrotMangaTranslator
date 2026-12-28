import type { z } from "zod";
import type { SoundEffectIdeogramOptionsSchema } from "./ideogramGenerationSchemas";
import type { BBox } from "./textTypes";
import type { ChapterSnapshot } from "./libraryTypes";
import type { TranslationCompletionWorkflow } from "./libraryTypes";
import type { JobFailureGuidance } from "./jobTypes";
import type { CumulativeContextDetail } from "./settingsTypes";
import type { PageTimingSessionRef } from "./pageProcessingTiming";

export type AnalysisBlockMode = "auto" | "keep";

type TranslationRunOptions = {
  codexTypesetting?: import("./codexTypesettingTypes").CodexTypesettingOptions;
  /** Renderer-owned wall-clock session shared with automatic inpainting. */
  timingSession?: PageTimingSessionRef;
  collectPageContext?: boolean;
  cumulativeContextDetail?: CumulativeContextDetail;
  /** Insert natural hard line breaks into translated text for the detected block size. */
  naturalTextLayout?: boolean;
  /** Choose locale-compatible fonts for newly detected translation blocks. */
  autoFontMatching?: boolean;
  /** Match nominal text size to reliable source glyphs; never enables box fitting. */
  aiFontSizeMatching?: boolean;
  /** @deprecated Read compatibility for older renderer requests. */
  fontSizeAutoFit?: boolean;
  /** Required downstream stage for a combined translation workflow. */
  completionWorkflow?: TranslationCompletionWorkflow;
};

export type StartAnalysisRequest = TranslationRunOptions &
  (
    | {
        chapterId: string;
        runMode: "pending";
        blockMode?: AnalysisBlockMode;
      }
    | {
        chapterId: string;
        runMode: "all";
        blockMode?: AnalysisBlockMode;
      }
    | {
        chapterId: string;
        runMode: "single-page";
        pageId: string;
        blockMode?: AnalysisBlockMode;
      }
    | {
        chapterId: string;
        runMode: "page-set";
        pageIds: string[];
        /** Included pages that must restart at the translation model. */
        restartPageIds?: string[];
        blockMode?: AnalysisBlockMode;
      }
  );

export type StartAnalysisResult = {
  status: "completed" | "cancelled" | "failed";
  chapter?: ChapterSnapshot;
  warnings?: string[];
  error?: string;
  /** Settings advice independent of whether queued work may continue. */
  failureGuidance?: JobFailureGuidance;
  /** Persisted page failures; later queued chapters may run even with guidance. */
  failureScope?: "page";
};

export type RegionAnalysisRequest = {
  textReviewSessionId?: string;
  eraseOriginal?: boolean;
  ideogramLettering?: SoundEffectIdeogramOptions;
  codexTypesetting?: import("./codexTypesettingTypes").CodexTypesettingOptions;
  pageRevision?: string;
  chapterId: string;
  pageId: string;
  bbox: BBox;
};

export type RegionSelectionItem = { id: string; bbox: BBox };

export type RegionBatchRequest = Pick<
  RegionAnalysisRequest,
  "chapterId" | "pageId" | "textReviewSessionId"
> & {
  pageRevision: string;
  regions: RegionSelectionItem[];
};

export type RegionBatchResult = RegionAnalysisResult & {
  outcomes?: Array<{ id: string; status: "translated" | "empty" | "failed" }>;
};

export type RegionAnalysisResult = Omit<StartAnalysisResult, "status"> & {
  status: StartAnalysisResult["status"] | "partial";
  history?: import("./inpaintingTypes").InpaintingHistoryTransactionRef;
  pageId?: string;
  blockIds?: string[];
};

export type SoundEffectIdeogramOptions = z.infer<
  typeof SoundEffectIdeogramOptionsSchema
>;

export type StartSoundEffectTranslationRequest = {
  resumeImageRunId?: string;
  codexTypesetting?: import("./codexTypesettingTypes").CodexTypesettingOptions;
  ideogramLettering?: SoundEffectIdeogramOptions;
  chapterId: string;
  targets: Array<{
    pageId: string;
    pageRevision: string;
    /** Omitted means every still-pending region on the stored page. */
    regionIds?: string[];
  }>;
  inpaintAfterTranslation: boolean;
  /** Match each created SFX block to the visible source lettering. */
  autoFontMatching?: boolean;
};

export type SoundEffectImageRecovery = {
  runId: string;
  chapterId: string;
  targets: StartSoundEffectTranslationRequest["targets"];
  blockCount: number;
  eraseOriginal: boolean;
  output: "text" | "image";
  ideogramLettering?: SoundEffectIdeogramOptions;
};

export type PrepareSoundEffectTranslationRequest = {
  chapterId: string;
  pages: Array<{
    pageId: string;
    pageRevision: string;
    includedRegionIds: string[];
    /** Skip this run while retaining the candidates for later review. */
    excludedRegionIds?: string[];
    editedRegions: Array<{ regionId: string; bbox: BBox }>;
    addedRegions: Array<{ regionId: string; bbox: BBox }>;
    dismissedRegionIds: string[];
  }>;
};

export type PrepareSoundEffectTranslationResult = {
  chapter: ChapterSnapshot;
  targets: StartSoundEffectTranslationRequest["targets"];
  includedRegionCount: number;
  dismissedRegionCount: number;
};

export type RestoreSoundEffectReviewRequest = {
  chapterId: string;
  pages: Array<{
    pageId: string;
    pageRevision: string;
    regionIds: string[];
  }>;
};

export type StartSoundEffectTranslationResult = {
  status: "completed" | "partial" | "cancelled" | "failed";
  chapter?: ChapterSnapshot;
  createdBlocksByPage: Array<{ pageId: string; blockIds: string[] }>;
  translatedRegionCount: number;
  remainingRegionCount: number;
  warnings?: string[];
  error?: string;
};
