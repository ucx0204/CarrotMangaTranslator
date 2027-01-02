import React from "react";
import { useTranslation } from "react-i18next";
import type {
  ChapterSnapshot,
  LibraryIndex,
} from "../../../shared/libraryTypes";
import {
  autoErasePageHint,
  type InpaintingPostprocessOptions,
} from "../../../shared/inpaintingTypes";
import { readAutoInpaintingPageSummaries } from "../hooks/translationChapterSelections";
import {
  resolveAutoInpaintingTargets,
  type ErasePageSummary,
  buildAutoInpaintingSelection,
  createScopedAutoInpaintingSelection,
  type AutoInpaintingChapterSelection,
  type AutoInpaintingEntryScope,
} from "../lib/autoInpaintingSelection";
import { PageSelectionPicker } from "./BinaryChapterPagePicker";
import { ModalActionButtons } from "./ui/ModalActionBar";
import {
  PagePickerModalCheckbox,
  PagePickerModalShell,
} from "./PagePickerModalShell";
import { handoffActiveModalToWorkCenter } from "../lib/modalWorkCenterHandoff";
import {
  useWaitingQueue,
  ModelTaskQueueContext,
  type TaskPageOrders,
} from "../hooks/modelTaskQueue";

export type AutoInpaintingOptionsModalProps = {
  aiUnavailable?: boolean;
  chapter: ChapterSnapshot;
  currentPageId: string;
  showThumbnails?: boolean;
  initialScope: AutoInpaintingEntryScope;
  library: LibraryIndex;
  onStart: (
    selection: AutoInpaintingChapterSelection[],
    postprocess?: InpaintingPostprocessOptions,
  ) => void | Promise<void>;
  onClose: () => void;
};

export function AutoInpaintingOptionsModal(
  props: AutoInpaintingOptionsModalProps,
): React.JSX.Element {
  const {
    aiUnavailable = false,
    chapter,
    currentPageId,
    showThumbnails,
    initialScope,
    onClose,
  } = props;
  const { t } = useTranslation("components");
  const [includeBubbleLayout, setIncludeBubbleLayout] = React.useState(true);
  const state = useAutoInpaintingModalState(props, includeBubbleLayout);
  const disabled = aiUnavailable || state.runSelection.length === 0;
  const pickingPages = initialScope === "select";
  const status = (
    <EraseOptionsStatus
      problem={state.problem}
      enabled={includeBubbleLayout}
      onToggle={() => setIncludeBubbleLayout((enabled) => !enabled)}
    />
  );
  const { queue, handleStart } = useStartErasure(
    props,
    state.runSelection,
    state.orders,
    includeBubbleLayout,
    disabled,
  );
  return (
    <PagePickerModalShell
      title={t("autoInpaintingOptions.title")}
      size={pickingPages ? "lg" : "md"}
      fillHeight={pickingPages}
      footerLeading={pickingPages ? status : undefined}
      onClose={onClose}
      cardClassName={
        pickingPages
          ? "auto-inpainting-options-modal page-picker-fill-modal"
          : undefined
      }
      bodyClassName={
        pickingPages
          ? "auto-inpainting-options-modal-body page-picker-fill-modal-body"
          : undefined
      }
      footerActions={
        <ModalActionButtons
          cancel={{ label: t("common.cancel"), onClick: onClose }}
          confirm={{
            label: queue
              ? t("modelQueue.add")
              : t("autoInpaintingOptions.start"),
            onClick: handleStart,
            disabled,
          }}
        />
      }
    >
      {(!state.problem || pickingPages) && (
        <AutoInpaintingScopeBody
          chapter={chapter}
          currentPageId={currentPageId}
          showThumbnails={showThumbnails}
          initialScope={initialScope}
          selection={state.selection}
          work={state.work}
          onSelectionChange={state.setSelection}
        />
      )}
      {!pickingPages && status}
    </PagePickerModalShell>
  );
}

function useAutoInpaintingModalState(
  {
    chapter,
    currentPageId,
    initialScope,
    library,
  }: Pick<
    AutoInpaintingOptionsModalProps,
    "chapter" | "currentPageId" | "initialScope" | "library"
  >,
  includeBubbleLayout: boolean,
) {
  const work = React.useMemo(
    () => library.works.find((item) => item.id === chapter.workId) ?? null,
    [chapter.workId, library.works],
  );
  const [selection, setSelection] = React.useState(() =>
    createScopedAutoInpaintingSelection(
      chapter.id,
      currentPageId,
      initialScope,
    ),
  );
  const chapterOrder = React.useMemo(
    () => work?.chapterOrder ?? [chapter.id],
    [chapter.id, work],
  );
  const selected = React.useMemo(
    () => buildAutoInpaintingSelection(chapterOrder, selection),
    [chapterOrder, selection],
  );
  const targets = useAutoEraseTargets(chapter, selected, includeBubbleLayout);
  return { ...targets, selection, setSelection, work };
}

