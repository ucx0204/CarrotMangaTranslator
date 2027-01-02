import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type {
  InpaintingBlockConstraints,
  InpaintingEngine,
  WorkflowPrintProof,
} from "./inpaintingEngine";
import type { MangaPage } from "../../shared/libraryTypes";
import type { PatternSourceGlyphResidualDiagnostic } from "./sourceGlyphResidual";
import type {
  PatternBitmapBaseline,
  PatternSourceGlyphEvidenceReceipt,
} from "./sourceGlyphEvidenceReceipt";
import type { PixelRect } from "./maskGeometry";

export type WorkflowDialogueSide = { regionId: string; blockId: string };
/** Job-local evidence for the first column of a lower, joined utterance. */
export type WorkflowDialogueColumn = {
  upperId: string;
  lowerId: string;
  upperText: string;
  lowerText: string;
  bounds: PixelRect;
  gray: Uint8Array;
};

export type PatternWorkingBitmap = {
  assetPath: string;
  bitmap: Buffer;
  height: number;
  strictBaseline?: PatternBitmapBaseline;
  width: number;
};

export type PatternPageInpaintingResult = {
  page: MangaPage;
  blocksErased: number;
  blocksIncomplete?: number;
  erasedBlockIds?: string[];
  incompleteBlockIds?: string[];
  /** Only after both the primary dialogue and this detached reading are clear. */
  resolvedDialogueSides?: WorkflowDialogueSide[];
  residualDiagnostics?: PatternSourceGlyphResidualDiagnostic[];
  sourceEvidenceReceipt?: PatternSourceGlyphEvidenceReceipt;
};

export type ImageDecodeFallback = (filePath: string) => Promise<Buffer | null>;

export type PatternPageInpaintingOptions = InpaintingBlockConstraints &
  WorkflowPrintProof & {
    blockId?: string;
    /** Explicit batch selection. Selected excluded blocks become eligible. */
    blockIds?: readonly string[];
    /** Text independently confirmed on two crops before the layout prepass. */
    workflowDialogueSides?: readonly WorkflowDialogueSide[];
    workflowDialogueColumn?: WorkflowDialogueColumn;
    signal?: AbortSignal;
    decodeFallback?: ImageDecodeFallback;
    inpaintingEngine?: InpaintingEngine;
    /** Block ids already committed by an earlier partial page run. */
    excludedBlockIds?: readonly string[];
    typographySegmentation?: KoharuTypographySegmentation;
    /** Production stays disabled; sealed QA/offline evidence opts in. */
    sourceEvidenceMode?: "disabled" | "required";
    /** Add this pass to the currently stored cleaned page instead of restarting. */
    preserveExistingInpainting?: boolean;
    /** Do not publish a replacement background if any requested region failed. */
    requireCompleteOutput?: boolean;
    /** Nonzero pixels retain the pre-edit bitmap, including previous erasures. */
    protectedMask?: Uint8Array;
  };
