import type { MangaPage } from "../../shared/libraryTypes";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
} from "../../shared/pageRevision";
import {
  pageMatchesInpaintingLayoutStates,
  type InpaintingBlockLayoutState,
} from "../inpainting/inpaintingLayoutState";
import { translationCompletionsEqual } from "../inpainting/inpaintingRevisionHelpers";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import type { InpaintingJobRuntime } from "./inpaintingJobRuntime";
import { recordSavedInpaintingChapter } from "./inpaintingJobCompletion";
import { countIncompleteInpaintingTargets } from "./inpaintingJobPageCompletion";
import { emitInpaintingPageDone } from "./inpaintingJobProgress";
import type {
  ProcessInpaintingPagesOptions,
  ProcessedInpaintingPageResult,
} from "./inpaintingJobPageTypes";

export async function commitProcessedInpaintingPage(
  {
    context,
    runtime,
    state,
    id,
    emit,
    target,
    targets,
  }: ProcessInpaintingPagesOptions,
  targetPage: { chapterId: string; page: MangaPage },
  result: ProcessedInpaintingPageResult,
  pageIndex: number,
): Promise<void> {
  if (result.blocksErased > 0 || result.workflowReceiptChanged) {
    const savedChapter = await saveInpaintingPageResult({
      context,
      result,
      transactionId: state.historyTransactionId,
      targetPage,
      runtime,
    });
    recordSavedInpaintingChapter(state, targetPage.chapterId, savedChapter);
  }
  if (result.blocksErased > 0) {
    state.blocksErased += result.blocksErased;
    state.pagesChanged += 1;
  }
  const blocksIncomplete = countIncompleteInpaintingTargets(result);
  if (blocksIncomplete > 0) {
    state.blocksIncomplete += blocksIncomplete;
    state.pagesIncomplete += 1;
  }
  const { chapterId, page } = targetPage;
  const position =
    state.chapters
      .get(chapterId)
      ?.pages.findIndex((item) => item.id === page.id) ?? -1;
  emitInpaintingPageDone(
    id,
    (event) =>
      emit({
        ...event,
        pageStep: {
          chapterId,
          stage: "erase",
          page: position + 1 || undefined,
          outcome: blocksIncomplete ? "failed" : "saved",
        },
      }),
    pageIndex,
    targets.length,
    target,
    result.blocksErased,
    { pageName: page.name, blocks: blocksIncomplete },
  );
}

async function saveInpaintingPageResult({
  context,
  result,
  transactionId,
  targetPage,
  runtime,
}: {
  context: InpaintingJobContext;
  result: {
    page: MangaPage;
    beforeLayout?: InpaintingBlockLayoutState[];
    afterLayout?: InpaintingBlockLayoutState[];
    blocksErased?: number;
    workflowReceiptChanged?: boolean;
  };
  transactionId: string | null;
  targetPage: { chapterId: string; page: MangaPage };
  runtime: InpaintingJobRuntime;
}) {
  if (result.page.id !== targetPage.page.id) {
    throw new Error(
      "인페인팅 결과 페이지가 요청한 페이지와 일치하지 않습니다.",
    );
  }
  const revisionStore = context.inpaintingRevisionStore;
  const changeAdded = Boolean(
    revisionStore &&
    transactionId &&
    revisionStore.addChange(transactionId, {
      chapterId: targetPage.chapterId,
      pageId: targetPage.page.id,
      beforeRevision: createPageRevision(targetPage.page),
      afterRevision: createPageRevision(result.page),
      beforePath: targetPage.page.inpaintedImagePath,
      afterPath: result.page.inpaintedImagePath,
      beforeMaskPath: targetPage.page.inpaintMaskPath,
      afterMaskPath: result.page.inpaintMaskPath,
      beforeMaskProvenance: targetPage.page.maskProvenance,
      afterMaskProvenance: result.page.maskProvenance,
      beforeLayout: result.beforeLayout,
      afterLayout: result.afterLayout,
      beforeTranslationCompletion: targetPage.page.translationCompletion,
      afterTranslationCompletion: result.page.translationCompletion,
    }),
  );
  try {
    const savedChapter = await runtime.savePages(
      targetPage.chapterId,
      [result.page],
      buildInpaintingSaveOptions({
        afterLayout: result.afterLayout,
        beforeLayout: result.beforeLayout,
        chapterId: targetPage.chapterId,
        pageId: targetPage.page.id,
        revisionStore,
        targetPage,
      }),
    );
    assertInpaintingResultWasSaved(savedChapter.pages, result);
    return savedChapter;
  } catch (error) {
    if (changeAdded && transactionId) {
      await revisionStore?.removeChange(
        transactionId,
        targetPage.chapterId,
        targetPage.page.id,
      );
    }
    throw error;
  }
}

function assertInpaintingResultWasSaved(
  savedPages: readonly MangaPage[],
  result: {
    page: MangaPage;
    afterLayout?: InpaintingBlockLayoutState[];
  },
): void {
  const savedPage = savedPages.find((page) => page.id === result.page.id);
  if (!savedPage) {
    throw new Error("저장된 화에서 인페인팅 결과 페이지를 찾지 못했습니다.");
  }
  if (savedPage.inpaintedImagePath !== result.page.inpaintedImagePath) {
    throw new Error("원문을 지운 이미지를 저장하지 못했습니다.");
  }
  if (
    savedPage.inpaintMaskPath !== result.page.inpaintMaskPath ||
    savedPage.maskProvenance !== result.page.maskProvenance
  ) {
    throw new Error("원문 지우기 마스크를 저장하지 못했습니다.");
  }
  if (!pageMatchesInpaintingLayoutStates(savedPage, result.afterLayout)) {
    throw new Error("블록 배치 결과를 저장하지 못했습니다.");
  }
  if (
    !translationCompletionsEqual(
      savedPage.translationCompletion,
      result.page.translationCompletion,
    )
  ) {
    throw new Error("번역 완료 상태를 저장하지 못했습니다.");
  }
}

function buildInpaintingSaveOptions({
  afterLayout,
  beforeLayout,
  chapterId,
  pageId,
  revisionStore,
  targetPage,
}: {
  afterLayout?: InpaintingBlockLayoutState[];
  beforeLayout?: InpaintingBlockLayoutState[];
  chapterId: string;
  pageId: string;
  revisionStore: InpaintingJobContext["inpaintingRevisionStore"];
  targetPage: { chapterId: string; page: MangaPage };
}): Parameters<InpaintingJobRuntime["savePages"]>[2] {
  const hasLayout = Boolean(afterLayout?.length);
  return {
    expectedTargets: [
      createPageJobTargetSnapshot(targetPage.chapterId, targetPage.page),
    ],
    ...(hasLayout
      ? {
          layoutPatches: [
            {
              pageId,
              states: afterLayout ?? [],
              ...(beforeLayout ? { expectedStates: beforeLayout } : {}),
            },
          ],
        }
      : {}),
    ...(revisionStore
      ? {
          retainedInpaintedArtifactPaths:
            revisionStore.getRetainedArtifactPaths(chapterId),
        }
      : {}),
  };
}
