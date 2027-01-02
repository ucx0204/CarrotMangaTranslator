import type {
  PageWorkflowIssue,
  PageWorkflowRequest,
  PageWorkflowResult,
} from "../../shared/pageWorkflowTypes";
import { jobScopeChapter, type JobPageStep } from "../../shared/jobPageScope";
import {
  workflowReceipt,
  workflowStageComplete,
} from "../application/pageWorkflowReceipts";
import { summarizePageWorkflowIssues } from "../../shared/pageWorkflowPolicy";
import type { JobEvent } from "../../shared/jobTypes";
import { isDownloadPhase } from "../../shared/jobContracts";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import {
  PAGE_WORKFLOW_STAGES,
  PAGE_WORKFLOW_STAGE_LABELS,
  type PageWorkflowStage,
} from "../../shared/pageWorkflowStages";

type Run = { id: string; request: PageWorkflowRequest };
type ResumeKeys = Partial<Record<PageWorkflowStage, string>>;

// Chapter-wide SFX generation may take minutes before the first skipped page
// is reported. Show only pages the runner can still skip in every stage.
function workflowChapterScope(
  run: Run,
  chapter: ChapterSnapshot,
  ids: string[],
  keys?: ResumeKeys,
) {
  const scope = jobScopeChapter(chapter, ids);
  if (!keys) return scope;
  const { plan } = run.request;
  const selected = new Set(ids);
  const done: number[] = [];
  for (const [index, page] of chapter.pages.entries()) {
    if (!selected.has(page.id) || page.pageWorkflow?.runId !== run.id) continue;
    const receipt = workflowReceipt({ runId: run.id, plan }, page);
    if (
      plan.stages.every((stage) =>
        workflowStageComplete(receipt, page, stage, keys[stage]),
      )
    )
      done.push(index + 1);
  }
  return done.length ? { ...scope, done } : scope;
}

export function workflowStartEvent(
  run: Run,
  chapters: ChapterSnapshot[],
  pageCount: number,
  resumeKeys?: ResumeKeys,
): JobEvent {
  const { plan, selection } = run.request;
  const lettering = plan.stages.includes("sfx") ? plan.soundEffects : undefined;
  return {
    id: run.id,
    kind: "gemma-analysis",
    status: "starting",
    phase: "booting",
    progressText: "페이지 작업 준비",
    pageScope: {
      workId: chapters[0].workId,
      stages: PAGE_WORKFLOW_STAGES.filter((stage) =>
        plan.stages.includes(stage),
      ),
      chapters: chapters.map((chapter, i) =>
        workflowChapterScope(run, chapter, selection[i].pageIds, resumeKeys),
      ),
      ...(lettering && lettering.lettering !== "off"
        ? {
            lettering: lettering.lettering,
            reviewBeforeGeneration: lettering.reviewBeforeGeneration,
          }
        : {}),
    },
    progressCurrent: 0,
    progressTotal: pageCount * plan.stages.length,
  };
}

const INNER_CHECKPOINT_PHASES = new Set([
  "page_done",
  "page_skipped",
  "inpainting_done",
]);

function nestedProgress(
  event: JobEvent,
  stageLabel: string,
  pageName: string,
): JobEvent {
  // File transfers temporarily own the bar. Only settled pages advance the workflow.
  if (isDownloadPhase(event.phase)) return event;
  return {
    ...event,
    phase: INNER_CHECKPOINT_PHASES.has(event.phase ?? "")
      ? "page_running"
      : event.phase,
    progressText: [
      stageLabel,
      pageName && !event.progressText.includes(pageName) ? pageName : "",
      event.progressText,
    ]
      .filter(Boolean)
      .join(" · "),
    progressMode:
      event.progressMode === "log-only" ? event.progressMode : undefined,
    progressPercent: undefined,
  };
}

