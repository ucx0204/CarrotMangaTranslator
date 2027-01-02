import { reserveJobChapter } from "./jobPageOwnership";
import { createErasureReporter } from "./jobScopeReporter";
import { withImageRedactionReview } from "./imageRedactionReview";
import { randomUUID } from "node:crypto";
import { inpaintingActivityResources } from "./jobActivityResources";
import type {
  AutoInpaintingChapterSelection,
  StartInpaintingRequest,
  StartInpaintingResult,
} from "../../shared/inpaintingTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import { createPageJobTargetSnapshot } from "../../shared/pageRevision";
import { tMain } from "./localization";
import {
  handleInpaintingJobError,
  runInpaintingPagesJob,
} from "./inpaintingJobRunner";
import type {
  InpaintingJobPage,
  InpaintingJobState,
} from "./inpaintingJobPageTypes";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import { pageTimingSessionManager } from "./pageTimingSessionManager";
import { createJobLifetimeCleanupBoundary } from "./jobLifetimeCleanup";
import {
  productionInpaintingJobRuntime,
  type InpaintingJobRuntime,
} from "./inpaintingJobRuntime";

export type { InpaintingJobContext } from "./inpaintingJobTypes";

// eslint-disable-next-line max-lines-per-function -- job ownership and terminal cleanup order remain auditable together
export async function startInpaintingJob(
  context: InpaintingJobContext,
  request: StartInpaintingRequest,
  runtime: InpaintingJobRuntime = productionInpaintingJobRuntime,
): Promise<StartInpaintingResult> {
  if (!context.executionSettings && context.jobs.hasActive) {
    return { status: "failed", error: tMain("jobs.active") };
  }

  const id = randomUUID();
  const abortController = new AbortController();
  const completion = createJobLifetimeCleanupBoundary();
  const state = createInpaintingJobState(context, request);
  const resources = inpaintingActivityResources(
    context.executionSettings,
    request,
  );
  context.jobs.start({
    id,
    kind: "inpainting",
    resources,
    abortController,
    cleanup: completion.cleanup,
  });
  let pendingCompletion: JobEvent | undefined;
  const dispatch = createErasureReporter(context, state, runtime);
  const emit = (event: JobEvent) => {
    if (event.status === "completed") pendingCompletion = event;
    else {
      if (["failed", "cancelled", "partial"].includes(event.status))
        pendingCompletion = undefined;
      dispatch(event);
    }
  };
  const finishCompletion = (failure?: { error: unknown }) => {
    if (pendingCompletion)
      dispatch(
        failure
          ? {
              ...pendingCompletion,
              status: "failed",
              phase: "failed",
              progressText: tMain("inpainting.failed"),
              detail: String(failure.error),
            }
          : pendingCompletion,
      );
  };

  return context.jobs.run(
    id,
    async () => {
      try {
        const targets = await resolveInpaintingJobPages(
          request,
          state,
          runtime,
        );
        for (const chapter of state.chapters.values()) {
          reserveJobChapter(
            context.jobs,
            id,
            chapter,
            targets
              .filter((target) => target.chapterId === chapter.id)
              .map((target) => target.page.id),
          );
        }
        inferRequestedCompletionWorkflow(request, state, targets);
        recordInpaintingTargetPages(state, targets);
        if (targets.length === 0)
          return missingInpaintingPage(id, emit, request, state);
        const run = () =>
          runInpaintingPagesJob({
            context,
            request,
            id,
            abortController,
            emit,
            targets,
            state,
            runtime,
          });
        return "engine" in request && request.engine === "codex"
          ? await (runtime.reviewImages ?? withImageRedactionReview)(
              {
                jobId: id,
                kind: "inpainting",
                pages: targets.map((target) => target.page),
                signal: abortController.signal,
                emit,
                imageEdit: true,
              },
              run,
            )
          : await run();
      } catch (error) {
        return await handleInpaintingJobError({
          abortController,
          emit,
          error,
          id,
          request,
          state,
          context,
          runtime,
        });
      } finally {
        await finishTimedInpaintingJob(
          context,
          request,
          state,
          id,
          completion.finish,
          runtime,
          finishCompletion,
        );
      }
    },
    context.executionSettings,
  );
}

