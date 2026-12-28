import { commitSoundEffectSnapshotUnlocked } from "../libraryStore/librarySoundEffectSnapshot";
import type {
  PrepareSoundEffectTranslationRequest,
  PrepareSoundEffectTranslationResult,
  RestoreSoundEffectReviewRequest,
} from "../../shared/analysisTypes";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import type { PageRevision } from "../../shared/pageRevisionTypes";
import {
  appendResolvedSoundEffectBlocksUnlocked,
  appendResolvedSoundEffectPagesUnlocked,
  dismissSoundEffectReviewRegionUnlocked,
  prepareSoundEffectTranslationUnlocked,
  restoreSoundEffectReviewUnlocked,
  type ResolvedSoundEffectBlock,
} from "../libraryStore/librarySoundEffectMutations";
import { notifyLinkedWorkspacePagesSaved } from "../linkedWorkspace/linkedWorkspaceNotifications";
import { assertLibraryActivityAccess, withLibraryMutation } from "./lock";
import { pageContentResource } from "../../shared/appActivityTypes";

export async function restoreSoundEffectReview(
  request: RestoreSoundEffectReviewRequest,
): Promise<ChapterSnapshot> {
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess(
      request.pages.map((page) =>
        pageContentResource(request.chapterId, page.pageId),
      ),
    );
    return restoreSoundEffectReviewUnlocked(request);
  });
  notifyLinkedWorkspacePagesSaved(
    request.chapterId,
    request.pages.map((page) => page.pageId),
  );
  return chapter;
}

export async function appendResolvedSoundEffectBlocks(
  chapterId: string,
  pageId: string,
  expectedRevision: PageRevision,
  entries: readonly ResolvedSoundEffectBlock[],
  image?: Parameters<typeof appendResolvedSoundEffectBlocksUnlocked>[4],
): Promise<ChapterSnapshot> {
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess([pageContentResource(chapterId, pageId)]);
    return appendResolvedSoundEffectBlocksUnlocked(
      chapterId,
      pageId,
      expectedRevision,
      entries,
      image,
    );
  });
  notifyLinkedWorkspacePagesSaved(chapterId, [pageId]);
  return chapter;
}

export async function appendResolvedSoundEffectPages(
  ...args: Parameters<typeof appendResolvedSoundEffectPagesUnlocked>
): Promise<ChapterSnapshot> {
  const [chapterId, pages] = args;
  const pageIds = pages.map(({ pageId }) => pageId);
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess(
      pageIds.map((pageId) => pageContentResource(chapterId, pageId)),
    );
    return appendResolvedSoundEffectPagesUnlocked(...args);
  });
  notifyLinkedWorkspacePagesSaved(chapterId, pageIds);
  return chapter;
}

export async function dismissSoundEffectReviewRegion(
  chapterId: string,
  pageId: string,
  regionId: string,
): Promise<ChapterSnapshot> {
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess([pageContentResource(chapterId, pageId)]);
    return dismissSoundEffectReviewRegionUnlocked(chapterId, pageId, regionId);
  });
  notifyLinkedWorkspacePagesSaved(chapterId, [pageId]);
  return chapter;
}

export async function prepareSoundEffectTranslation(
  request: PrepareSoundEffectTranslationRequest,
): Promise<PrepareSoundEffectTranslationResult> {
  const result = await withLibraryMutation(() => {
    assertLibraryActivityAccess(
      request.pages.map((page) =>
        pageContentResource(request.chapterId, page.pageId),
      ),
    );
    return prepareSoundEffectTranslationUnlocked(request);
  });
  notifyLinkedWorkspacePagesSaved(
    request.chapterId,
    request.pages.map((page) => page.pageId),
  );
  return result;
}

/** Existing library transaction/notifications with commit acknowledgment before UI callbacks. */
export async function commitSoundEffectSnapshot(
  ...args: Parameters<typeof commitSoundEffectSnapshotUnlocked>
) {
  const [target] = args;
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess([
      pageContentResource(target.chapterId, target.pageId),
    ]);
    return commitSoundEffectSnapshotUnlocked(...args);
  });
  notifyLinkedWorkspacePagesSaved(target.chapterId, [target.pageId]);
  return chapter;
}

export async function withSoundEffectPageMutation(
  request: { chapterId: string; pageId: string },
  update: () => Promise<ChapterSnapshot>,
): Promise<ChapterSnapshot> {
  const chapter = await withLibraryMutation(() => {
    assertLibraryActivityAccess([
      pageContentResource(request.chapterId, request.pageId),
    ]);
    return update();
  });
  notifyLinkedWorkspacePagesSaved(request.chapterId, [request.pageId]);
  return chapter;
}
