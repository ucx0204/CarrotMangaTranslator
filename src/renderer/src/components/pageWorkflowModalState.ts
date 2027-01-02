import {
  pageWorkflowNeedsExclusiveModel,
  preflightPageWorkflow,
} from "../../../shared/pageWorkflowPolicy";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCodexConnection } from "../hooks/useCodexConnection";
import { useWaitingQueue } from "../hooks/modelTaskQueue";
import type { TranslationOptionsModalProps } from "./translationOptionsModalTypes";
import {
  initialPageWorkflowPlan,
  workflowSoundEffectOptions,
} from "../../../shared/pageWorkflowSettings";
import {
  PageWorkflowPlanSchema,
  type PageWorkflowPreflight,
  type PageWorkflowRequest,
} from "../../../shared/pageWorkflowTypes";
import { createEmptyConditionalBatchSnapshot } from "../../../shared/conditionalBatchRules";
import { pageWorkflowGateway } from "../api/pageWorkflowGateway";
import { libraryGateway } from "../api/libraryGateway";
import { conditionalBatchGateway } from "../api/conditionalBatchGateway";
import {
  resolveSelectedPageIds,
  type BinaryPageSelectionMap,
} from "../lib/pageSelection";

export function usePageWorkflowModalState(props: TranslationOptionsModalProps) {
  const work =
    props.library.works.find((entry) => entry.id === props.chapter.workId) ??
    null;
  const [plan, setPlan] = useState(() =>
    initialPageWorkflowPlan(props.uiSettings),
  );
  const [selection, setSelection] = useState<BinaryPageSelectionMap>(
    () =>
      new Map(
        (props.initialScope === "work-all" && work
          ? work.chapters
          : [props.chapter]
        ).map((chapter) => [chapter.id, { kind: "all" as const }]),
      ),
  );
  const [selectionResetKey, setSelectionResetKey] = useState(0);
  const loadSelection = (next: BinaryPageSelectionMap): void => {
    setSelection(next);
    setSelectionResetKey((key) => key + 1);
  };
  const [rules, setRules] = useState(createEmptyConditionalBatchSnapshot);
  const [resume, setResumeRequest] = useState<PageWorkflowRequest | null>(null);
  const resumeLoadVersion = useRef(0);
  const setResume = (next: PageWorkflowRequest | null) => {
    resumeLoadVersion.current++;
    setResumeRequest(next);
  };
  const state = useWorkflowPreflight(props, plan, selection, resume);
  const { setError } = state;
  const { startIssue, queue } = useWorkflowStartIssue(props, plan, state);
  const resumeIds = useMemo(
    () => [
      ...new Set(
        props.chapter.pages.flatMap((page) =>
          page.pageWorkflow ? [page.pageWorkflow.runId] : [],
        ),
      ),
    ],
    [props.chapter],
  );
  useEffect(() => {
    let active = true;
    conditionalBatchGateway.listConditionalBatchSchemes().then(
      (value) => {
        if (active) setRules(value);
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [setError]);
  return {
    work,
    soundEffects: workflowSoundEffectOptions(props.uiSettings),
    plan,
    setPlan,
    selection,
    setSelection,
    loadSelection,
    selectionResetKey,
    rules,
    ...state,
    startIssue,
    queue,
    resume,
    setResume,
    resumeIds,
    resumeLoadVersion,
  };
}

function useWorkflowStartIssue(
  props: TranslationOptionsModalProps,
  plan: PageWorkflowRequest["plan"],
  state: ReturnType<typeof useWorkflowPreflight>,
) {
  const needsTranslation = state.preflight?.counts.some(
    ({ stage, process }) =>
      process > 0 &&
      (stage === "sfx" ||
        (plan.stages.includes("translate") &&
          (stage === "translate" || stage === "ocr" || stage === "detect"))),
  );
  const { translationIssue } = useCodexConnection(
    Boolean(
      needsTranslation && props.settings?.modelProvider === "openai-codex",
    ),
    props.settings,
  );
  const conflict = state.request
    ? props.pageWorkflowStartIssue?.(state.request)
    : null;
  const canShare =
    Boolean(props.pageWorkflowStartIssue) &&
    !pageWorkflowNeedsExclusiveModel({ plan }, props.settings);
  const queue = useWaitingQueue({ conflict: Boolean(conflict), canShare });
  return {
    queue,
    startIssue: state.request
      ? queue
        ? translationIssue
        : (conflict ?? translationIssue)
      : null,
  };
}

function useWorkflowPreflight(
  props: TranslationOptionsModalProps,
  plan: PageWorkflowRequest["plan"],
  selection: BinaryPageSelectionMap,
  resume: PageWorkflowRequest | null,
) {
  const [request, setRequest] = useState<PageWorkflowRequest | null>(null);
  const [preflight, setPreflight] = useState<PageWorkflowPreflight | null>(
    null,
  );
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setRequest(null);
    const prepare = async () => {
      const parsed = PageWorkflowPlanSchema.safeParse(plan);
      if (!parsed.success)
        throw new Error(
          parsed.error.issues.map((issue) => issue.message).join("\n"),
        );
      const checked = parsed.data;
      const liveChapters: Array<TranslationOptionsModalProps["chapter"]> = [];
      const targets = await Promise.all(
        [...selection].map(async ([chapterId, selected]) => {
          const chapter =
            chapterId === props.chapter.id
              ? props.chapter
              : await libraryGateway.openChapter(chapterId);
          liveChapters.push(chapter);
          return {
            chapterId,
            pageIds: [...resolveSelectedPageIds(selected, chapter.pages)],
          };
        }),
      );
      const next = resume ?? {
        plan: checked,
        selection: targets.filter((target) => target.pageIds.length > 0),
      };
      if (!next.selection.length) throw new Error("대상 페이지를 선택하세요.");
      const result = await pageWorkflowGateway.preflightPageWorkflow(next);
      if (active) {
        setError("");
        setRequest(next);
        const local = preflightPageWorkflow(next, liveChapters);
        setPreflight({
          ...result,
          ...local,
          issues: [
            ...local.issues,
            ...result.issues.filter((issue) => !issue.pageId),
          ],
        });
      }
    };
    prepare().catch((error: unknown) => {
      if (active) {
        setPreflight(null);
        setError(error instanceof Error ? error.message : String(error));
      }
    });
    return () => {
      active = false;
    };
  }, [plan, selection, resume, props.chapter]);
  return { request, preflight, error, setError };
}