function missingInpaintingPage(
  id: string,
  emit: (event: JobEvent) => void,
  request: StartInpaintingRequest,
  state: InpaintingJobState,
): StartInpaintingResult {
  emit({
    id,
    kind: "inpainting",
    status: "failed",
    progressText: tMain("inpainting.failed"),
    phase: "failed",
    progressCurrent: 0,
    progressTotal: 0,
    pageTotal: 0,
    detail: tMain("inpainting.pageNotFound"),
  });
  return {
    status: "failed",
    ...(request.mode === "selection-pattern"
      ? { chapters: [...state.chapters.values()] }
      : { chapter: state.chapter ?? undefined }),
    error: tMain("inpainting.pageNotFound"),
    pagesChanged: state.pagesChanged,
    blocksErased: state.blocksErased,
    pagesIncomplete: state.pagesIncomplete,
    blocksIncomplete: state.blocksIncomplete,
  };
}

async function finishTimedInpaintingJob(
  context: InpaintingJobContext,
  request: StartInpaintingRequest,
  state: InpaintingJobState,
  id: string,
  resolveCompletion: () => void,
  runtime: InpaintingJobRuntime,
  finishCompletion: (failure?: { error: unknown }) => void,
): Promise<void> {
  try {
    try {
      if (request.timingSession)
        await pageTimingSessionManager.checkpoint(request.timingSession.id);
    } finally {
      await finishInpaintingJob(context, state, id, runtime);
    }
    finishCompletion();
  } catch (error) {
    finishCompletion({ error });
    throw error;
  } finally {
    context.jobs.clearIfCurrent(id);
    resolveCompletion();
  }
}

function createInpaintingJobState(
  context: InpaintingJobContext,
  request: StartInpaintingRequest,
): InpaintingJobState {
  return {
    chapter: null,
    chapters: new Map(),
    historyTransactionId:
      context.inpaintingRevisionStore?.beginTransaction() ?? null,
    inpaintingEngineLease: null,
    bubbleLayoutRunner: null,
    bubbleLayoutPostprocess: null,
    pagesChanged: 0,
    pagesIncomplete: 0,
    blocksErased: 0,
    blocksIncomplete: 0,
    targetPageIds: new Map(),
    targetSnapshots: [],
    ...resolveRequestedCompletionWorkflow(request),
  };
}

function resolveRequestedCompletionWorkflow(
  request: StartInpaintingRequest,
): Pick<InpaintingJobState, "requestedCompletionWorkflow"> {
  if (
    request.mode === "page-bubble-layout" ||
    request.postprocess?.bubbleLayout?.enabled === true
  )
    return { requestedCompletionWorkflow: "bubble-layout" };
  if (request.postprocess?.bubbleLayout?.enabled === false)
    return { requestedCompletionWorkflow: "erase-original" };
  return {};
}

function inferRequestedCompletionWorkflow(
  request: StartInpaintingRequest,
  state: InpaintingJobState,
  targets: readonly InpaintingJobPage[],
): void {
  if (!canInferFullPageCompletionWorkflow(request)) return;
  const workflows = new Set(
    targets.flatMap(({ page }) =>
      page.translationCompletion ? [page.translationCompletion.workflow] : [],
    ),
  );
  if (workflows.size > 1) {
    throw new Error(tMain("inpainting.mixedCompletionWorkflows"));
  }
  const inferredWorkflow = [...workflows][0];
  if (
    state.requestedCompletionWorkflow &&
    inferredWorkflow &&
    targets.some(
      ({ page }) =>
        page.translationCompletion?.status === "pending" &&
        page.translationCompletion.workflow !==
          state.requestedCompletionWorkflow,
    )
  ) {
    throw new Error(tMain("inpainting.mixedCompletionWorkflows"));
  }
  if (state.requestedCompletionWorkflow) return;
  if (workflows.size === 1) {
    state.requestedCompletionWorkflow = inferredWorkflow;
  }
}

function canInferFullPageCompletionWorkflow(
  request: StartInpaintingRequest,
): boolean {
  return (
    request.mode === "selection-pattern" ||
    request.mode === "chapter-pattern-pending" ||
    (request.mode === "page-pattern" && request.blockId === undefined)
  );
}

