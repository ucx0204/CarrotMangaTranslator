import { createContext, useContext } from "react";
import type {
  ChapterSnapshot,
  LibraryIndex,
} from "../../../shared/libraryTypes";
import type { PageWorkflowRequest } from "../../../shared/pageWorkflowTypes";
import type {
  AutoInpaintingChapterSelection,
  InpaintingPostprocessOptions,
} from "../../../shared/inpaintingTypes";
import type { TranslationFlowOptions } from "./translationActionTypes";
import {
  jobScopeChapter,
  type JobPageScope,
  type JobScopeChapter,
} from "../../../shared/jobPageScope";
import type { JobEvent, JobState } from "../../../shared/jobTypes";
import { isTerminalJobStatus } from "../../../shared/jobContracts";
import { resolveTranslationCompletionOptions } from "./translationBubbleLayoutWorkflowSupport";
import {
  PAGE_WORKFLOW_STAGES,
  type PageWorkflowStage,
} from "../../../shared/pageWorkflowStages";
import { insertItemAt, moveItemById } from "../lib/dnd";

export type ModelTask =
  | { kind: "workflow"; request: PageWorkflowRequest }
  | { kind: "translation"; request: TranslationFlowOptions }
  | {
      kind: "erase";
      request: {
        selection: AutoInpaintingChapterSelection[];
        postprocess?: InpaintingPostprocessOptions;
      };
    };

type Source = Pick<ChapterSnapshot, "id" | "workId"> &
  Partial<Pick<ChapterSnapshot, "pages">>;
export type TaskPageOrders = ReadonlyMap<string, readonly { id: string }[]>;
export type TaskChapter = JobScopeChapter & {
  pending?: boolean;
  selectedCount?: number;
  complete?: boolean;
};
export type QueuedModelTask = {
  id: string;
  source: Source;
  workTitle: string;
  chapters: TaskChapter[];
  task: ModelTask;
  provider?: string;
};

export function describeModelTask(
  task: ModelTask,
  { id, workId, pages }: Source,
  library: LibraryIndex,
  provider?: string,
  orders?: TaskPageOrders,
): QueuedModelTask | undefined {
  const work = library.works.find((item) => item.id === workId);
  const targets = task.request.selection;
  if (!work || !targets.length) return;
  const byId = new Map(work.chapters.map((chapter) => [chapter.id, chapter]));
  const chapters: TaskChapter[] = [];
  for (const target of targets) {
    const chapter = byId.get(target.chapterId);
    if (!chapter || chapter.workId !== workId) return;
    const base = {
      id: chapter.id,
      title: chapter.title,
      total: chapter.pageCount,
    };
    const order =
      orders?.get(chapter.id) ?? (chapter.id === id ? pages : undefined);
    if (!("pageIds" in target))
      chapters.push({ ...base, pending: target.mode === "pending" });
    else if (order)
      chapters.push(jobScopeChapter({ ...base, pages: order }, target.pageIds));
    else if (target.pageIds.length === chapter.pageCount) chapters.push(base);
    else chapters.push({ ...base, selectedCount: target.pageIds.length });
  }
  // Never keep an editor snapshot, images, credentials or a stale run closure.
  return {
    id: crypto.randomUUID(),
    source: { id, workId },
    workTitle: work.title,
    chapters,
    task: structuredClone(task),
    provider,
  };
}

export function taskStages({ task }: QueuedModelTask): PageWorkflowStage[] {
  if (task.kind === "workflow")
    return PAGE_WORKFLOW_STAGES.filter((stage) =>
      task.request.plan.stages.includes(stage),
    );
  if (task.kind === "erase") return ["erase"];
  return resolveTranslationCompletionOptions(task.request).eraseOriginal
    ? ["translate", "erase"]
    : ["translate"];
}

/** Preserve the original selection and earlier errors when only pages that
 * translated successfully proceed to erasure. */
export function mergeChapterPass(
  entry: QueuedModelTask,
  scope: JobPageScope,
  status: JobState["status"],
) {
  const final = scope.stages[0] === taskStages(entry).at(-1);
  const byId = new Map(scope.chapters.map((chapter) => [chapter.id, chapter]));
  return entry.chapters.map((chapter) => {
    const pass = byId.get(chapter.id);
    if (!pass) return chapter;
    const failed = [
      ...new Set([...(chapter.failed ?? []), ...(pass.failed ?? [])]),
    ];
    // The pending translation pass may be smaller than the later erase pass.
    // Show the known page numbers without claiming the entire scope is resolved.
    if (!final)
      return {
        ...chapter,
        pages: chapter.pending ? pass.pages : chapter.pages,
        failed,
      };
    const selection =
      chapter.pending || chapter.selectedCount !== undefined
        ? resolvedSelection(pass, failed)
        : chapter;
    return {
      ...selection,
      done: pass.done?.filter((page) => !failed.includes(page)),
      failed,
      complete: status === "completed",
    };
  });
}

