import React from "react";
import {
  IconChevronDown,
  IconChevronUp,
  IconPlayerPause,
  IconPlayerPlay,
  IconX,
  IconListDetails,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  ModelTaskQueueContext,
  type QueuedModelTask,
} from "../hooks/modelTaskQueue";
import { queuedScope, type ModelTaskScope } from "../hooks/modelTaskScope";
import { taskScopeLabels } from "./modelTaskScopeLabels";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { OverflowTooltipText } from "./ui/OverflowTooltipText";
import styles from "./ModelTaskList.module.css";

type OpenScope = (scope: ModelTaskScope) => void;

export function RunningTaskTitle({
  scope,
  openScope,
}: {
  scope?: ModelTaskScope;
  openScope: OpenScope;
}) {
  const { t } = useTranslation("components");
  if (!scope) return null;
  const { range, action, done, total, label } = taskScopeLabels(t, scope);
  return (
    <div className={styles.running}>
      <div className={styles.details}>
        <span className={styles.line}>
          <span className={styles.live}>{t("modelQueue.running")}</span>
          <OverflowTooltipText
            className={styles.title}
            content={scope.workTitle || action}
          >
            {scope.workTitle || action}
          </OverflowTooltipText>
        </span>
        <span className={styles.line}>
          <OverflowTooltipText className={styles.subtitle} content={range}>
            {range}
          </OverflowTooltipText>
          {total !== undefined && (
            <span className={styles.completed}>
              {t("taskScope.doneCount", { count: done })}
            </span>
          )}
        </span>
      </div>
      <Button
        size="sm"
        aria-haspopup="dialog"
        aria-label={t("taskScope.openFor", { task: label })}
        onClick={() => openScope(scope)}
        iconLeft={<IconListDetails size={15} />}
      >
        {t("taskScope.open")}
      </Button>
    </div>
  );
}

export function ModelTaskList({
  fallbackId,
  openScope,
}: {
  fallbackId: string;
  openScope: OpenScope;
}) {
  const { t } = useTranslation("components");
  const queue = React.useContext(ModelTaskQueueContext);
  const listId = React.useId();
  const headingId = React.useId();
  const { list, focus } = useQueueFocus(queue?.waiting, fallbackId);
  const [message, setMessage] = React.useState("");
  if (!queue?.waiting.length) return null;
  const { paused, waiting } = queue;
  const count = waiting.length;
  const move = (entry: QueuedModelTask, index: number, offset: -1 | 1) => {
    const next = index + offset;
    focus.current = { index: next, action: offset < 0 ? "up" : "down" };
    setMessage(
      t("modelQueue.moved", { work: entry.workTitle, position: next + 1 }),
    );
    queue.move(entry.id, offset);
  };
  const remove = (entry: QueuedModelTask, index: number) => {
    focus.current = { index: Math.min(index, count - 2), action: "remove" };
    queue.remove(entry.id);
  };
  return (
    <section className={styles.queue} aria-labelledby={headingId}>
      <div className={styles.heading}>
        <h3 id={headingId}>
          {t("modelQueue.title")} <span>{count}</span>
          {paused && <span> · {t("modelQueue.paused")}</span>}
        </h3>
        <Button
          variant="ghost"
          size="sm"
          aria-controls={listId}
          title={t(paused ? "modelQueue.resumeHint" : "modelQueue.pauseHint")}
          iconLeft={
            paused ? (
              <IconPlayerPlay size={14} />
            ) : (
              <IconPlayerPause size={14} />
            )
          }
          onClick={queue.togglePause}
        >
          {t(paused ? "modelQueue.resume" : "modelQueue.pause")}
        </Button>
      </div>
      <span className="visually-hidden" role="status">
        {message}
      </span>
      <ol className={styles.list} id={listId} ref={list}>
        {waiting.map((entry, index) => (
          <QueuedTaskRow
            key={entry.id}
            entry={entry}
            openScope={openScope}
            index={index}
            count={count}
            next={index === 0 && !paused}
            move={move}
            remove={remove}
          />
        ))}
      </ol>
    </section>
  );
}

function useQueueFocus(
  waiting: QueuedModelTask[] | undefined,
  fallbackId: string,
) {
  const list = React.useRef<HTMLOListElement>(null);
  const focus = React.useRef<{ index: number; action: string } | null>(null);
  React.useLayoutEffect(() => {
    const target = focus.current;
    if (!target) return;
    focus.current = null;
    const row = list.current?.children[target.index];
    const button =
      row?.querySelector<HTMLButtonElement>(
        `[data-action="${target.action}"]:enabled`,
      ) ?? row?.querySelector<HTMLButtonElement>("button[data-action]:enabled");
    (button ?? document.getElementById(fallbackId))?.focus({
      preventScroll: true,
    });
    row?.scrollIntoView?.({ block: "nearest" });
  }, [waiting, fallbackId]);
  return { list, focus };
}

function QueuedTaskRow({
  entry,
  openScope,
  index,
  count,
  next,
  move,
  remove,
}: {
  entry: QueuedModelTask;
  openScope: OpenScope;
  index: number;
  count: number;
  next: boolean;
  move: (entry: QueuedModelTask, index: number, offset: -1 | 1) => void;
  remove: (entry: QueuedModelTask, index: number) => void;
}) {
  const { t } = useTranslation("components");
  const scope = React.useMemo(() => queuedScope(entry), [entry]);
  const { range, action, label } = taskScopeLabels(t, scope);
  return (
    <li className={styles.item} data-next={next}>
      <span className={styles.position}>
        {next ? t("modelQueue.next") : index + 1}
      </span>
      <Button
        variant="bare"
        type="button"
        className={styles.inspect}
        aria-label={t("taskScope.openFor", { task: label })}
        aria-haspopup="dialog"
        onClick={() => openScope(scope)}
        title={t("taskScope.open")}
      >
        <span className={styles.details}>
          <span className={styles.title}>{entry.workTitle}</span>
          <span className={styles.line}>
            <span className={styles.subtitle}>{range}</span>
            <span className={styles.kind}>{action}</span>
          </span>
        </span>
        <IconListDetails size={16} aria-hidden="true" />
      </Button>
      <div className={styles.actions} role="group" aria-label={label}>
        <IconButton
          label={t("modelQueue.up")}
          data-action="up"
          size="sm"
          disabled={!index}
          onClick={() => move(entry, index, -1)}
        >
          <IconChevronUp size={16} />
        </IconButton>
        <IconButton
          label={t("modelQueue.down")}
          data-action="down"
          size="sm"
          disabled={index === count - 1}
          onClick={() => move(entry, index, 1)}
        >
          <IconChevronDown size={16} />
        </IconButton>
        <IconButton
          label={t("modelQueue.remove")}
          data-action="remove"
          size="sm"
          onClick={() => remove(entry, index)}
        >
          <IconX size={15} />
        </IconButton>
      </div>
    </li>
  );
}
