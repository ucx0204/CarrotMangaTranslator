import type { JobState } from "../../../shared/jobTypes";
import type { JobPageScope } from "../../../shared/jobPageScope";
import { isTerminalJobStatus } from "../../../shared/jobContracts";
import type { PageWorkflowStage } from "../../../shared/pageWorkflowStages";
import {
  taskStages,
  mergeChapterPass,
  type QueuedModelTask,
  type TaskChapter,
  type TaskQueueControls,
} from "./modelTaskQueue";

export type ModelTaskScope = {
  id: string;
  workTitle: string;
  chapters: TaskChapter[];
  stages: PageWorkflowStage[];
  active?: JobPageScope["active"];
  stageDone?: number[];
  status: JobState["status"] | "waiting";
  entry?: QueuedModelTask;
  jobId?: string;
  attempt?: string;
  lettering?: JobPageScope["lettering"];
  reviewBeforeGeneration?: boolean;
};

export function queuedScope(
  entry: QueuedModelTask,
  waiting = true,
): ModelTaskScope {
  const stages = taskStages(entry);
  const effects =
    entry.task.kind === "workflow" && stages.includes("sfx")
      ? entry.task.request.plan.soundEffects
      : undefined;
  return {
    id: entry.id,
    entry,
    workTitle: entry.workTitle,
    chapters: entry.chapters,
    stages,
    status: waiting ? "waiting" : "starting",
    ...(effects && effects.lettering !== "off"
      ? {
          lettering: effects.lettering,
          reviewBeforeGeneration: effects.reviewBeforeGeneration,
        }
      : {}),
  };
}

function matchingEntry(
  entry: QueuedModelTask | null | undefined,
  job: JobState,
  scope: JobPageScope,
) {
  if (entry?.source.workId !== scope.workId) return;
  if ((entry.task.kind === "workflow") !== Boolean(job.workflowProgress))
    return;
  if (entry.task.kind === "erase" && job.kind !== "inpainting") return;
  if (
    entry.task.kind === "translation" &&
    job.kind !== "gemma-analysis" &&
    job.kind !== "inpainting"
  )
    return;
  const ids = new Set(entry.chapters.map((c) => c.id));
  if (scope.chapters.every((c) => ids.has(c.id))) return entry;
}

export function currentTaskScope(
  job: JobState | undefined,
  queue: TaskQueueControls | null,
  finished?: ModelTaskScope,
): ModelTaskScope | undefined {
  const entry = finished ? finished.entry : queue?.current;
  if (!job || !job.pageScope || (!finished && isInactive(job)))
    return pendingScope(entry, job);
  const match = matchingEntry(entry, job, job.pageScope);
  return runningScope(
    job,
    job.pageScope,
    match,
    finished?.workTitle ?? queue?.workTitle?.(job.pageScope.workId),
  );
}

function isInactive(job: JobState) {
  return isTerminalJobStatus(job.status) || job.status === "idle";
}

function pendingScope(
  entry: QueuedModelTask | null | undefined,
  job: JobState | undefined,
) {
  if (!entry || (job && !isInactive(job) && !matchesPending(entry, job)))
    return;
  return queuedScope(entry, false);
}

function matchesPending(entry: QueuedModelTask, job: JobState) {
  if (entry.task.kind === "workflow") return Boolean(job.workflowProgress);
  return (
    !job.workflowProgress &&
    (job.kind === "inpainting" || job.kind === "gemma-analysis")
  );
}

function runningScope(
  job: JobState,
  scope: JobPageScope,
  entry?: QueuedModelTask,
  workTitle = "",
): ModelTaskScope {
  return {
    ...scope,
    id: entry?.id ?? job.executionId ?? job.id,
    jobId: job.id,
    attempt: job.executionId,
    entry,
    workTitle: entry?.workTitle ?? workTitle,
    chapters:
      entry && !job.workflowProgress
        ? mergeChapterPass(entry, scope, job.status)
        : scope.chapters,
    stages: entry ? taskStages(entry) : scope.stages,
    status: job.status,
  };
}

function chapterFinished(scope: ModelTaskScope, chapter: TaskChapter) {
  if (chapter.complete) return true;
  return (
    scope.status === "completed" &&
    (!scope.entry || scope.entry.task.kind === "workflow")
  );
}

export function countScopePages(chapter: TaskChapter) {
  return chapter.pending
    ? undefined
    : (chapter.selectedCount ?? chapter.pages?.length ?? chapter.total);
}

export function scopeTotals(scope: ModelTaskScope) {
  let total = 0,
    done = 0,
    failed = 0,
    pending = false;
  for (const chapter of scope.chapters) {
    const count = countScopePages(chapter);
    if (count === undefined) pending = true;
    total += count ?? 0;
    const issues = chapter.failed?.length ?? 0;
    failed += issues;
    done += chapterFinished(scope, chapter)
      ? Math.max(0, (count ?? 0) - issues)
      : (chapter.done?.length ?? 0);
  }
  return {
    total: pending ? undefined : total,
    done,
    failed,
    remaining: pending ? undefined : Math.max(0, total - done - failed),
  };
}

export function chapterPageGroups(scope: ModelTaskScope, chapter: TaskChapter) {
  const active =
    scope.active?.chapterId === chapter.id ? scope.active : undefined;
  if (
    (chapter.pending && !active) ||
    chapter.selectedCount !== undefined ||
    scope.status === "waiting"
  )
    return;
  const processed =
    active && active.stage !== scope.stages.at(-1)
      ? scope.stageDone
      : undefined;
  const groups = groupPages(
    chapter,
    chapterFinished(scope, chapter),
    active?.page,
    processed,
  );
  return (Object.keys(groups) as Array<keyof typeof groups>)
    .filter((kind) => groups[kind].length)
    .map((kind) => [kind, groups[kind]] as const);
}

function groupPages(
  chapter: TaskChapter,
  finished: boolean,
  active?: number,
  processed?: number[],
) {
  const failed = new Set(chapter.failed);
  const done = new Set(chapter.done);
  const settled = new Set(processed);
  const all =
    chapter.pages ?? Array.from({ length: chapter.total }, (_, i) => i + 1);
  const groups = {
    done: [] as number[],
    processed: [] as number[],
    running: [] as number[],
    waiting: [] as number[],
    failed: [] as number[],
  };
  for (const number of all) {
    if (failed.has(number)) groups.failed.push(number);
    else if (finished || done.has(number)) groups.done.push(number);
    else if (active === number) groups.running.push(number);
    else if (settled.has(number)) groups.processed.push(number);
    else groups.waiting.push(number);
  }
  return groups;
}

/** Only compress runs of consecutive page numbers, never infer a range from its endpoints. */
export function pageRanges(values: readonly number[]) {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(first === sorted[i] ? String(first) : `${first}–${sorted[i]}`);
  }
  return parts.join(", ");
}

export function compactChapterRange(chapters: readonly TaskChapter[]) {
  if (chapters.length === 1) return chapters[0].title;
  const parts = chapters.map(({ title }) => /^(.*?)(\d+)(\D*)$/.exec(title));
  const first = parts[0];
  if (
    !first ||
    /[\d.,]$/.test(first[1]) ||
    !parts.every(
      (part, i) =>
        part &&
        part[1] === first[1] &&
        part[3] === first[3] &&
        Number(part[2]) === Number(first[2]) + i,
    )
  )
    return;
  return `${first[1]}${first[2]}–${parts.at(-1)?.[2]}${first[3]}`;
}
