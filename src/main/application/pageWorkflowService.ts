import type { MangaPage, ChapterSnapshot } from "../../shared/libraryTypes";
import { workflowErasureSource } from "../../shared/pageWorkflowPolicy";
import { PageWorkflowPartialFailure } from "./pageWorkflowPartialFailure";
import {
  workflowReceipt,
  workflowStageComplete,
  completeWorkflowReceipt,
  failWorkflowReceipt,
} from "./pageWorkflowReceipts";
import {
  type PageWorkflowPlan,
  type PageWorkflowResult,
  type PageWorkflowIssue,
} from "../../shared/pageWorkflowTypes";
import {
  PAGE_WORKFLOW_STAGES,
  type PageWorkflowStage,
} from "../../shared/pageWorkflowStages";

export type PageWorkflowExecutionPort = {
  reportFailure?: (
    error: unknown,
    context: { chapterId?: string; pageId?: string; stage?: PageWorkflowStage },
  ) => void;
  startPageTiming?: (
    stage: PageWorkflowStage,
    chapterId: string,
    page: MangaPage,
  ) => () => Promise<void>;
  skipPageTiming?: (
    stage: PageWorkflowStage,
    chapterId: string,
    pageId: string,
  ) => void;
  group?: <T>(stage: PageWorkflowStage, run: () => Promise<T>) => Promise<T>;
  restoreCompletedStage?: (
    stage: PageWorkflowStage,
    page: MangaPage,
  ) => Promise<void>;
  readChapter: (chapterId: string) => Promise<ChapterSnapshot>;
  acquirePage: (chapterId: string, pageId: string) => Promise<void>;
  releasePage: (chapterId: string, pageId: string) => void;
  save: (
    chapterId: string,
    before: MangaPage,
    after: MangaPage,
  ) => Promise<void>;
  prepareStage: (
    stage: PageWorkflowStage,
    chapter: ChapterSnapshot,
    pageIds: string[],
  ) => Promise<void>;
  finishStage?: () => Promise<void>;
  execute: (
    stage: PageWorkflowStage,
    chapter: ChapterSnapshot,
    page: MangaPage,
  ) => Promise<MangaPage>;
  progress: (
    stage: PageWorkflowStage,
    page: MangaPage,
    chapter: ChapterSnapshot,
  ) => void;
  pageSettled?: (
    stage: PageWorkflowStage,
    page: MangaPage,
    chapter: ChapterSnapshot,
    issue?: PageWorkflowIssue,
  ) => void;
  isFatal: (error: unknown) => boolean;
};
export type PageWorkflowExecution = {
  configurationKeys?: Partial<Record<PageWorkflowStage, string>>;
  runId: string;
  plan: PageWorkflowPlan;
  selection: Array<{ chapterId: string; pageIds: string[] }>;
  signal: AbortSignal;
};

export async function executePageWorkflow(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
): Promise<PageWorkflowResult> {
  const issues: PageWorkflowIssue[] = [];
  try {
    for (const selection of input.selection) {
      await executeWorkflowChapter(input, port, selection, (issue) =>
        issues.push(issue),
      );
    }
  } catch (error) {
    port.reportFailure?.(error, {});
    if (!input.signal.aborted)
      issues.push({
        chapterId: "",
        message: error instanceof Error ? error.message : String(error),
      });
  }
  return {
    runId: input.runId,
    status: input.signal.aborted
      ? "cancelled"
      : issues.some((issue) => !issue.pageId)
        ? "failed"
        : issues.length
          ? "partial"
          : "completed",
    chapters: await Promise.all(
      input.selection.map((item) => port.readChapter(item.chapterId)),
    ),
    issues,
  };
}

async function executeWorkflowChapter(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  selection: PageWorkflowExecution["selection"][number],
  onIssue: (issue: PageWorkflowIssue) => void,
) {
  const acquired: string[] = [];
  const issues: PageWorkflowIssue[] = [];
  try {
    for (const id of selection.pageIds) {
      await port.acquirePage(selection.chapterId, id);
      acquired.push(id);
    }
    for (const stage of PAGE_WORKFLOW_STAGES.filter((id) =>
      input.plan.stages.includes(id),
    )) {
      input.signal.throwIfAborted();
      const chapter = await port.readChapter(selection.chapterId);
      const currentIds = new Set(chapter.pages.map((page) => page.id));
      if (acquired.some((id) => !currentIds.has(id)))
        throw new Error("작업 대상 페이지가 사라졌습니다.");
      const acquiredIds = new Set(acquired);
      const pageIds = chapter.pages
        .map((page) => page.id)
        .filter(
          (id) =>
            acquiredIds.has(id) &&
            !hasFailedDependency(issues, id, stage, input.plan),
        );
      if (reportCompletedStage(input, port, chapter, pageIds, stage)) continue;
      const execute = () =>
        executeWorkflowStage(input, port, chapter, pageIds, stage, (issue) => {
          issues.push(issue);
          onIssue(issue);
        });
      await (port.group ? port.group(stage, execute) : execute());
    }
    return issues;
  } finally {
    for (const id of acquired) port.releasePage(selection.chapterId, id);
  }
}

