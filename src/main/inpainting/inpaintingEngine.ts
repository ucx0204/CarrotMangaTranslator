import type { InpaintingModel } from "../../shared/inpaintingSettingsTypes";
import type { PixelRect } from "../../shared/region";
import type { IdeogramPrint, IllustratedTitleHint } from "./fluxWorkerTypes";
import type { QwenGpuStatus } from "./qwenGpuBudget";
import type { CodexErasureTarget } from "../application/codexTypesettingContracts";

export type InpaintingRuntimeProgress = {
  progressText: string;
  detail?: string;
  progressMode?: "determinate" | "indeterminate" | "log-only";
  gpuStatus?: QwenGpuStatus;
  assetsReady?: boolean;
  progressPercent?: number;
  progressBytes?: number;
  progressTotalBytes?: number;
  progressBytesPerSecond?: number;
  installLogLine?: string;
};

export type InpaintingWindowMask = {
  bounds: PixelRect;
  data: Uint8Array;
  /** Image conditioning for verified Ideogram lettering and balloon edges. */
  ideogramPrint?: IdeogramPrint;
  /** OCR-backed dialogue on the original page, including verified rebuilds. */
  verifyDialogue?: true;
  /** A verified two-column title. The outer blend also owns image samples. */
  slantedHalo?: true;
  /** Job-local unpadded page coordinates for the final FLUX artwork blend. */
  selectedArtwork?: PixelRect;
  /** Ink straddling a freshly detected balloon on the original page. */
  outlinedReading?: { bounds: PixelRect; data: Uint8Array };
  /** A freshly registered group overhanging a detected balloon. Only
   * consider proof of a broken panel edge or screen near this print. */
  splitReading?: PixelRect;
  /** A fresh detected column cuts across several glyphs. Probe the verified
   * extent again on the current working pixels before using it. */
  clippedReading?: PixelRect;
  /** Artwork outside a complete dialogue reading. A later residual pass
   * must leave these small accents out of its own corrections too. */
  protectedAccents?: { bounds: PixelRect; data: Uint8Array };
  /** Untouched page only. Registered caption rules over a periodic screen. */
  captionPaper?: { bounds: PixelRect; data: Uint8Array; pixels: Uint8Array };
};

export type MeasuredPaperPatch = InpaintingWindowMask & {
  /** BGR triplets for a solid, an exact repeat, or the full gradient. */
  pixels: Uint8Array;
  repeat?: "rows" | "columns";
};

export type WorkflowPrintProof = {
  /** Job-local proof of the first full automatic translation and erasure. */
  workflowDialogueRunId?: string;
  /** workflowErasureSource verified both sides of a previous automatic erase. */
  workflowPrintRebuild?: true;
  /** Original detector boxes selected by the workflow, including unfinished retries. */
  workflowPrintBlockIds?: readonly string[];
};

/** Selection and ownership passed to an erasure. Manual sound checks only
 * need this geometry, never an entire page result or its evidence receipt. */
export type InpaintingBlockConstraints = {
  /** Accept only current zero-padding prepass or allowlisted manual geometry. */
  bubbleLayoutConstraintBlockIds?: readonly string[];
  sharedInpaintGroupIdsByBlock?: Readonly<Record<string, readonly string[]>>;
  sourceEraseConstraintsByBlock?: Readonly<
    Record<string, InpaintingWindowMask>
  >;
};

/** Native bitmap work owned by one Codex erasure invocation. */
export type CodexRepairRequest = {
  bitmap: Buffer;
  width: number;
  height: number;
  mask: Uint8Array;
  windows: PixelRect[];
  signal: AbortSignal;
  mode: "region" | "paint";
  paintedCore?: Uint8Array;
  feather: number;
  constraint?: Uint8Array;
  protectedMask?: Uint8Array;
  tileBounds?: PixelRect;
  targets?: CodexErasureTarget[];
};

export type InpaintRunOptions = {
  sourceImagePath?: string;
  /** Actual decoded asset; existing inpainting remains distinct from its reviewed original. */
  inputImagePath?: string;
  decodeFallback?: (filePath: string) => Promise<Buffer | null>;
  /** A region authorizes text discovery; a painted mask authorizes those pixels only. */
  codexMaskMode?: "region" | "paint";
  codexTargets?: CodexErasureTarget[];
  signal?: AbortSignal;
  featherPx?: number;
  contextPx?: number;
  maskPaddingPx?: number;
  maxPixels?: number;
  bubbleMask?: Uint8Array;
  windowMasks?: InpaintingWindowMask[];
  /** Job-local bubble detection, aligned with processing windows; not a write mask. */
  speechBubbleWindows?: boolean[];
  illustratedTitleWindows?: IllustratedTitleHint[];
  /** A single reviewed sound on the original page may need a masked second view. */
  verifySoundLettering?: true;
  windowProcessingOrder?: readonly number[];
  /** Fully opaque output cores; windowMasks remain the broader model masks. */
  compositeMasks?: InpaintingWindowMask[];
  /** Per-window outward feather widths in source-page pixels. */
  compositeFeatherPx?: number[];
  /** After region inference, include final outline and feather edits in the supplied page mask. */
  recordCompositeChanges?: boolean;
  /**
   * Optional per-window hard boundaries for the final composite. A null entry
   * keeps that window unconstrained.
   */
  compositeConstraints?: Array<InpaintingWindowMask | null>;
  /** Fail fast when an engine can prove that every processed pixel is unchanged. */
  requirePixelChange?: boolean;
};

export type InpaintingEngine = {
  model: InpaintingModel | "codex";
  runtimePath: string;
  modelPath?: string;
  backend: string;
  runRootDir: string;
  isHealthy?: () => boolean;
  inpaint: (
    bitmap: Buffer,
    width: number,
    height: number,
    mask: Uint8Array,
    windows: PixelRect[],
    options?: InpaintRunOptions,
  ) => Promise<void>;
  dispose: () => Promise<void>;
};
