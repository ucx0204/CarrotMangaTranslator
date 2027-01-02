import React from "react";
import {
  IconChevronDown,
  IconChevronUp,
  IconPlayerPause,
  IconPlayerPlay,
  IconX,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  ModelTaskQueueContext,
  type QueuedModelTask,
} from "../hooks/modelTaskQueue";
import type { PageWorkflowStage } from "../../../shared/pageWorkflowStages";
import { Button } from "./ui/Button";
import { FloatingControlTooltip } from "./ui/FloatingControlTooltip";
import { IconButton } from "./ui/IconButton";
import { OverflowTooltipText } from "./ui/OverflowTooltipText";
import styles from "./ModelTaskList.module.css";

export function RunningTaskTitle() {
  const { t } = useTranslation("components");
  const entry = React.useContext(ModelTaskQueueContext)?.current;
  if (!entry) return null;
  return (
    <div className={styles.running}>
      <span>{t("modelQueue.running")}</span>
      <OverflowTooltipText className={styles.title} content={entry.workTitle}>
        {entry.workTitle}
      </OverflowTooltipText>
    </div>
  );
}

export function ModelTaskList({ fallbackId }: { fallbackId: string }) {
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
    if (next < 0 || next >= count) return;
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
      ) ?? row?.querySelector<HTMLButtonElement>("button:enabled");
    (button ?? document.getElementById(fallbackId))?.focus({
      preventScroll: true,
    });
    row?.scrollIntoView?.({ block: "nearest" });
  }, [waiting, fallbackId]);
  return { list, focus };
}

function QueuedTaskRow({
  entry,
  index,
  count,
  next,
  move,
  remove,
}: {
  entry: QueuedModelTask;
  index: number;
  count: number;
  next: boolean;
  move: (entry: QueuedModelTask, index: number, offset: -1 | 1) => void;
  remove: (entry: QueuedModelTask, index: number) => void;
}) {
  const { t } = useTranslation("components");
  const { scope, label, detail } = useQueueDescription(entry);
  return (
    <li className={styles.item} data-next={next}>
      <span className={styles.position}>
        {next ? t("modelQueue.next") : index + 1}
      </span>
      <div className={styles.details}>
        <OverflowTooltipText className={styles.title} content={entry.workTitle}>
          {entry.workTitle}
        </OverflowTooltipText>
        <FloatingControlTooltip asChild content={detail}>
          <span className={styles.subtitle}>{scope}</span>
        </FloatingControlTooltip>
      </div>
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

function useQueueDescription(entry: QueuedModelTask) {
  const { t } = useTranslation("components");
  const { task } = entry;
  const chapter =
    entry.chapters.length === 1
      ? entry.chapters[0]
      : t("modelQueue.chapters", {
          title: entry.chapters[0],
          more: entry.chapters.length - 1,
        });
  const stages: PageWorkflowStage[] =
    task.kind === "workflow"
      ? task.request.plan.stages
      : [task.kind === "erase" ? "erase" : "translate"];
  const steps = stages.map((stage) =>
    t(`pageList.timing.workflow.stages.${stage}` as const),
  );
  const action =
    steps.length === 1
      ? steps[0]
      : t(
          stages.includes("sfx")
            ? "modelQueue.withEffects"
            : "runPanel.pageActions",
        );
  const pages =
    entry.pageCount === undefined
      ? ""
      : t("modelQueue.pages", { count: entry.pageCount });
  const scope = [chapter, action, pages].filter(Boolean).join(" · ");
  const detail = [
    entry.chapters.length > 5 ? chapter : entry.chapters.join(", "),
    pages,
    steps.join(" → "),
  ]
    .filter(Boolean)
    .join(" · ");
  const label = `${entry.workTitle} · ${detail}`;
  return { scope, label, detail };
}
