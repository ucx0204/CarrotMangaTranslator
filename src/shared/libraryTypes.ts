import type { ImportSourceIdentity } from "./importSourceIdentity";
import type { BBox, TranslationBlock } from "./textTypes";
import type { PageProcessingTiming } from "./pageProcessingTiming";
import type {
  FontContinuityMetadata,
  TranslationCheckpointMetadata,
} from "./translationCheckpoint";
import type { SoundEffectReview } from "./soundEffectReview";

export type PageAnalysisStatus = "idle" | "running" | "completed" | "failed";

export type TranslationCompletionWorkflow = "erase-original" | "bubble-layout";

export type TranslationCompletionReceipt = {
  workflow: TranslationCompletionWorkflow;
  status: "pending" | "completed" | "failed";
  /**
   * Blocks whose source text has already been erased by a partially completed
   * full-page workflow. A retry starts from the saved partial image and skips
   * these blocks so that successful work is not thrown away or reprocessed.
   */
  erasedBlockIds?: readonly string[];
};

type ChapterStatus = "idle" | "running" | "completed" | "partial" | "failed";

export type RunMode = "pending" | "all" | "single-page" | "page-set";

export type ImportSourceKind =
  "images" | "folder" | "zip" | "rar" | "pdf" | "zip-folder";

export type CustomFont = {
  id: string;
  label: string;
  family: string;
  fileName: string;
};

export type FontPreferences = {
  autoMatches?: import("./automaticFontChoices").AutomaticFontChoice[];
  favoriteIds: string[];
  orderedIds: string[];
  hiddenIds: string[];
  defaultFontId: string;
};

export type FontLibrarySnapshot = {
  customFonts: CustomFont[];
  preferences: FontPreferences;
};

export type MangaPage = {
  pageWorkflow?: import("./pageWorkflowReceipt").PageWorkflowReceipt;
  erasedWorkflowRegions?: Record<string, string>;
  typesettingMethod?: "codex";
  id: string;
  name: string;
  /** Explicit filename stem chosen in the page editor; no order prefix. */
  outputBaseName?: string;
  imagePath: string;
  inpaintedImagePath?: string;
  /** Original file name retained for linked-workspace mirroring. */
  sourceFileName?: string;
  /** POSIX-style path relative to the linked source root. */
  sourceRelativePath?: string;
  /** Internal full-page inpainting mask artifact. */
  inpaintMaskPath?: string;
  maskProvenance?: "actual-mask" | "retouch-updated" | "derived-diff";
  dataUrl: string;
  width: number;
  height: number;
  blocks: TranslationBlock[];
  /** Optional SFX proposals. They are hidden until the user enables review. */
  soundEffectReview?: SoundEffectReview;
  /** Explicit reading order. Missing or stale ids are repaired at read time. */
  blockOrder?: string[];
  analysisStatus: PageAnalysisStatus;
  /**
   * Present when translation was started as a combined workflow. A translated
   * page is not considered complete until the requested erase/postprocess
   * stage has persisted its result and flips this receipt to completed.
   */
  translationCompletion?: TranslationCompletionReceipt;
  /** Internal resumable model-stage artifact. Excluded from shared exports. */
  translationCheckpoint?: TranslationCheckpointMetadata;
  /** Verified font observations used only to restore chapter continuity. */
  fontContinuity?: FontContinuityMetadata;
  /** Last measured full-page processing stages, stored as integer milliseconds. */
  processingTiming?: PageProcessingTiming;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
};

export type LibraryPageRecord = Omit<MangaPage, "dataUrl">;

export type LibraryChapter = {
  /** Historical selected input only; never current artwork integrity. */
  importSource?: ImportSourceIdentity;
  id: string;
  workId: string;
  title: string;
  sourceKind: ImportSourceKind;
  status: ChapterStatus;
  pageOrder: string[];
  pages: LibraryPageRecord[];
  createdAt: string;
  updatedAt: string;
};

export type ChapterSnapshot = Omit<LibraryChapter, "pages"> & {
  /** Opt-in drawing guides for this application session. Never part of a stored chapter. */
  drawingGuides?: Array<{ pageId: string; runId: string; boxes: BBox[] }>;
  pages: MangaPage[];
};

export type LibraryChapterSummary = Pick<
  LibraryChapter,
  "id" | "workId" | "title" | "status" | "createdAt" | "updatedAt"
> & {
  pageCount: number;
};

export type LibraryWork = {
  id: string;
  title: string;
  chapterOrder: string[];
  /** Overrides source-language inference for block reading order. */
  readingDirection?: "auto" | "rtl" | "ltr";
  createdAt: string;
  updatedAt: string;
};

export type LibraryWorkSummary = LibraryWork & {
  chapters: LibraryChapterSummary[];
};

export type LibraryIndex = {
  workOrder: string[];
  works: LibraryWorkSummary[];
};

export type DeleteChaptersRequest = {
  workId: string;
  chapterIds: string[];
  removeCustomOutputs: boolean;
};

/** A chapter left in place; each chapter is deleted in its own transaction. */
export type DeleteChaptersFailure = {
  chapterId: string;
  title: string;
  message: string;
};

export type DeleteChaptersResult = {
  library: LibraryIndex;
  deletedChapterIds: string[];
  failures: DeleteChaptersFailure[];
};

/** Display metadata only. No editor blocks or inline generated artwork. */
export type ChapterPageMetadata = Pick<
  MangaPage,
  | "id"
  | "name"
  | "imagePath"
  | "width"
  | "height"
  | "analysisStatus"
  | "createdAt"
  | "updatedAt"
> & {
  /** A selection hint only. Jobs still validate the stored page before processing. */
  autoErase?:
    "ready" | "empty" | "excluded" | "bubble-layout" | "erase-original";
};

/** Successful save receipt containing only the requested pages. */
export type ChapterPagesPatch = Pick<
  ChapterSnapshot,
  "id" | "workId" | "status" | "updatedAt" | "pageOrder" | "pages"
>;
