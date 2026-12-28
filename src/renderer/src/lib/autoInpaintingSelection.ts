import {
  buildExportSelection,
  type ExportSelectionMap,
} from "./exportSelection";
import type { AutoInpaintingChapterSelection as SharedAutoInpaintingChapterSelection } from "../../../shared/inpaintingTypes";
import type { ChapterPageMetadata } from "../../../shared/libraryTypes";

export type AutoInpaintingChapterSelection =
  SharedAutoInpaintingChapterSelection;

export type AutoInpaintingSelectionMap = ExportSelectionMap;

export type AutoInpaintingEntryScope = "current" | "all" | "select";

function createDefaultAutoInpaintingSelection(
  chapterId: string,
  currentPageId: string,
): AutoInpaintingSelectionMap {
  return new Map([
    [chapterId, { kind: "pages", pageIds: new Set([currentPageId]) }],
  ]);
}

export function createScopedAutoInpaintingSelection(
  chapterId: string,
  currentPageId: string,
  scope: AutoInpaintingEntryScope,
): AutoInpaintingSelectionMap {
  if (scope === "all") {
    return new Map([[chapterId, { kind: "all" }]]);
  }
  return createDefaultAutoInpaintingSelection(chapterId, currentPageId);
}

export function buildAutoInpaintingSelection(
  chapterOrder: string[],
  selection: AutoInpaintingSelectionMap,
): AutoInpaintingChapterSelection[] {
  return buildExportSelection(chapterOrder, selection);
}

export type ErasePageSummary = Pick<ChapterPageMetadata, "id" | "autoErase">;

export function resolveAutoInpaintingTargets(
  selected: AutoInpaintingChapterSelection[],
  pagesByChapter: ReadonlyMap<string, readonly ErasePageSummary[]>,
  includeBubbleLayout: boolean,
) {
  const expectedWorkflow = includeBubbleLayout
    ? "bubble-layout"
    : "erase-original";
  const runSelection: AutoInpaintingChapterSelection[] = [];
  const skipped = new Set<ErasePageSummary["autoErase"]>();
  for (const target of selected) {
    const pages = pagesByChapter.get(target.chapterId);
    if (!pages) return { runSelection: [], problem: "checking" as const };
    const chapter = selectErasablePages(
      target,
      pages,
      expectedWorkflow,
      skipped,
    );
    if (chapter) runSelection.push(chapter);
  }
  if (!selected.length || runSelection.length)
    return { runSelection, problem: undefined };
  if (skipped.has("bubble-layout") || skipped.has("erase-original"))
    return { runSelection, problem: "workflow" as const };
  const problem = skipped.has("excluded")
    ? ("allExcluded" as const)
    : ("noText" as const);
  return { runSelection, problem };
}

function selectErasablePages(
  target: AutoInpaintingChapterSelection,
  pages: readonly ErasePageSummary[],
  workflow: "bubble-layout" | "erase-original",
  skipped: Set<ErasePageSummary["autoErase"]>,
): AutoInpaintingChapterSelection | null {
  const ids = target.mode === "page-set" ? new Set(target.pageIds) : undefined;
  const eligible: string[] = [];
  for (const { id, autoErase } of pages) {
    if (ids && !ids.has(id)) continue;
    // An older bridge may not provide a hint. Main validates unknown pages.
    if (!autoErase || autoErase === "ready" || autoErase === workflow)
      eligible.push(id);
    else skipped.add(autoErase);
  }
  if (!eligible.length) return null;
  if (eligible.length === (ids?.size ?? pages.length)) return target;
  return { chapterId: target.chapterId, mode: "page-set", pageIds: eligible };
}
