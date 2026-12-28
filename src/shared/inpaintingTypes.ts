import type {
  ChapterPageMetadata,
  ChapterSnapshot,
  MangaPage,
} from "./libraryTypes";
import type { PageTimingSessionRef } from "./pageProcessingTiming";
import type { PageRevision } from "./pageRevisionTypes";

/** A pending workflow can complete even when the page has no text. */
export function autoErasePageHint(
  page: Pick<MangaPage, "blocks" | "translationCompletion">,
): NonNullable<ChapterPageMetadata["autoErase"]> {
  if (page.blocks.some((block) => !block.inpaintExcluded)) return "ready";
  if (page.translationCompletion?.status === "pending")
    return page.translationCompletion.workflow;
  return page.blocks.length ? "excluded" : "empty";
}

export type AutoInpaintingChapterSelection =
  | {
      chapterId: string;
      mode: "all";
    }
  | {
      chapterId: string;
      mode: "page-set";
      pageIds: string[];
    };

export type BubbleLayoutPolicy = "safe" | "balanced" | "maximize";

export type InpaintingPostprocessOptions = {
  bubbleLayout?: {
    enabled: boolean;
    policy: BubbleLayoutPolicy;
    /**
     * Recompute automatic hard line breaks after the final balloon geometry
     * is known. This avoids preserving wrapping measured against the OCR bbox.
     */
    naturalTextLayout?: boolean;
  };
};

type StartInpaintingTargetRequest =
  | {
      chapterId: string;
      mode: "chapter-pattern-pending";
    }
  | {
      chapterId: string;
      mode: "page-pattern";
      engine?: "codex";
      pageId: string;
      blockId?: string;
    }
  | {
      chapterId: string;
      mode: "page-pattern-drawn";
      engine?: "codex";
      pageId: string;
      strokes: InpaintingMaskStroke[];
      featherPx?: number;
    }
  | {
      chapterId: string;
      mode: "page-bubble-layout";
      pageId: string;
      blockId?: string;
      blockIds?: string[];
      paddingRatio?: number;
      policy: BubbleLayoutPolicy;
    }
  | {
      mode: "selection-pattern";
      /** Override only this erasure run; keep normal translation and layout. */
      engine?: "codex";
      workId: string;
      selections: AutoInpaintingChapterSelection[];
    };

export type StartInpaintingRequest = StartInpaintingTargetRequest & {
  postprocess?: InpaintingPostprocessOptions;
  /** Continue the renderer-owned translation timing session when present. */
  timingSession?: PageTimingSessionRef;
};

export type StartInpaintingResult = {
  status: "completed" | "partial" | "cancelled" | "failed";
  chapter?: ChapterSnapshot;
  chapters?: ChapterSnapshot[];
  pagesChanged?: number;
  blocksErased?: number;
  pagesIncomplete?: number;
  blocksIncomplete?: number;
  historyTransaction?: InpaintingHistoryTransactionRef;
  error?: string;
};

export type InpaintingHistoryTransactionRef = {
  transactionId: string;
  targets?: Array<{ chapterId: string; pageId: string }>;
};

export type ApplyInpaintingHistoryTransactionRequest = {
  transactionId: string;
  direction: "undo" | "redo";
};

export type ApplyInpaintingHistoryTransactionResult = {
  transactionId: string;
  direction: "undo" | "redo";
  chapters: ChapterSnapshot[];
  pagesChanged: number;
  /**
   * True only when applying the revision and restoring its previous server
   * state both failed. The transaction is no longer replayable in this case;
   * `chapters` contains the best-effort reread of the authoritative state.
   */
  invalidated: boolean;
};

export type ReleaseInpaintingHistoryTransactionsRequest = {
  transactionIds: string[];
};

export type ReleaseInpaintingHistoryTransactionsResult = {
  released: number;
};

export type InpaintingPoint = {
  x: number;
  y: number;
};

export type InpaintingMaskStroke = {
  points: InpaintingPoint[];
  radiusPx: number;
};

type InpaintingRetouchStrokeGeometry = {
  kind: "stroke";
  points: InpaintingPoint[];
  radiusPx: number;
};

export type InpaintingRetouchShapeGeometry = {
  kind: "rectangle" | "ellipse";
  start: InpaintingPoint;
  end: InpaintingPoint;
};

export type InpaintingRetouchGeometry =
  InpaintingRetouchStrokeGeometry | InpaintingRetouchShapeGeometry;

export type InpaintingRetouchRequest = {
  chapterId: string;
  pageId: string;
  expectedRevision: PageRevision;
  mode: "paint" | "restore" | "clone" | "heal";
  geometry: InpaintingRetouchGeometry;
  color?: string;
  sampled?: import("./sampledRetouch").SampledRetouchSettings;
  requestId?: string;
  retainedInpaintedArtifactPaths?: string[];
};

export type InpaintingRetouchResult = {
  chapter: ChapterSnapshot;
  pageId: string;
  historyTransaction?: InpaintingHistoryTransactionRef;
};

export type InpaintingRevertRequest =
  | {
      chapterId: string;
      scope: "chapter";
    }
  | {
      chapterId: string;
      scope: "page";
      pageId: string;
    };

export type InpaintingRevertResult = {
  chapter: ChapterSnapshot;
  pagesChanged: number;
  historyTransaction?: InpaintingHistoryTransactionRef;
};

export type InpaintingColorSampleRequest = {
  imagePath: string;
  x: number;
  y: number;
};

export type InpaintingColorSampleResult = {
  color: string;
};

export type SetPageInpaintingResultRequest = {
  chapterId: string;
  pageId: string;
  expectedRevision: PageRevision;
  inpaintedImagePath?: string | null;
  retainedInpaintedArtifactPaths?: string[];
};

export type SetPageInpaintingResultResult = {
  chapter: ChapterSnapshot;
  pageId: string;
};