async function executeWorkflowStage(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  chapter: ChapterSnapshot,
  pageIds: string[],
  stage: PageWorkflowStage,
  onIssue: (issue: PageWorkflowIssue) => void,
) {
  try {
    await port.prepareStage(stage, chapter, pageIds);
    await executeWorkflowPages(input, port, chapter, pageIds, stage, onIssue);
  } catch (error) {
    port.reportFailure?.(error, { chapterId: chapter.id, stage });
    try {
      await port.finishStage?.();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `페이지 단계 처리와 종료에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`,
        { cause: cleanupError },
      );
    }
    throw error;
  }
  await port.finishStage?.();
}

function reportCompletedStage(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  chapter: ChapterSnapshot,
  pageIds: string[],
  stage: PageWorkflowStage,
) {
  const pages = chapter.pages.filter((page) => pageIds.includes(page.id));
  const complete = pages.every((page) =>
    workflowStageComplete(
      workflowReceipt(input, page),
      page,
      stage,
      input.configurationKeys?.[stage],
    ),
  );
  if (complete)
    pages.forEach((page) => {
      port.progress(stage, page, chapter);
      port.pageSettled?.(stage, page, chapter);
      port.skipPageTiming?.(stage, chapter.id, page.id);
    });
  return complete;
}

function hasFailedDependency(
  issues: PageWorkflowIssue[],
  pageId: string,
  stage: PageWorkflowStage,
  plan: PageWorkflowPlan,
) {
  return issues.some((issue) => {
    if (issue.pageId !== pageId) return false;
    // Standalone erasure is independent; a combined run must not erase after
    // its translation request failed.
    if (stage === "erase")
      return (
        issue.stage === "detect" ||
        (plan.stages.includes("translate") &&
          (issue.stage === "ocr" || issue.stage === "source-rules")) ||
        issue.stage === "translate" ||
        issue.stage === "format-rules"
      );
    // Text review does not depend on a successfully generated clean background.
    if (stage === "review" && issue.stage === "erase") return false;
    return true;
  });
}

async function executeWorkflowPage(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  chapter: ChapterSnapshot,
  pageId: string,
  stage: PageWorkflowStage,
): Promise<PageWorkflowIssue | undefined> {
  const current = await port.readChapter(chapter.id);
  const before = current.pages.find((page) => page.id === pageId);
  if (!before) throw new Error("작업 대상 페이지가 사라졌습니다.");
  const receipt = workflowReceipt(input, before);
  port.progress(stage, before, current);
  if (
    workflowStageComplete(
      receipt,
      before,
      stage,
      input.configurationKeys?.[stage],
    )
  ) {
    port.skipPageTiming?.(stage, chapter.id, pageId);
    await port.restoreCompletedStage?.(stage, before);
    return;
  }
  const finishTiming = port.startPageTiming?.(stage, chapter.id, before);
  try {
    return await executeAndSaveWorkflowPage(
      input,
      port,
      chapter.id,
      current,
      before,
      stage,
      receipt,
    );
  } finally {
    await finishTiming?.();
  }
}

async function executeAndSaveWorkflowPage(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  chapterId: string,
  current: ChapterSnapshot,
  before: MangaPage,
  stage: PageWorkflowStage,
  receipt: ReturnType<typeof workflowReceipt>,
): Promise<PageWorkflowIssue | undefined> {
  let after: MangaPage;
  const source =
    stage === "erase" ? workflowErasureSource(before, input.plan) : before;
  try {
    after = await port.execute(stage, current, before);
    input.signal.throwIfAborted();
  } catch (error) {
    port.reportFailure?.(error, { chapterId, pageId: before.id, stage });
    if (input.signal.aborted || port.isFatal(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const partial: Pick<
      PageWorkflowPartialFailure,
      "page" | "retryBlockIds" | "incompleteBlockCount"
    > = error instanceof PageWorkflowPartialFailure ? error : { page: before };
    await port.save(
      chapterId,
      before,
      failWorkflowReceipt(
        receipt,
        source,
        partial.page,
        stage,
        message,
        partial.retryBlockIds,
      ),
    );
    return {
      chapterId,
      pageId: before.id,
      stage,
      message,
      incompleteBlockCount: partial.incompleteBlockCount,
    };
  }
  await port.save(
    chapterId,
    before,
    completeWorkflowReceipt(
      receipt,
      source,
      after,
      stage,
      input.configurationKeys?.[stage],
    ),
  );
}

async function executeWorkflowPages(
  input: PageWorkflowExecution,
  port: PageWorkflowExecutionPort,
  chapter: ChapterSnapshot,
  pageIds: string[],
  stage: PageWorkflowStage,
  onIssue: (issue: PageWorkflowIssue) => void,
) {
  for (const pageId of pageIds) {
    input.signal.throwIfAborted();
    const issue = await executeWorkflowPage(
      input,
      port,
      chapter,
      pageId,
      stage,
    );
    const page = chapter.pages.find((item) => item.id === pageId);
    if (page) port.pageSettled?.(stage, page, chapter, issue);
    if (issue) onIssue(issue);
  }
}
