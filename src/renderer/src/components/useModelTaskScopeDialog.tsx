import React from "react";
import { createPortal } from "react-dom";
import {
  currentTaskScope,
  queuedScope,
  type ModelTaskScope,
} from "../hooks/modelTaskScope";
import type { StatusCenterFrame } from "../hooks/useStatusCenterTasks";
import type { TaskQueueControls } from "../hooks/modelTaskQueue";
import { ModelTaskQueueContext } from "../hooks/modelTaskQueue";
import { ModelTaskScopeDialog } from "./ModelTaskScopeDialog";

/** Key the open view by the queue entry, then the actual execution. Never
 * switch an open dialog to whatever happens to be next in the queue. */
type Controller = StatusCenterFrame["taskController"];

export function useModelTaskScopeDialog(controller: Controller) {
  const { selected } = controller;
  const queue = React.useContext(ModelTaskQueueContext);
  const [opened, open] = React.useState<ModelTaskScope | null>(null);
  const id = React.useId();
  const current = selected.operation
    ? undefined
    : currentTaskScope(selected.job, queue);
  // A review needs the top modal and keyboard focus as soon as it arrives.
  const scope =
    opened && !controller.reviewActive
      ? lookupOpenedScope(opened, current, queue, controller)
      : undefined;
  React.useEffect(() => {
    if (scope?.jobId && scope.jobId !== opened?.jobId) open(scope);
    else if (opened && !scope) open(null);
  }, [opened, scope]);
  return {
    current,
    hasQueue: Boolean(queue?.waiting.length),
    open,
    dialogId: scope ? id : undefined,
    dialog: scope
      ? createPortal(
          <div id={id}>
            <ModelTaskScopeDialog scope={scope} onClose={() => open(null)} />
          </div>,
          document.body,
        )
      : null,
  };
}

function lookupOpenedScope(
  opened: ModelTaskScope,
  current: ModelTaskScope | undefined,
  queue: TaskQueueControls | null,
  controller: Controller,
) {
  const waiting = queue?.waiting.find((item) => item.id === opened.id);
  if (waiting) return queuedScope(waiting);
  if (
    current?.id === opened.id &&
    (!opened.attempt || current.attempt === opened.attempt)
  )
    return current;
  const task = [...controller.tasks, ...controller.completed].find(
    (task) =>
      task.id === opened.jobId && task.job?.executionId === opened.attempt,
  );
  if (task?.job) return currentTaskScope(task.job, queue, opened);
  if (queue?.current?.id === opened.id)
    return queuedScope(queue.current, false);
}
