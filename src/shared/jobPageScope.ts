import type { z } from "zod";
import {
  isTerminalJobStatus,
  type JobStatus,
  type jobPageScopeSchema,
  type jobPageStepSchema,
} from "./jobContracts";
import type { ChapterSnapshot } from "./libraryTypes";

export type JobPageStep = z.infer<typeof jobPageStepSchema>;
export type JobPageScope = z.infer<typeof jobPageScopeSchema>;
export type JobScopeChapter = JobPageScope["chapters"][number];

export function chapterPageNumbers(
  pages: readonly { id: string }[],
  selected: readonly string[],
): number[] {
  const order = new Map(pages.map((page, index) => [page.id, index + 1]));
  return selected.flatMap((id) => order.get(id) ?? []);
}

export function jobScopeChapter(
  chapter: Pick<ChapterSnapshot, "id" | "title"> & {
    pages: readonly { id: string }[];
  },
  selected: readonly string[],
): JobScopeChapter {
  const pages = chapterPageNumbers(chapter.pages, selected);
  const total = chapter.pages.length;
  return {
    id: chapter.id,
    title: chapter.title,
    total,
    ...(pages.length === total &&
    pages.every((page, index) => page === index + 1)
      ? {}
      : { pages }),
  };
}

/** The initial selection travels once. Only durable checkpoints advance pages.
 * Both the main-process reconnect snapshot and the live renderer fold the same steps. */
export function projectJobPageScope(
  previous: JobPageScope | undefined,
  event: {
    status: JobStatus;
    pageScope?: JobPageScope;
    pageStep?: JobPageStep;
  },
) {
  const scope = event.pageScope ?? previous;
  if (!scope) return undefined;
  if (isTerminalJobStatus(event.status))
    return { ...scope, active: undefined, stageDone: undefined };
  const step = event.pageStep;
  if (!step) return scope;
  const index = scope.chapters.findIndex((c) => c.id === step.chapterId);
  if (!inSelection(scope, index, step)) return scope;
  const sameStage =
    scope.active?.stage === step.stage &&
    scope.active.chapterId === step.chapterId;
  const stageDone = sameStage ? scope.stageDone : undefined;
  if (!step.outcome || !step.page) return { ...scope, active: step, stageDone };
  return applyCheckpoint(scope, step, index, step.page, stageDone);
}

function inSelection(
  scope: JobPageScope,
  index: number,
  { stage, page }: JobPageStep,
) {
  if (index < 0 || !scope.stages.includes(stage)) return false;
  if (page === undefined) return true;
  const chapter = scope.chapters[index];
  return (
    page > 0 &&
    page <= chapter.total &&
    (!chapter.pages || chapter.pages.includes(page))
  );
}

function applyCheckpoint(
  scope: JobPageScope,
  step: JobPageStep,
  index: number,
  page: number,
  stageDone?: number[],
) {
  const chapter = scope.chapters[index];
  const failed = step.outcome === "failed";
  const final = step.stage === scope.stages.at(-1);
  const next = {
    ...scope,
    active: { chapterId: step.chapterId, stage: step.stage },
    stageDone: appendPage(stageDone, page),
  };
  if (!failed && !final) return next;
  if (chapter.failed?.includes(page)) return next;
  const chapters = scope.chapters.slice();
  chapters[index] = failed
    ? {
        ...chapter,
        failed: appendPage(chapter.failed, page),
        done: chapter.done?.filter((item) => item !== page),
      }
    : { ...chapter, done: appendPage(chapter.done, page) };
  return { ...next, chapters };
}

function appendPage(list: number[] | undefined, page: number) {
  return list?.includes(page) ? list : [...(list ?? []), page];
}
