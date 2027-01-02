import type { ClippedReading } from "../bubbleLayout/contracts";
import type { DialogueColumnPass } from "./workflowOmittedColumn";
import {
  verifiedCaptionOutlines,
  type ConfirmedClippedReading,
} from "./workflowClippedReadings";
import { resolvePreviousChapterStoryPages } from "../previousChapterContext";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { PageWorkflowStage } from "../../shared/pageWorkflowStages";
import { buildBaseOptions, buildPageOptions } from "../pipeline/options";
import { attachBaseProgress } from "../pipeline/progressEvents";
import {
  detectWorkflowBlocks,
  readWorkflowSource,
  saveWorkflowDrawingHints,
  workflowDrawingHints,
} from "./pageWorkflowOcr";
import { translateWorkflowPage } from "./pageWorkflowTranslation";
import { createWorkflowTypography } from "./pageWorkflowTypography";
import { createWorkflowImages } from "./pageWorkflowImages";
import {
  createWorkflowSessions,
  createWorkflowStageGroup,
} from "./pageWorkflowSessions";
import { applyWorkflowRuleStage } from "./pageWorkflowRuleExecution";
import { PageWorkflowPartialFailure } from "../application/pageWorkflowPartialFailure";
import type {
  PageWorkflowRuntimeContext,
  WorkflowSoundEffectFailure,
} from "./pageWorkflowRuntimeTypes";
import type { PageWorkflowContextCommit } from "../application/pageWorkflowContextCommit";
import { getWorkReadingDirection, savePageWorkflowResult } from "../library";

export function createPageWorkflowRuntime(context: PageWorkflowRuntimeContext) {
  const sessions = createWorkflowSessions(context.dependencies.runtime);
  const stages = createWorkflowStageGroup(context.signal);
  const dependencies = { ...context.dependencies, runtime: sessions.runtime };
  context = { ...context, dependencies };
  const images = createWorkflowImages(context);
  let typography: ReturnType<typeof createWorkflowTypography> | undefined;
  let effectFailures:
    ReadonlyMap<string, WorkflowSoundEffectFailure> | undefined;
  const ocr = createWorkflowRecognition(context, images.prepareRegions);
  let pending: PageWorkflowContextCommit = {};
  let disposal: Promise<void> | undefined;
  dependencies.pageContext = workflowPageContext(() => pending);
  return {
    group: stages.group,
    finishStage: () => {
      // Release this chapter's input pages before loading the eraser.
      // The inference worker belongs to the job and serves later chapters.
      typography = undefined;
      return sessions.close();
    },
    restoreCompletedStage: async (
      stage: PageWorkflowStage,
      page: MangaPage,
    ) => {
      if (stage === "typography") await typography?.apply(page);
    },
    save: async (chapterId: string, before: MangaPage, after: MangaPage) => {
      const commit =
        after.pageWorkflow?.steps.translate?.status === "completed"
          ? pending
          : {};
      await savePageWorkflowResult(chapterId, before, after, commit);
      saveWorkflowDrawingHints(chapterId, after, ocr.drawingHints);
      pending = {};
    },
    prepareStage: async (
      stage: PageWorkflowStage,
      chapter: ChapterSnapshot,
      pageIds: string[],
    ) => {
      if (stage === "detect") await ocr.prepare(chapter);
      if (stage === "translate" && context.plan.cumulative)
        context.previousStoryPages =
          await resolvePreviousChapterStoryPages(chapter);
      if (stage === "typography") {
        typography = createWorkflowTypography(context);
        await typography.prepare(chapter, pageIds);
      }
      await images.prepareStage(stage, chapter, pageIds);
      if (stage === "sfx") {
        if (!context.translateSoundEffects)
          throw new Error("효과음 번역을 시작할 수 없습니다.");
        effectFailures = await context.translateSoundEffects(chapter, pageIds);
      }
    },
    execute: async (
      stage: PageWorkflowStage,
      chapter: ChapterSnapshot,
      page: MangaPage,
    ): Promise<MangaPage> => {
      pending = {};
      if (stage === "sfx") return settledSoundEffectPage(page, effectFailures);
      if (stage === "detect" || stage === "ocr")
        return withSessionFailureCleanup(sessions, () =>
          ocr.execute(chapter, page, stage),
        );
      if (!page.blocks.length) return page;
      if (stage === "translate")
        return withSessionFailureCleanup(sessions, () =>
          translateWorkflowPage(context, chapter, page),
        );
      if (stage === "typography") return typography?.apply(page) ?? page;
      if (stage === "erase") return images.erase(page, ocr.column(page));
      if (stage === "layout") return images.layout(page, ocr.outlines(page));
      return applyWorkflowRuleStage(context, chapter, page, stage);
    },
    dispose: () =>
      (disposal ??= disposeWorkflow(sessions, context, images, stages)),
  };
}

