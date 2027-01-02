import type {
  appendAnalyzedPageBlocks,
  openChapter,
  getRunPaths,
  resolveWorkContextForChapter,
} from "../library";
import type { StartSoundEffectTranslationRequest } from "../../shared/analysisTypes";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { JobResourceCleanup } from "./jobLifetimeCleanup";
import type { BrowserWindow } from "electron";
import type { runWholePagePipeline } from "../wholePagePipeline";
import type { createRegionCropPage, ImageDecodeFallback } from "../regionCrop";
import type { TargetedSoundEffectInpaintingResult } from "./soundEffectErasureOutcome";
import type { ActiveJobStore } from "./activeJob";

export type RegionJobRunnerDependencies = {
  openChapter: typeof openChapter;
  getRunPaths: typeof getRunPaths;
  createRegionCropPage: typeof createRegionCropPage;
  resolveWorkContextForChapter: typeof resolveWorkContextForChapter;
  runWholePagePipeline: typeof runWholePagePipeline;
  appendAnalyzedPageBlocks: typeof appendAnalyzedPageBlocks;
};

export type TranslationJobContext = {
  executionSettings?: import("../../shared/settingsTypes").AppSettings;
  inpaintingRevisionStore?: import("../inpainting/inpaintingRevisionStore").InpaintingRevisionStore;
  jobs: ActiveJobStore;
  getMainWindow: () => BrowserWindow | null;
  decodeImage: ImageDecodeFallback;
};

export type SoundEffectTranslationJobInput = {
  /** Internal only. The parent holds the chapter and each page until all stages settle. */
  ownedByPageWorkflow?: boolean;
  /** Only page workflows can opt out of the text step. Redaction review is independent. */
  reviewBeforeGeneration?: boolean;
  context: TranslationJobContext;
  request: StartSoundEffectTranslationRequest;
  id: string;
  abortController: AbortController;
  emit: (event: JobEvent) => void;
  state: SoundEffectTranslationJobState;
  registerResourceCleanup: (cleanup: JobResourceCleanup) => void;
};

export type SoundEffectTranslationJobState = {
  chapter: ChapterSnapshot | null;
  createdBlocksByPage: Array<{ pageId: string; blockIds: string[] }>;
  translatedRegionCount: number;
  warnings: string[];
  imageRecovery?: import("../soundEffectImageRecoveryPlan").SoundEffectImageRecoveryPlan;
  erasureResult?: TargetedSoundEffectInpaintingResult;
};

export type SoundEffectPreparationDependencies = {
  openChapter: typeof openChapter;
  getRunPaths: typeof getRunPaths;
  resolveWorkContext: typeof resolveWorkContextForChapter;
};
