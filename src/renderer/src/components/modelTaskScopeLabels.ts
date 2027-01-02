import type { TFunction } from "i18next";
import {
  compactChapterRange,
  countScopePages,
  pageRanges,
  scopeTotals,
  type ModelTaskScope,
} from "../hooks/modelTaskScope";
import type { TaskChapter } from "../hooks/modelTaskQueue";

type T = TFunction<"components">;

export function workflowEffectSummary(
  t: T,
  effects: {
    lettering?: "off" | "codex" | "ideogram";
    reviewBeforeGeneration?: boolean;
  },
) {
  if (!effects.lettering || effects.lettering === "off")
    return t("pageWorkflowEffects.letteringOff");
  return [
    effects.lettering === "codex" ? "Codex" : "Ideogram",
    t(
      effects.reviewBeforeGeneration === false
        ? "pageWorkflowEffects.automatic"
        : "pageWorkflowEffects.reviewed",
    ),
  ].join(" · ");
}

export function pageRangeLabel(t: T, pages: readonly number[]) {
  if (pages.length === 1) return t("taskScope.onePage", { page: pages[0] });
  return t("taskScope.range", { pages: pageRanges(pages) });
}

export function taskChapterLabel(t: T, chapter: TaskChapter, detailed = false) {
  if (chapter.pending) return t("taskScope.pending");
  if (chapter.selectedCount !== undefined)
    return t("modelQueue.pages", { count: chapter.selectedCount });
  const count = countScopePages(chapter);
  if (chapter.pages && count !== chapter.total)
    return count
      ? pageRangeLabel(t, chapter.pages)
      : t("modelQueue.pages", { count: 0 });
  if (!detailed || !count)
    return t("modelQueue.pages", { count: chapter.total });
  return count === 1
    ? t("taskScope.onePage", { page: 1 })
    : t("taskScope.range", { pages: "1–" + count });
}

export function taskScopeLabels(t: T, scope: ModelTaskScope) {
  const { chapters, stages } = scope;
  const { total, done } = scopeTotals(scope);
  const chapter =
    compactChapterRange(chapters) ??
    t("modelQueue.chapters", {
      title: chapters[0].title,
      more: chapters.length - 1,
    });
  const pages =
    chapters.length === 1
      ? taskChapterLabel(t, chapters[0])
      : total === undefined
        ? t("taskScope.pending")
        : t("modelQueue.pages", { count: total });
  const steps = stages.map((id) => t(`pageList.timing.workflow.stages.${id}`));
  const action =
    steps.length === 1
      ? steps[0]
      : t(
          stages.includes("sfx")
            ? "modelQueue.withEffects"
            : "runPanel.pageActions",
        );
  const range = [chapter, pages].join(" · ");
  const label = [scope.workTitle, range, action].filter(Boolean).join(" · ");
  return { range, steps, action, label, done, total };
}