async function withSessionFailureCleanup(
  sessions: ReturnType<typeof createWorkflowSessions>,
  run: () => Promise<MangaPage>,
) {
  try {
    return await run();
  } catch (error) {
    try {
      await sessions.close();
    } catch (cleanupError) {
      throw Object.assign(
        new AggregateError(
          [error, cleanupError],
          "페이지 처리와 런타임 종료에 실패했습니다.",
          { cause: cleanupError },
        ),
        { nonRetriable: true },
      );
    }
    throw error;
  }
}

async function disposeWorkflow(
  sessions: ReturnType<typeof createWorkflowSessions>,
  context: PageWorkflowRuntimeContext,
  images: ReturnType<typeof createWorkflowImages>,
  stages: ReturnType<typeof createWorkflowStageGroup>,
) {
  const results = await Promise.allSettled([
    stages.dispose(),
    sessions.dispose(),
    images.dispose(),
    context.dependencies.fontMatching.pageInference?.dispose?.(),
  ]);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length)
    throw new AggregateError(errors, "페이지 작업 정리에 실패했습니다.");
}

function takeOutlines(
  page: MangaPage,
  accepted: Map<string, ConfirmedClippedReading[]>,
) {
  const outlines = accepted.get(page.id);
  accepted.delete(page.id);
  return verifiedCaptionOutlines(page, outlines);
}

async function recognitionOptions(
  context: PageWorkflowRuntimeContext,
  chapter: ChapterSnapshot,
  page: MangaPage,
) {
  const paths = await context.runPaths(chapter.id);
  const base = buildBaseOptions(
    context.runId,
    paths.runDir,
    context.settings,
    context.paths,
  );
  const options = buildPageOptions(
    base,
    page,
    chapter.pages.findIndex((p) => p.id === page.id),
    1,
  );
  options.abortSignal = context.signal;
  attachBaseProgress(
    {
      jobId: context.runId,
      emit: context.emit,
      pageTotal: chapter.pages.length,
      progressTotal: chapter.pages.length,
      ocrPipeline: options.ocrPipeline,
    },
    options,
  );
  return options;
}

function createWorkflowRecognition(
  context: PageWorkflowRuntimeContext,
  prepareRegions: ReturnType<typeof createWorkflowImages>["prepareRegions"],
) {
  let panelOrderChapter: string | undefined;
  const clips = new Map<string, ClippedReading[]>();
  const columns = new Map<string, DialogueColumnPass>();
  const accepted = new Map<string, ConfirmedClippedReading[]>();
  const drawingHints = new Map<string, MangaPage["blocks"][number]["bbox"][]>();
  return {
    drawingHints,
    column(page: MangaPage) {
      const hit = columns.get(page.id)?.confirmed;
      columns.delete(page.id);
      return hit;
    },
    outlines: (page: MangaPage) => takeOutlines(page, accepted),
    async prepare(chapter: ChapterSnapshot) {
      accepted.clear();
      columns.clear();
      const direction = await getWorkReadingDirection(chapter.workId);
      panelOrderChapter = direction === "ltr" ? undefined : chapter.id;
    },
    async execute(
      chapter: ChapterSnapshot,
      page: MangaPage,
      stage: "detect" | "ocr",
    ) {
      const options = await recognitionOptions(context, chapter, page);
      if (stage === "detect") {
        return detectWorkflowBlocks(
          page,
          options,
          context.plan,
          workflowDrawingHints(
            page,
            context.plan,
            drawingHints,
            prepareRegions,
            clips,
            columns,
          ),
          panelOrderChapter === chapter.id,
          context,
        );
      }
      const captured: ConfirmedClippedReading[] = [];
      accepted.delete(page.id);
      const result = await readWorkflowSource(
        page,
        options,
        context.plan,
        context.dependencies.runtime,
        context.runId,
        context.settings.inpainting?.model,
        clips.get(page.id),
        captured,
        columns.get(page.id),
      );
      clips.delete(page.id);
      if (captured.length && context.plan.bubbleLayout && context.plan.autoSize)
        accepted.set(page.id, captured);
      return result;
    },
  };
}

function workflowPageContext(
  pending: () => PageWorkflowContextCommit,
): PageWorkflowRuntimeContext["dependencies"]["pageContext"] {
  return {
    saveChapterStoryMemory: async (memory) => {
      pending().storyMemory = memory;
      return memory;
    },
    saveWorkStyleGuide: async (guide) => {
      pending().styleGuide = guide;
      return guide;
    },
  };
}
function settledSoundEffectPage(
  page: MangaPage,
  failures?: ReadonlyMap<string, WorkflowSoundEffectFailure>,
) {
  // The service has just reopened the page after the chapter-wide pass.
  const issue = failures?.get(page.id);
  if (issue)
    throw new PageWorkflowPartialFailure(
      issue.message,
      page,
      undefined,
      issue.retryBlockIds,
    );
  return page;
}
