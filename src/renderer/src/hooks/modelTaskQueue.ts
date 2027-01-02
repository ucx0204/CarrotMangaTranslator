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

type Source = Pick<ChapterSnapshot, "id" | "workId">;
export type QueuedModelTask = {
  id: string;
  source: Source;
  workTitle: string;
  chapters: string[];
  pageCount?: number;
  task: ModelTask;
  provider?: string;
};

export function describeModelTask(
  task: ModelTask,
  { id, workId }: Source,
  library: LibraryIndex,
  provider?: string,
): QueuedModelTask | undefined {
  const work = library.works.find((item) => item.id === workId);
  const targets = task.request.selection;
  if (!work || !targets.length) return;
  const byId = new Map(work.chapters.map((chapter) => [chapter.id, chapter]));
  const chapters: string[] = [];
  let pageCount: number | undefined = 0;
  for (const target of targets) {
    const chapter = byId.get(target.chapterId);
    if (!chapter || chapter.workId !== workId) return;
    chapters.push(chapter.title);
    if (pageCount === undefined) continue;
    if ("pageIds" in target) pageCount += target.pageIds.length;
    else if (target.mode === "pending") pageCount = undefined;
    else pageCount += chapter.pageCount;
  }
  // Never keep an editor snapshot, images, credentials or a stale run closure.
  return {
    id: crypto.randomUUID(),
    source: { id, workId },
    workTitle: work.title,
    chapters,
    pageCount,
    task: structuredClone(task),
    provider,
  };
}

type QueueState = {
  waiting: QueuedModelTask[];
  current: QueuedModelTask | null;
  paused: boolean;
};
export type TaskQueueControls = QueueState & {
  busy: boolean;
  enqueue: (task: ModelTask, source: Source) => boolean;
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
  finish(entry: QueuedModelTask) {
    if (this.state.current === entry) this.update({ current: null });
  }
}
