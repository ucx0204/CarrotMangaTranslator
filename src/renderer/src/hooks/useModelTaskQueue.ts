import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { LibraryIndex } from "../../../shared/libraryTypes";
import { workflowTranslates } from "../../../shared/pageWorkflowStages";
import {
  describeModelTask,
  ModelTaskQueue,
  type QueuedModelTask,
  type TaskQueueControls,
} from "./modelTaskQueue";
import { requestStatusCenterOpen } from "../lib/statusCenterEvents";
import { toastNotificationPort as toast } from "../lib/notificationPort";
import type { TranslationActions } from "./translationActionTypes";
import type { InpaintingActions } from "./useInpaintingActions";
import type { TFunction } from "i18next";

export type QueueOptions = {
  busy: boolean;
  flowActive: { readonly current: boolean };
  library: LibraryIndex;
  provider?: string;
  translation: Pick<
    TranslationActions,
    "runPageWorkflow" | "pageWorkflowStartIssue" | "runTranslationFlow"
  >;
  erase: InpaintingActions["runInpaintingSelection"];
  pushStatus: (line: string, chapterId?: string) => void;
};

function targetAvailable(entry: QueuedModelTask, library: LibraryIndex) {
  const work = library.works.find((item) => item.id === entry.source.workId);
  const owned = new Set(work?.chapters.map((chapter) => chapter.id));
  return entry.task.request.selection.every((target) =>
    owned.has(target.chapterId),
  );
}

function usesTranslation({ task }: QueuedModelTask) {
  return (
    task.kind === "translation" ||
    (task.kind === "workflow" && workflowTranslates(task.request.plan))
  );
}

async function startTask(entry: QueuedModelTask, options: QueueOptions) {
  const { task, source } = entry;
  if (task.kind === "workflow")
    return options.translation.runPageWorkflow(task.request);
  if (task.kind === "translation")
    return options.translation.runTranslationFlow({
      ...task.request,
      queuedFrom: source,
    });
  return options.erase(
    task.request.selection,
    task.request.postprocess,
    source.workId,
  );
}

/** Use the same actions as the dialogs, including all post-processing passes.
 * Only the owner of a running action can cancel it. Queue edits apply to waiting rows. */
export function useModelTaskQueue(options: QueueOptions): TaskQueueControls {
  const { t } = useTranslation("components");
  const [queue] = useState(() => new ModelTaskQueue());
  const state = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const next = state.waiting[0];
  const blocked =
    options.busy ||
    Boolean(state.current || state.paused) ||
    (next?.task.kind === "workflow" &&
      Boolean(options.translation.pageWorkflowStartIssue(next.task.request)));
  useEffect(() => {
    if (!next || blocked || options.flowActive.current || !queue.claim(next))
      return;
    void executeQueuedTask(next, options, t).finally(() => queue.finish(next));
  }, [next, blocked, options, queue, t]);
  const { enqueue, remove, startDirect } = useQueueCommands(
    queue,
    options.library,
    options.provider,
  );
  const busy = options.busy;
  return useMemo(
    () => ({
      ...state,
      busy,
      enqueue,
      startDirect,
      recordResult: queue.recordResult,
      workTitle: (id: string) =>
        options.library.works.find((work) => work.id === id)?.title,
      remove,
      move: queue.move,
      togglePause: queue.togglePause,
    }),
    [busy, enqueue, remove, state, queue, startDirect, options.library],
  );
}

async function executeQueuedTask(
  entry: QueuedModelTask,
  options: QueueOptions,
  t: TFunction<"components">,
) {
  const chapterId = entry.task.request.selection[0].chapterId;
  const report = (reason: string) => {
    const message = `${entry.workTitle} · ${reason}`;
    options.pushStatus(message, chapterId);
    toast.warn(message);
  };
  try {
    if (!targetAvailable(entry, options.library))
      return report(t("modelQueue.missing"));
    if (usesTranslation(entry) && entry.provider !== options.provider)
      return report(t("modelQueue.providerChanged"));
    options.pushStatus(
      t("modelQueue.started", { work: entry.workTitle }),
      chapterId,
    );
    await startTask(entry, options);
  } catch (error) {
    report(
      error instanceof Error && error.message
        ? error.message
        : t("modelQueue.failed"),
    );
  }
}
function useQueueCommands(
  queue: ModelTaskQueue,
  library: LibraryIndex,
  provider?: string,
) {
  const { t } = useTranslation("components");
  const enqueue = useCallback<TaskQueueControls["enqueue"]>(
    (task, source, orders) => {
      const entry = describeModelTask(task, source, library, provider, orders);
      if (!entry) {
        toast.warn(t("modelQueue.missing"));
        return false;
      }
      queue.add(entry);
      toast.info(
        t("modelQueue.added", { position: queue.snapshot().waiting.length }),
        {
          action: {
            label: t("modelQueue.view"),
            onClick: requestStatusCenterOpen,
          },
        },
      );
      return true;
    },
    [queue, library, provider, t],
  );
  const remove = useCallback(
    (id: string) => {
      const removed = queue.remove(id);
      if (!removed) return;
      toast.info(t("modelQueue.removed", { work: removed.item.workTitle }), {
        action: {
          label: t("modelQueue.undo"),
          onClick: () => queue.add(removed.item, removed.index, removed.paused),
        },
      });
    },
    [queue, t],
  );

  const startDirect = useCallback<
    NonNullable<TaskQueueControls["startDirect"]>
  >(
    (task, source, run, orders) =>
      queue.track(
        describeModelTask(task, source, library, provider, orders),
        run,
      ),
    [queue, library, provider],
  );
  return { enqueue, remove, startDirect };
}