function useAutoEraseTargets(
  chapter: ChapterSnapshot,
  selected: AutoInpaintingChapterSelection[],
  includeBubbleLayout: boolean,
) {
  const [others, setOthers] = React.useState<
    ReadonlyMap<string, readonly ErasePageSummary[]>
  >(new Map());
  const [failed, setFailed] =
    React.useState<AutoInpaintingChapterSelection[]>();
  React.useEffect(() => {
    let active = true;
    const load = async () => {
      const next = new Map(others);
      for (const { chapterId } of selected) {
        if (chapterId === chapter.id || next.has(chapterId)) continue;
        const pages = await readAutoInpaintingPageSummaries(
          chapter.workId,
          chapterId,
        );
        if (!active) return;
        next.set(chapterId, pages);
      }
      if (next.size !== others.size) setOthers(next);
    };
    void load().catch((error: unknown) => {
      if (!active) return;
      console.error("Automatic erase page check failed", error);
      setFailed(selected);
    });
    return () => {
      active = false;
    };
  }, [chapter.id, chapter.workId, others, selected]);
  const pages = React.useMemo(
    () =>
      new Map(others).set(
        chapter.id,
        chapter.pages.map((page) => ({
          id: page.id,
          autoErase: autoErasePageHint(page),
        })),
      ),
    [chapter.id, chapter.pages, others],
  );
  if (failed === selected)
    return { runSelection: [], problem: "checkFailed" as const, orders: pages };
  return {
    ...resolveAutoInpaintingTargets(selected, pages, includeBubbleLayout),
    orders: pages,
  };
}

type AutoInpaintingScopeBodyProps = {
  chapter: ChapterSnapshot;
  currentPageId: string;
  showThumbnails?: boolean;
  initialScope: AutoInpaintingEntryScope;
  selection: ReturnType<typeof createScopedAutoInpaintingSelection>;
  work: LibraryIndex["works"][number] | null;
  onSelectionChange: React.Dispatch<
    React.SetStateAction<ReturnType<typeof createScopedAutoInpaintingSelection>>
  >;
};

function AutoInpaintingScopeBody({
  chapter,
  currentPageId,
  showThumbnails,
  initialScope,
  selection,
  work,
  onSelectionChange,
}: AutoInpaintingScopeBodyProps): React.JSX.Element {
  const { t } = useTranslation("components");
  if (initialScope === "select" && work) {
    return (
      <PageSelectionPicker
        work={work}
        currentChapter={chapter}
        currentPageId={currentPageId}
        showThumbnails={showThumbnails}
        selection={selection}
        onChange={onSelectionChange}
        copy={{
          currentChapter: t("autoInpaintingOptions.currentChapter"),
          chapterSummary: (count) =>
            t("autoInpaintingOptions.chapterSummary", { count }),
          noSelectedPages: t("autoInpaintingOptions.noSelectedPages"),
          selectionSummary: (chapterCount, pageCount) =>
            t("autoInpaintingOptions.selectionSummary", {
              chapterCount,
              pageCount,
            }),
        }}
      />
    );
  }
  if (initialScope === "select") {
    return (
      <p className="translate-options-hint">
        {t("autoInpaintingOptions.workUnavailable")}
      </p>
    );
  }
  return (
    <p className="auto-inpainting-scope-summary">
      {initialScope === "current"
        ? t("autoInpaintingOptions.currentPageSummary")
        : t("autoInpaintingOptions.allPagesSummary", {
            count: chapter.pages.length,
          })}
    </p>
  );
}

function EraseOptionsStatus({
  problem,
  enabled,
  onToggle,
}: {
  problem: ReturnType<typeof useAutoEraseTargets>["problem"];
  enabled: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  if (problem && problem !== "workflow")
    return (
      <p className="translate-options-hint" role="status">
        {t(`autoInpaintingOptions.${problem}`)}
      </p>
    );
  return (
    <>
      {problem && (
        <p className="translate-options-hint" role="status">
          {t("autoInpaintingOptions.workflow")}
        </p>
      )}
      <PagePickerModalCheckbox
        variant="switch"
        className="auto-inpainting-postprocess-toggle"
        checked={enabled}
        label={
          <>
            <strong>{t("autoInpaintingOptions.bubbleLayout")}</strong>
          </>
        }
        onCheckedChange={onToggle}
      />
    </>
  );
}

function resolvePostprocess(
  includeBubbleLayout: boolean,
): InpaintingPostprocessOptions {
  return includeBubbleLayout
    ? {
        bubbleLayout: {
          enabled: true,
          policy: "balanced",
        },
      }
    : {
        bubbleLayout: {
          enabled: false,
          policy: "balanced",
        },
      };
}

function useStartErasure(
  { chapter, onStart, onClose }: AutoInpaintingOptionsModalProps,
  selection: AutoInpaintingChapterSelection[],
  orders: TaskPageOrders,
  includeBubbleLayout: boolean,
  disabled: boolean,
) {
  const queue = useWaitingQueue();
  const startDirect = React.useContext(ModelTaskQueueContext)?.startDirect;
  const starting = React.useRef(false);
  const handleStart = (): void => {
    if (disabled || starting.current) return;
    const postprocess = resolvePostprocess(includeBubbleLayout);
    const task = {
      kind: "erase" as const,
      request: { selection, postprocess },
    };
    if (queue && !queue.enqueue(task, chapter, orders)) return;
    starting.current = true;
    handoffActiveModalToWorkCenter();
    if (!queue) {
      const run = () => onStart(selection, postprocess);
      if (startDirect) void startDirect(task, chapter, run, orders);
      else void run();
    }
    onClose();
  };

  return { queue, handleStart };
}