function stepPosition() {
  let chapterId: string | undefined;
  let positions: Map<string, number>;
  return (
    chapter: ChapterSnapshot,
    stage: PageWorkflowStage,
    page?: MangaPage,
  ): JobPageStep => {
    if (chapter.id !== chapterId) {
      chapterId = chapter.id;
      positions = new Map(chapter.pages.map((p, i) => [p.id, i + 1]));
    }
    return {
      chapterId: chapter.id,
      stage,
      page: page && positions.get(page.id),
    };
  };
}

// Nested single-page pipelines report their own 1/1 counters. Only the outer
// workflow owns the aggregate counters and terminal job lifecycle.
export function createPageWorkflowProgress(
  id: string,
  scope: { pageCount: number; stageCount: number },
  emit: (event: JobEvent) => void,
) {
  let current = 0;
  let stageLabel = "";
  let pageName = "";
  let chapterId: string | undefined;
  let step: JobPageStep;
  const position = stepPosition();
  const total = scope.pageCount * scope.stageCount;
  const report = (event: JobEvent) => {
    emit({
      ...nestedProgress(event, stageLabel, pageName),
      // Downloads can temporarily take over the bar. Resume the same outer
      // page afterwards. The batched SFX runner reports its own page positions.
      pageStep: step?.stage === "sfx" ? event.pageStep : step,
      id,
      kind: "gemma-analysis",
      status: "running",
      workflowProgress: { ...scope, chapterId },
      progressCurrent: current,
      progressTotal: total,
      pageIndex: undefined,
      pageTotal: undefined,
    });
  };
  const select = (
    stage: PageWorkflowStage,
    chapter: ChapterSnapshot,
    page?: MangaPage,
  ) => {
    chapterId = chapter.id;
    step = position(chapter, stage, page);
    stageLabel = `${chapter.title} · ${PAGE_WORKFLOW_STAGE_LABELS[stage]}`;
    pageName = page?.name ?? "";
  };
  const checkpoint = (
    phase: JobEvent["phase"],
    outcome?: JobPageStep["outcome"],
  ) =>
    emit({
      id,
      kind: "gemma-analysis",
      status: "running",
      phase,
      pageStep: { ...step, outcome },
      progressText: [stageLabel, pageName].filter(Boolean).join(" · "),
      workflowProgress: { ...scope, chapterId },
      progressCurrent: current,
      progressTotal: total,
    });
  return {
    emit: report,
    prepare: (stage: PageWorkflowStage, chapter: ChapterSnapshot) => {
      select(stage, chapter);
      checkpoint("model_requesting");
    },
    begin: (
      stage: PageWorkflowStage,
      page: MangaPage,
      chapter: ChapterSnapshot,
    ) => {
      select(stage, chapter, page);
      checkpoint("model_requesting");
    },
    settled: (
      stage: PageWorkflowStage,
      page: MangaPage,
      chapter: ChapterSnapshot,
      issue?: PageWorkflowIssue,
    ) => {
      select(stage, chapter, page);
      current += 1;
      // Only the outer runner publishes this checkpoint, after durable save (or skip).
      checkpoint("page_done", issue ? "failed" : "saved");
      step = { chapterId: chapter.id, stage };
    },
  };
}

export function emitWorkflowCompletion(
  emit: (event: JobEvent) => void,
  id: string,
  result: PageWorkflowResult,
  total: number,
  lastEvent?: JobEvent,
) {
  emit({
    id,
    kind: "gemma-analysis",
    status: result.status,
    phase: result.status === "completed" ? "done" : result.status,
    progressText:
      summarizePageWorkflowIssues(result.issues) ||
      (result.status === "cancelled"
        ? "페이지 작업 취소"
        : result.status === "completed"
          ? "페이지 작업 완료"
          : "페이지 작업 실패"),
    progressCurrent:
      result.status === "completed" ? total : lastEvent?.progressCurrent,
    progressTotal: total,
    pageIndex: lastEvent?.pageIndex,
    pageTotal: lastEvent?.pageTotal,
    detail: lastEvent?.detail,
  });
}