function recordInpaintingTargetPages(
  state: InpaintingJobState,
  targets: readonly InpaintingJobPage[],
): void {
  for (const target of targets) {
    const pageIds = state.targetPageIds.get(target.chapterId) ?? new Set();
    pageIds.add(target.page.id);
    state.targetPageIds.set(target.chapterId, pageIds);
    state.targetSnapshots.push(
      createPageJobTargetSnapshot(target.chapterId, target.page),
    );
  }
}

async function finishInpaintingJob(
  context: InpaintingJobContext,
  state: InpaintingJobState,
  id: string,
  runtime: InpaintingJobRuntime,
): Promise<void> {
  try {
    if (state.historyTransactionId) {
      context.inpaintingRevisionStore?.discardIfEmpty(
        state.historyTransactionId,
      );
    }
  } finally {
    try {
      await state.inpaintingEngineLease?.release();
    } finally {
      await disposeBubbleLayoutSessions(
        runtime,
        context.jobs.get(id)?.resources,
        state.bubbleLayoutRunner,
      );
    }
  }
}

async function disposeBubbleLayoutSessions(
  runtime: InpaintingJobRuntime,
  resources:
    | readonly import("../../shared/appActivityTypes").AppActivityResource[]
    | undefined,
  runner: InpaintingJobState["bubbleLayoutRunner"],
): Promise<void> {
  try {
    if (
      resources &&
      !resources.some((resource) => resource.kind === "model-runtime")
    )
      return;
    await runtime.disposeBubbleLayoutSessions?.();
  } catch (error) {
    runtime.logError("Failed to release KoharuLayout sessions after job", {
      error,
    });
    throw error;
  } finally {
    await runner?.dispose?.();
  }
}

async function resolveInpaintingJobPages(
  request: StartInpaintingRequest,
  state: InpaintingJobState,
  runtime: InpaintingJobRuntime,
): Promise<InpaintingJobPage[]> {
  if (request.mode !== "selection-pattern") {
    const chapter = await runtime.openChapter(request.chapterId);
    state.chapter = chapter;
    state.chapters.set(chapter.id, chapter);
    const pages =
      request.mode === "chapter-pattern-pending"
        ? chapter.pages.filter(
            (page) =>
              !page.inpaintedImagePath ||
              (page.translationCompletion !== undefined &&
                page.translationCompletion.status !== "completed"),
          )
        : chapter.pages.filter((page) => page.id === request.pageId);
    return pages.map((page) => ({ chapterId: chapter.id, page }));
  }

  if (request.selections.length !== 1) {
    throw new Error("Exactly one chapter selection is required.");
  }

  const selection = request.selections[0];
  if (!selection) {
    throw new Error("Exactly one chapter selection is required.");
  }
  const chapter = await runtime.openChapter(selection.chapterId);
  if (chapter.workId !== request.workId) {
    throw new Error("The selected chapter must belong to the requested work.");
  }
  state.chapters.set(chapter.id, chapter);
  return resolveSelectedChapterPages(chapter, selection);
}

function resolveSelectedChapterPages(
  chapter: ChapterSnapshot,
  selection: AutoInpaintingChapterSelection,
): InpaintingJobPage[] {
  if (selection.mode === "all")
    return chapter.pages.map((page) => ({ chapterId: chapter.id, page }));
  if (selection.pageIds.length === 0)
    throw new Error("At least one page selection is required.");

  const selectedPageIds = new Set<string>();
  for (const pageId of selection.pageIds) {
    if (selectedPageIds.has(pageId)) {
      throw new Error("Duplicate page selections are not allowed.");
    }
    selectedPageIds.add(pageId);
  }
  const knownPageIds = new Set(chapter.pages.map((page) => page.id));
  for (const pageId of selectedPageIds) {
    if (!knownPageIds.has(pageId)) {
      throw new Error("The selected page does not belong to the chapter.");
    }
  }
  return chapter.pages.flatMap((page) =>
    selectedPageIds.has(page.id) ? [{ chapterId: chapter.id, page }] : [],
  );
}
