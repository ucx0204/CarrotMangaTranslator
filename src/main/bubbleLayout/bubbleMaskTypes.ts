import type { ComicPageDetection } from "./contracts";
import type { BubbleLayoutPolicy } from "../../shared/inpaintingTypes";
import type { BBox } from "../../shared/textTypes";

export type RefinedBubbleRegion = {
  /** Page-space pixel bounds for the local mask. */
  bounds: BBox;
  /** Row-major binary mask local to `bounds`. */
  mask: Uint8Array;
  width: number;
  height: number;
  area: number;
};

export type BubbleMaskRefinementInput = {
  bitmap: Uint8Array;
  imageWidth: number;
  imageHeight: number;
  bubbleBox: BBox;
  promptBoxes: BBox[];
  fontSizePx: number;
  outlineWidthPx: number;
  policy: BubbleLayoutPolicy;
  /**
   * The manual layout-only action can run against the original page before
   * inpainting. In that case dark source glyphs are still present inside the
   * OCR prompts and may falsely split the light balloon interior.
   */
  repairOriginalTextInk?: boolean;
};

export type BubbleMaskRefinementResult = {
  regions: RefinedBubbleRegion[];
  confidence: number;
  insetPx: number;
  promptCoverage: number;
};

export type BubbleMaskOwnership = {
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  originY: number;
  /** Optional storage window in the original grid. Points outside it are unreachable. */
  window?: { x: number; y: number; width: number; height: number };
  costs: Float32Array;
  distances: readonly Float64Array[];
  ownerIndex: number;
};

/** Page layouts retain only the two exact votes they consume, at zero
 * and at the requested gutter. Other callers can still ask for paths. */
export type BubbleMaskClaims = Omit<
  BubbleMaskOwnership,
  "costs" | "distances" | "window"
> & {
  window: NonNullable<BubbleMaskOwnership["window"]>;
  claims: Uint8Array;
  gapPx: number;
  owners: number;
  paths: () => Omit<BubbleMaskOwnership, "ownerIndex"> | null;
};

export type BubbleOwnerField = BubbleMaskOwnership | BubbleMaskClaims;

export type BlockBubbleCandidate = {
  bubbleDetection: ComicPageDetection;
  bubbleBox: BBox;
  promptBoxes: BBox[];
  score: number;
  /**
   * A detector bubble shared by multiple OCR blocks is divided into disjoint
   * page-space cells. Refinement and its fallback must stay inside this cell.
   */
  ownershipPartition?: BubbleOwnershipPartition;
};

export type BlockBubbleCandidateOwnership<Owner> = {
  owner: Owner;
  candidates: readonly BlockBubbleCandidate[];
};

export type BubbleOwnershipPartition = {
  /** Job-local field shared before per-block safe insets; never persisted. */
  maskOwnership?: BubbleOwnerField;
  /** Job-local conflict component key used to merge one transient Flux crop. */
  sharedGroupId: string;
  /**
   * Coarse axis-aligned cell retained for diagnostics. The actual pixel
   * ownership is resolved from the OCR boxes so diagonally arranged text can
   * use free space on both sides of this straight cut.
   */
  clipBox: BBox;
  ownerBox: BBox;
  competingOwnerBoxes: BBox[];
  competingBubbleBoxes: BBox[];
  scope: "full" | "bubble-overlap";
  gapPx: number;
  ownerCount: number;
};
