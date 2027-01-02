import type {
  PageWorkflowRequest,
  PageWorkflowResult,
} from "../../shared/pageWorkflowTypes";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { ChapterReservationTarget } from "./jobActivityResources";
import {
  createPageWorkflowProgress,
  emitWorkflowCompletion,
  workflowStartEvent,
} from "./pageWorkflowProgress";
import { PageWorkflowTimingRecorder } from "../pageWorkflow/pageWorkflowTimingRecorder";
import {
  pageWorkflowNeedsExclusiveModel,
  preflightPageWorkflow,
} from "../../shared/pageWorkflowPolicy";
import { executePageWorkflow } from "../application/pageWorkflowService";
import {
  getRunPaths,
  openChapter,
  resolveWorkContextForChapter,
} from "../library";
import { captureWorkInstructions } from "../../shared/workContextInstructions";
import { preparePageWorkflowRun } from "../pageWorkflowRunStore";
import {
  createWorkflowJobRuntime,
  type WorkflowRuntimeInput,
} from "./pageWorkflowJobRuntime";
import { workflowTranslates } from "../../shared/pageWorkflowStages";
import { workflowConfigurationKeys } from "../pageWorkflow/pageWorkflowConfiguration";
import { isNonRetriableRuntimeError } from "../pipeline/failure";
import {
  acquireJobPageOwnership,
  assertJobPagesAvailable,
  releaseJobPage,
  reserveJobChapter,
} from "./jobPageOwnership";
import { createJobLifetimeCleanupBoundary } from "./jobLifetimeCleanup";
import { emitJobEvent } from "./jobEvents";
import type { AppSettings } from "../../shared/settingsTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { AppActivityResource } from "../../shared/appActivityTypes";
import { logError, logInfo } from "../logger";

function workflowUsesCodexImages({ plan }: PageWorkflowRequest) {
  return (
    (plan.stages.includes("sfx") && plan.soundEffects?.lettering === "codex") ||
    (plan.stages.includes("erase") && plan.erasureEngine === "codex")
  );
}

function workflowResources(
  request: PageWorkflowRequest,
  settings: AppSettings,
): AppActivityResource[] {
  const codexImages = workflowUsesCodexImages(request);
  return [
    {
      kind: "model-runtime",
      scope: "*",
      access: pageWorkflowNeedsExclusiveModel(request, settings)
        ? "write"
        : "read",
    },
    ...((workflowTranslates(request.plan) &&
      settings.modelProvider === "claude-code") ||
    (codexImages && settings.imageReview?.provider === "claude")
      ? [{ kind: "claude-auth" as const, scope: "*", access: "read" as const }]
      : []),
    ...((workflowTranslates(request.plan) &&
      settings.modelProvider === "openai-codex") ||
    codexImages
      ? [{ kind: "codex-auth" as const, scope: "*", access: "read" as const }]
      : []),
  ];
}

export async function startPageWorkflowJob(
  context: WorkflowJobInput["context"],
  request: PageWorkflowRequest,
  settings: AppSettings,
): Promise<PageWorkflowResult> {
  if (settings.ocr.pipeline !== "hayai" && settings.ocr.pipeline !== "hunyuan")
    throw new Error("페이지 작업은 HayaiOCR에서만 실행할 수 있습니다.");
  const run = await preparePageWorkflowRun(
    context.appPaths.dataRoot,
    request,
    async (chapterId) =>
      captureWorkInstructions(
        (await resolveWorkContextForChapter(chapterId)).styleGuide,
      ),
  );
  const chapters = await Promise.all(
    run.request.selection.map((s) => openChapter(s.chapterId)),
  );
  const preflight = preflightPageWorkflow(run.request, chapters);
  if (preflight.issues.length)
    return {
      runId: run.id,
      status: "failed",
      issues: preflight.issues,
      chapters,
    };
  // Keep only pre-detection evidence and ownership IDs in the running job.
  // Each stage still opens the latest chapter before committing any page.
  const initial = initialErasurePages(request, chapters);
  const chapterTargets = chapters.map(({ id, workId }) => ({ id, workId }));
  const configurationKeys = workflowConfigurationKeys(
    settings,
    run.request.plan,
  );
  const start = workflowStartEvent(
    run,
    chapters,
    preflight.pageCount,
    request.resumeRunId ? configurationKeys : undefined,
  );
  const abortController = new AbortController();
  const lifetime = createJobLifetimeCleanupBoundary();
  context.jobs.start({
    id: run.id,
    kind: "gemma-analysis",
    abortController,
    cleanup: lifetime.cleanup,
    resources: workflowResources(run.request, settings),
  });
  const timing = new PageWorkflowTimingRecorder(
    context.appPaths.dataRoot,
    run.id,
    run.request,
    chapters,
  );
  const emit = workflowAttemptEmitter(
    context,
    timing.record.attemptId,
    preflight.pageCount,
    run.request.plan.stages.length,
  );
  emit(start);
  return context.jobs.run(
    run.id,
    () =>
      runWorkflowJobSafely({
        context,
        run,
        configurationKeys,
        initialErasurePages: initial,
        resuming: Boolean(request.resumeRunId),
        settings,
        abortController,
        lifetime,
        emit,
        chapterTargets,
        preflight,
        timing,
      }),
    settings,
  );
}

function workflowAttemptEmitter(
  context: WorkflowJobInput["context"],
  executionId: string,
  pageCount: number,
  stageCount: number,
) {
  return (event: JobEvent) =>
    emitJobEvent(context.jobs, context.getMainWindow(), {
      ...event,
      executionId,
      workflowProgress: {
        pageCount,
        stageCount,
        chapterId: event.workflowProgress?.chapterId,
      },
    });
}

