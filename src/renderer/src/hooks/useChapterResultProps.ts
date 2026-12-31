import type { LibraryContextActions } from "./libraryActionTypes";
import { useEventCallback } from "./useEventCallback";
import { canOrganizeLinkedResults } from "../lib/linkedResultsCommands";
import { resolveChapterResultIssue } from "../lib/libraryResultMenuItems";

/** Row menus only depend on the clicked chapter. Keep callbacks current
 * without invalidating every sortable row for a change to any one result. */
export function useChapterResultProps(
  actions: LibraryContextActions | undefined,
  workId: string,
) {
  const readResults = useEventCallback(() => actions?.results);
  const remove = useEventCallback<
    Parameters<LibraryContextActions["deleteTarget"]>,
    void
  >((target) => actions?.deleteTarget(target));
  return (chapterId: string) => {
    const results = actions?.results;
    const status = results?.statuses.get(chapterId);
    return {
      readResults,
      connected: Boolean(status?.connectionId),
      hasPrevious: Boolean(status?.organization?.preservedRootPaths?.length),
      managed: canOrganizeLinkedResults(status),
      issue: resolveChapterResultIssue(results, workId, chapterId),
      onDeleteChapter: actions?.deleteTarget ? remove : undefined,
    };
  };
}
