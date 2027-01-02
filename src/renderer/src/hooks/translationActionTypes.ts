import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { AnalysisBlockMode } from "../../../shared/analysisTypes";
import type { JobState } from "../../../shared/jobTypes";
import type {
  ChapterSnapshot,
  LibraryIndex,
  MangaPage,
} from "../../../shared/libraryTypes";
import type { BBox } from "../../../shared/textTypes";
import type {
  PrepareSoundEffectTranslationRequest,
  SoundEffectIdeogramOptions,
  StartSoundEffectTranslationRequest,
  StartSoundEffectTranslationResult,
} from "../../../shared/analysisTypes";
import type { TranslationWorkflowMode } from "../../../shared/settingsTypes";
import type { CumulativeContextDetail } from "../../../shared/settingsTypes";
import type { LiveChapterMergeOptions } from "../lib/chapterSync";
import type { ChapterRunSelection } from "../lib/translationSelection";
import type { RunAnalysisOutcome } from "./translationFlowHelpers";
import type { AppActivityState } from "../../../shared/appActivityTypes";

export type RunAnalysisMode = "pending" | "all" | "single-page" | "page-set";

export type TranslationFlowOptions = {
  /** An enqueued flow can start after the user navigates away. */
  queuedFrom?: Pick<ChapterSnapshot, "id" | "workId">;
  codexTypesetting?: import("../../../shared/codexTypesettingTypes").CodexTypesettingOptions;
  selection: ChapterRunSelection[];
  workflowMode: TranslationWorkflowMode;
  cumulativeContextDetail?: CumulativeContextDetail;
  blockMode: AnalysisBlockMode;
  autoFontMatching?: boolean;
  aiFontSizeMatching?: boolean;
  naturalTextLayout?: boolean;
  eraseOriginalWorkflow?: boolean;
  inpaintingEngine?: "codex";
  bubbleLayoutWorkflow?: boolean;
};

export type UseTranslationActionsOptions = {
  settings?: import("../../../shared/settingsTypes").AppSettings | null;
  codexUnavailable?: boolean;
  clearPageImageCache: () => void;
  clearRetouchHistory: () => void;
  currentChapter: ChapterSnapshot | null;
  currentChapterRef: MutableRefObject<ChapterSnapshot | null>;
  flowCancellationRef?: MutableRefObject<boolean>;
  /** A job the current provider cannot run beside (translation starts). */
  jobActive: boolean;
  /** Any model job is running; exclusive local-model work waits for none. */
  modelResourceBusy?: boolean;
  /** Any renderer flow, including shared page workflows. */
  rendererFlowActiveRef?: MutableRefObject<boolean>;
  /** A multi-pass flow that owns the shared cancellation flag. */
  exclusiveFlowActiveRef?: MutableRefObject<boolean>;
  activities?: AppActivityState | null;
  library: LibraryIndex;
  mergeLiveChapter: (
    chapter: ChapterSnapshot,
    options?: LiveChapterMergeOptions,
  ) => void;
  beforeTranslate?: () => Promise<void>;
  pushStatus: (line: string, chapterId?: string) => void;
  refreshLibrary: () => Promise<void>;
  saveNow: () => Promise<void>;
  savePageNow?: (chapterId: string, pageId: string) => Promise<void>;
  syncSavedPageVersion: (chapter: ChapterSnapshot, pageId: string) => void;
  selectedPage: MangaPage | null;
  translationWorkflowDefault?: TranslationWorkflowMode;
  cumulativeContextDetailDefault?: CumulativeContextDetail;
  autoFontMatchingDefault?: boolean;
  aiFontSizeMatchingDefault?: boolean;
  naturalTextLayoutDefault?: boolean;
  recordImageEdit: (entry: {
    label: string;
    transactionId: string;
    chapterId?: string;
  }) => void;
  recordTranslationCheckpoint?: (input: {
    before: ChapterSnapshot;
    after: ChapterSnapshot;
    pageIds: string[];
    label: string;
  }) => void;
  setCurrentChapter: Dispatch<SetStateAction<ChapterSnapshot | null>>;
  setFlowActive: (active: boolean, mode?: "exclusive" | "shared") => void;
  setShowBlockChrome: (visible: boolean) => void;
  setJobState: Dispatch<SetStateAction<JobState>>;
  setSelectedBlockId: Dispatch<SetStateAction<string | null>>;
};

export type TranslationActions = {
  runPageWorkflow: (
    request: import("../../../shared/pageWorkflowTypes").PageWorkflowRequest,
  ) => Promise<void>;
  /** Why the workflow cannot start beside running jobs, or null. */
  pageWorkflowStartIssue: (
    request: import("../../../shared/pageWorkflowTypes").PageWorkflowRequest,
  ) => string | null;
  regionTranslationDialog?:
    import("../lib/regionTranslationOptions").RegionTranslationDialog | null;
  runAnalysis: (
    runMode: RunAnalysisMode,
    pageId?: string,
    chapterId?: string,
    blockMode?: AnalysisBlockMode,
    collectPageContext?: boolean,
    naturalTextLayout?: boolean,
    autoFontMatching?: boolean,
    aiFontSizeMatching?: boolean,
    cumulativeContextDetail?: CumulativeContextDetail,
  ) => Promise<RunAnalysisOutcome>;
  runTranslationFlow: (
    options: TranslationFlowOptions,
  ) => Promise<RunAnalysisOutcome>;
  translateSelectedRegions: (
    items: import("../../../shared/analysisTypes").RegionSelectionItem[],
  ) => Promise<
    import("../../../shared/analysisTypes").RegionBatchResult | undefined
  >;
  translateSelectedRegion: (bbox: BBox) => Promise<void>;
  translateSoundEffects: (
    targets: StartSoundEffectTranslationRequest["targets"],
    inpaintAfterTranslation?: boolean,
    autoFontMatching?: boolean,
    prepareRequest?: PrepareSoundEffectTranslationRequest,
    sfxRendering?: "image" | "font" | SoundEffectIdeogramOptions,
    resumeImageRunId?: string,
    onPrepared?: () => void,
  ) => Promise<StartSoundEffectTranslationResult | null>;
};