type WorkflowJobInput = WorkflowRuntimeInput & {
  configurationKeys: ReturnType<typeof workflowConfigurationKeys>;
  chapterTargets: ChapterReservationTarget[];
  preflight: ReturnType<typeof preflightPageWorkflow>;
  timing: PageWorkflowTimingRecorder;
};

// A resumed job restores the original request. Check the incoming request
// and the selected pages before detection can replace their earlier state.
function initialErasurePages(
  request: PageWorkflowRequest,
  chapters: ChapterSnapshot[],
) {
  if (
    request.resumeRunId !== undefined ||
    !request.plan.stages.includes("erase")
  )
    return;
  const pages = new Map<string, string>();
  for (const [index, chapter] of chapters.entries()) {
    const selected = new Set(request.selection[index].pageIds);
    for (const page of chapter.pages) {
      if (selected.has(page.id) && untouchedPage(page))
        pages.set(page.id, page.imagePath);
    }
  }
  return pages;
}

function untouchedPage(page: MangaPage) {
  return (
    page.analysisStatus === "idle" &&
    !page.blocks.length &&
    !page.pageWorkflow &&
    !page.soundEffectReview &&
    !page.translationCheckpoint &&
    !page.translationCompletion &&
    !page.erasedWorkflowRegions &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance
  );
}

async function runWorkflowJob(input: WorkflowJobInput) {
  const {
    context,
    run,
    abortController,
    lifetime,
    emit,
    chapterTargets,
    preflight,
    timing,
  } = input;
  const { plan } = run.request;
  const progress = createPageWorkflowProgress(
    run.id,
    {
      pageCount: preflight.pageCount,
      stageCount: plan.stages.length,
    },
    emit,
  );
  const runtime = createWorkflowJobRuntime(input, progress.emit, (chapterId) =>
    getRunPaths(chapterId, run.id),
  );
  lifetime.registerResourceCleanup(runtime.dispose);
  try {
    reserveWorkflowChapters(context, run, chapterTargets);
    const result = await executePageWorkflow(
      {
        runId: run.id,
        ...run.request,
        signal: abortController.signal,
        configurationKeys: input.configurationKeys,
      },
      {
        ...runtime,
        prepareStage: async (stage, chapter, pageIds) => {
          progress.prepare(stage, chapter);
          await runtime.prepareStage(stage, chapter, pageIds);
        },
        pageSettled: progress.settled,
        reportFailure: (error, location) =>
          logError("Page workflow failure", {
            id: run.id,
            executionId: timing.record.attemptId,
            ...location,
            error,
          }),
        group: (stage, execute) =>
          timing.stage(stage, () => runtime.group(stage, execute)),
        startPageTiming: (stage, chapterId, page) =>
          timing.startPage(stage, chapterId, page),
        skipPageTiming: (stage, chapterId, pageId) =>
          timing.skipPage(stage, chapterId, pageId),
        readChapter: openChapter,
        acquirePage: (chapterId, pageId) =>
          acquireJobPageOwnership(context.jobs, run.id, chapterId, pageId),
        releasePage: (chapterId, pageId) =>
          releaseJobPage(context.jobs, run.id, chapterId, pageId),
        isFatal: isNonRetriableRuntimeError,
        progress: progress.begin,
      },
    );
    return result;
  } finally {
    await timing.cleanup(runtime.dispose);
  }
}

function reserveWorkflowChapters(
  context: WorkflowJobInput["context"],
  run: WorkflowJobInput["run"],
  chapters: ChapterReservationTarget[],
) {
  const pageIds = (chapterId: string) =>
    run.request.selection.find((s) => s.chapterId === chapterId)?.pageIds ?? [];
  for (const chapter of chapters)
    assertJobPagesAvailable(
      context.jobs,
      run.id,
      chapter.id,
      pageIds(chapter.id),
    );
  for (const chapter of chapters)
    reserveJobChapter(context.jobs, run.id, chapter, pageIds(chapter.id), [
      { kind: "work-context", scope: chapter.workId, access: "write" },
    ]);
}

async function runWorkflowJobSafely(
  input: Parameters<typeof runWorkflowJob>[0],
) {
  try {
    await input.timing.checkpoint();
    const result = await runWorkflowJob(input);
    await input.timing.finish(result.status);
    const lastEvent = input.context.jobs.get(input.run.id)?.lastEvent;
    logInfo("Page workflow result", {
      id: input.run.id,
      executionId: input.timing.record.attemptId,
      status: result.status,
      issues: result.issues,
      lastEvent,
    });
    emitWorkflowCompletion(
      input.emit,
      input.run.id,
      result,
      input.preflight.pageCount * input.run.request.plan.stages.length,
      lastEvent,
    );
    return result;
  } catch (error) {
    logError("Page workflow execution failed", {
      id: input.run.id,
      executionId: input.timing.record.attemptId,
      lastEvent: input.context.jobs.get(input.run.id)?.lastEvent,
      error,
    });
    await input.timing.finish(
      input.abortController.signal.aborted ? "cancelled" : "failed",
    );
    input.emit({
      id: input.run.id,
      kind: "gemma-analysis",
      status: input.abortController.signal.aborted ? "cancelled" : "failed",
      phase: input.abortController.signal.aborted ? "cancelled" : "failed",
      progressText: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    input.context.jobs.clearIfCurrent(input.run.id);
    input.lifetime.finish();
  }
}