function resolvedSelection(pass: JobScopeChapter, failed: number[]) {
  if (!pass.pages || !failed.length) return pass;
  return { ...pass, pages: [...new Set([...pass.pages, ...failed])] };
}

type QueueState = {
  waiting: QueuedModelTask[];
  current: QueuedModelTask | null;
  paused: boolean;
};
export type TaskQueueControls = QueueState & {
  busy: boolean;
  enqueue: (
    task: ModelTask,
    source: Source,
    orders?: TaskPageOrders,
  ) => boolean;
  startDirect?: (
    task: ModelTask,
    source: Source,
    run: () => void | Promise<unknown>,
    orders?: TaskPageOrders,
  ) => Promise<void>;
  workTitle?: (workId: string) => string | undefined;
  recordResult?: (event: JobEvent) => void;
  move: (id: string, offset: -1 | 1) => void;
  remove: (id: string) => void;
  togglePause: () => void;
};

export const ModelTaskQueueContext = createContext<TaskQueueControls | null>(
  null,
);

/** Shared remote page workflows may still run together on disjoint works. */
export function useWaitingQueue({ conflict = false, canShare = false } = {}) {
  const queue = useContext(ModelTaskQueueContext);
  if (!queue) return null;
  return queue.current ||
    queue.waiting.length ||
    conflict ||
    (queue.busy && !canShare)
    ? queue
    : null;
}

/** Session-local. Claim the head synchronously, before any async work starts.
 * A late render or a replayed React effect cannot run an item twice. */
export class ModelTaskQueue {
  private state: QueueState = { waiting: [], current: null, paused: false };
  private listeners = new Set<() => void>();
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<QueueState>) {
    this.state = { ...this.state, ...patch };
    if (!this.state.waiting.length) this.state.paused = false;
    for (const listener of this.listeners) listener();
  }
  add(
    entry: QueuedModelTask,
    index = this.state.waiting.length,
    paused = false,
  ) {
    const { waiting, current } = this.state;
    if (current === entry || waiting.includes(entry)) return;
    this.update({
      waiting: insertItemAt(waiting, entry, index),
      paused: waiting.length ? this.state.paused : paused,
    });
  }
  move = (id: string, offset: -1 | 1) => {
    const { waiting } = this.state;
    const from = waiting.findIndex((item) => item.id === id);
    const target = waiting[from + offset];
    if (from >= 0 && target)
      this.update({
        waiting: moveItemById(waiting, id, target.id, (item) => item.id),
      });
  };
  remove(id: string) {
    const { waiting } = this.state;
    const index = waiting.findIndex((item) => item.id === id);
    if (index < 0) return;
    const item = waiting[index];
    const { paused } = this.state;
    this.update({ waiting: waiting.filter((entry) => entry !== item) });
    return { item, index, paused };
  }
  togglePause = () => this.update({ paused: !this.state.paused });
  claim(entry: QueuedModelTask) {
    const { waiting, paused, current } = this.state;
    if (paused || current || waiting[0] !== entry) return false;
    this.update({ waiting: waiting.slice(1), current: entry });
    return true;
  }
  async track(
    entry: QueuedModelTask | undefined,
    run: () => void | Promise<unknown>,
  ) {
    if (!entry || this.state.current) {
      await run();
      return;
    }
    this.update({ current: entry });
    try {
      await run();
    } finally {
      this.finish(entry);
    }
  }
  recordResult = (event: JobEvent) => {
    const { current } = this.state;
    if (!current || !event.pageScope || !isTerminalJobStatus(event.status))
      return;
    const { task } = current;
    if (
      task.kind === "workflow" ||
      event.workflowProgress ||
      event.origin === "mcp" ||
      event.pageScope.workId !== current.source.workId
    )
      return;
    const stage = event.pageScope.stages[0];
    if (
      stage !== "erase" &&
      (stage !== "translate" || task.kind !== "translation")
    )
      return;
    const chapters = mergeChapterPass(current, event.pageScope, event.status);
    this.update({ current: { ...current, chapters } });
  };
  finish(entry: QueuedModelTask) {
    if (this.state.current?.id === entry.id) this.update({ current: null });
  }
}
