import { generatedLettering } from "./blockFormatValueSchemas";
import { getActiveGeneratedLettering } from "./generatedLettering";
import type { IdeogramModel } from "./ideogramModels";
import type { MangaPage } from "./libraryTypes";
import type { createPageRevision, PageJobTargetSnapshot } from "./pageRevision";
import type { PixelRect } from "./region";
import type { TranslationBlock } from "./textTypes";

export type IdeogramLetteringRequest = {
  requestId: string;
  target: PageJobTargetSnapshot;
  blockIds: string[];
  variant: "guide" | IdeogramModel;
  /** Q4 only. Omission inherits the saved lettering preference. */
  q4LowMemory?: boolean;
  guideStyle?: "current" | "myeongjo-bold";
  /** Editor only. Use the selected frame as a reviewed sound effect. */
  matchOriginal?: boolean;
  eraseOriginal?: boolean;
  seed: number;
};

export type IdeogramLetteringCandidate = {
  blockId: string;
  sourceText: string;
  translatedText: string;
  guide?: string;
  generated?: string;
  /** Temporary page pixels beneath this lettering, never part of its bitmap. */
  erased?: { rect: PixelRect; dataUrl: string };
  /** Present only when a second seed supplied the displayed model output. */
  retrySeed?: number;
  /** The first output still needs checking for unintended hollow strokes. */
  hollow?: boolean;
  issue?:
    | "blocked"
    | "empty"
    | "guide"
    | "generation"
    | "matte"
    | "edge"
    | "coverage"
    | "storage";
};

export type IdeogramLetteringPreview = Omit<
  IdeogramLetteringRequest,
  "q4LowMemory"
> & {
  items: IdeogramLetteringCandidate[];
};

export type IdeogramLetteringSelection = {
  blockId: string;
  choice: "guide" | "generated";
};

export type ApproveIdeogramLetteringRequest = {
  requestId: string;
  holdId?: string;
  retryId?: string;
  target: PageJobTargetSnapshot;
  selections: IdeogramLetteringSelection[];
};

/** Only the main process may supply the approved background pixels and lettering. */
export type CommitIdeogramLetteringRequest = Pick<
  IdeogramLetteringRequest,
  "requestId" | "target" | "blockIds"
>;

export type ApprovedIdeogramLettering = {
  target: PageJobTargetSnapshot;
  patches: {
    blockId: string;
    generatedLettering: NonNullable<TranslationBlock["generatedLettering"]>;
  }[];
};

export type CancelIdeogramLetteringRequest = {
  requestId: string;
  retryId?: string;
};

export function assertIdeogramLetteringTarget(
  chapterId: string,
  page: MangaPage,
  target: PageJobTargetSnapshot,
  revisionOf: typeof createPageRevision,
): void {
  if (
    chapterId !== target.chapterId ||
    page.id !== target.pageId ||
    revisionOf(page) !== target.revision
  )
    throw new Error("페이지가 변경되었습니다. 글자를 다시 생성해 주세요.");
}

/** Replacing a bitmap invalidates its own brush and move history. Keep page-space occlusion. */
export function withIdeogramLettering(
  block: TranslationBlock,
  dataUrl: string,
  occlusionPolygons = block.generatedLettering?.occlusionPolygons,
): TranslationBlock & {
  generatedLettering: NonNullable<TranslationBlock["generatedLettering"]>;
} {
  if (block.imageGenerationBlocked || !block.translatedText.trim())
    throw new Error("이 블록에는 글자 그림을 적용할 수 없습니다.");
  const previous = block.generatedLettering;
  const maskStrokes = previous?.maskStrokes?.filter(
    ({ space }) => space === "page",
  );
  return {
    ...block,
    generatedLettering: generatedLettering.parse({
      version: 1,
      dataUrl,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
      ...(maskStrokes?.length ? { maskStrokes } : {}),
      ...(occlusionPolygons ? { occlusionPolygons } : {}),
    }),
  };
}

/** Run inside a single existing editor history transaction on the latest page. */
export function applyApprovedIdeogramLettering(
  chapterId: string,
  page: MangaPage,
  approved: ApprovedIdeogramLettering,
  revisionOf: typeof createPageRevision,
): MangaPage {
  assertIdeogramLetteringTarget(chapterId, page, approved.target, revisionOf);
  const selected = new Map(
    approved.patches.map((p) => [p.blockId, p.generatedLettering]),
  );
  if (!selected.size || selected.size !== approved.patches.length)
    throw new Error("글자를 적용할 블록을 확인해 주세요.");
  const blocks = page.blocks.map((block) => {
    const artwork = selected.get(block.id);
    if (!artwork) return block;
    selected.delete(block.id);
    if (!getActiveGeneratedLettering({ ...block, generatedLettering: artwork }))
      throw new Error("원문이나 번역문이 변경되었습니다.");
    return withIdeogramLettering(block, artwork.dataUrl);
  });
  if (selected.size) throw new Error("선택한 블록을 찾을 수 없습니다.");
  return { ...page, blocks };
}
