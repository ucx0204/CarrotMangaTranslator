import type { TFunction } from "i18next";
import type {
  LibraryChapterSummary,
  LibraryIndex,
} from "../../../shared/libraryTypes";
import type {
  LinkedWorkspaceStatus,
  OrganizeLinkedResultsRequest,
} from "../../../shared/linkedWorkspaceTypes";
import {
  buildOrganizeLinkedResultsCommand,
  buildOpenPreviousLinkedResultsCommand,
  buildViewLinkedResultsCommand,
  canOrganizeLinkedResults,
  getLinkedResultIssue,
  type LinkedResultIssue,
} from "./linkedResultsCommands";

/** Result folders of every library chapter, acted on at the clicked scope. */
export type LibraryResultActions = {
  statuses: ReadonlyMap<string, LinkedWorkspaceStatus>;
  isOrganizing: (target?: OrganizeLinkedResultsRequest) => boolean;
  viewResults: (chapterId?: string) => Promise<void>;
  openPreviousFolder: (chapterId?: string) => Promise<void>;
  organize: (target?: OrganizeLinkedResultsRequest) => Promise<void>;
};

type MenuItem = { label: string; run: () => void; disabled?: boolean };

/** Issue shown in a chapter row; a local scoped run reads as moving at once. */
export function resolveChapterResultIssue(
  results: LibraryResultActions | undefined,
  workId: string,
  chapterId: string,
): LinkedResultIssue | null {
  if (!results) return null;
  if (
    canOrganizeLinkedResults(results.statuses.get(chapterId)) &&
    results.isOrganizing({ workId, chapterId })
  )
    return "moving";
  return getLinkedResultIssue(results.statuses.get(chapterId));
}

export function countWorkResultProblems(
  results: LibraryResultActions | undefined,
  work: LibraryIndex["works"][number],
): number {
  return work.chapters.filter((chapter) => {
    const issue = resolveChapterResultIssue(results, work.id, chapter.id);
    return issue === "moveFailed" || issue === "syncFailed";
  }).length;
}

/** Viewing leads the chapter menu; the rare repair sits before delete. */
export type ChapterResultMenu = {
  readResults: () => LibraryResultActions | undefined;
  connected: boolean;
  hasPrevious: boolean;
  managed: boolean;
  issue: LinkedResultIssue | null;
};

export function buildChapterResultMenuItems(
  { readResults, connected, hasPrevious, managed, issue }: ChapterResultMenu,
  workId: string,
  chapter: LibraryChapterSummary,
  t: TFunction<"components">,
): { leading: MenuItem[]; repair: MenuItem[] } {
  if (!connected) return { leading: [], repair: [] };
  const view = buildViewLinkedResultsCommand(
    chapter.id,
    (chapterId) => void readResults()?.viewResults(chapterId),
    t,
    true,
  );
  const leading: MenuItem[] = [{ label: view.label, run: view.run }];
  if (hasPrevious) {
    const previous = buildOpenPreviousLinkedResultsCommand(
      chapter.id,
      (chapterId) => void readResults()?.openPreviousFolder(chapterId),
      t,
      true,
    );
    leading.push({ label: previous.label, run: previous.run });
  }
  return {
    leading,
    repair: managed
      ? [
          organizeItem(
            (scope) => void readResults()?.organize(scope),
            { workId, chapterId: chapter.id },
            t,
            issue === "moving",
          ),
        ]
      : [],
  };
}

export function buildWorkResultMenuItems(
  results: LibraryResultActions | undefined,
  work: LibraryIndex["works"][number],
  t: TFunction<"components">,
): MenuItem[] {
  const organizable = work.chapters.some((chapter) =>
    canOrganizeLinkedResults(results?.statuses.get(chapter.id)),
  );
  return results && organizable
    ? [
        organizeItem(
          (scope) => void results.organize(scope),
          { workId: work.id },
          t,
          results.isOrganizing({ workId: work.id }) ||
            work.chapters.some(
              (chapter) =>
                canOrganizeLinkedResults(results.statuses.get(chapter.id)) &&
                results.statuses.get(chapter.id)?.organization?.state ===
                  "moving",
            ),
        ),
      ]
    : [];
}

function organizeItem(
  organize: (scope: OrganizeLinkedResultsRequest) => void,
  target: OrganizeLinkedResultsRequest,
  t: TFunction<"components">,
  disabled: boolean,
): MenuItem {
  const command = buildOrganizeLinkedResultsCommand(target, organize, t, true);
  return { label: command.label, run: command.run, disabled };
}
