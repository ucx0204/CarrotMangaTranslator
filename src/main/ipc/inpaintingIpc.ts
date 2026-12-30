import { registerIdeogramIpc, type IdeogramIpcPorts } from "./ideogramIpc";
import { inpaintingIpcContracts } from "../../shared/ipcContracts";
import type {
  ApplyInpaintingHistoryTransactionResult,
  InpaintingColorSampleResult,
  InpaintingRetouchRequest,
  InpaintingRetouchResult,
  InpaintingRevertResult,
  ReleaseInpaintingHistoryTransactionsResult,
  SetPageInpaintingResultResult,
  StartInpaintingResult,
} from "../../shared/inpaintingTypes";
import { sampleImageColor } from "../inpainting";
import { disposeCachedInpaintingEngines } from "../inpainting/inpaintingEnginePool";
import type { InpaintingRevisionStore } from "../inpainting/inpaintingRevisionStore";
import { prepareInpaintingRevertRevision } from "../inpainting/inpaintingRevisionPreparation";
import { trustedHandleJobStart } from "./jobControlIpc";
import {
  assertLibraryImagePath,
  openChapter,
  setPageInpaintingResult,
  updatePagesAfterInpainting,
} from "../library";
import type { IpcContext } from "./context";
import { tMain } from "./localization";
import { trustedHandleContract } from "./trustedIpc";
import { createPageRevision } from "../../shared/pageRevision";
import {
  libraryStructureResource,
  modelRuntimeResource,
  pageContentResource,
} from "../../shared/appActivityTypes";
import { withLibraryContentEdit } from "../library/lock";
import { getAppSettings } from "../settingsStore";
import {
  applyRetouchRequestWithWorker,
  cancelSampledRetouch,
} from "../inpainting/sampledRetouchClient";

function requireRevisionStore(context: IpcContext): InpaintingRevisionStore {
  if (!context.inpaintingRevisionStore) {
    throw new Error("지금은 원문 지우기 기록을 사용할 수 없습니다.");
  }
  return context.inpaintingRevisionStore;
}

export function registerInpaintingIpc(context: IpcContext): void {
  registerIdeogramIpc(context, createIdeogramIpcPorts(context.appPaths));
  registerInpaintingJobIpc(context);
  registerInpaintingRetouchIpc(context);
  registerSampledCancel(context);
  registerInpaintingResultIpc(context);
  registerInpaintingRevertIpc(context);
  registerInpaintingHistoryIpc(context);
  registerInpaintingUtilityIpc(context);
}

export function createIdeogramIpcPorts(
  appPaths: IpcContext["appPaths"],
  storage = { getAppSettings, openChapter, assertLibraryImagePath },
): IdeogramIpcPorts {
  return {
    trustedHandleContract,
    createPageRevision,
    readSettings: () => storage.getAppSettings(appPaths),
    async openPage({ chapterId, pageId }) {
      const chapter = await storage.openChapter(chapterId);
      const page = chapter.pages.find((candidate) => candidate.id === pageId);
      if (chapter.id !== chapterId || !page)
        throw new Error(tMain("inpainting.errors.retouchPageNotFound"));
      storage.assertLibraryImagePath(page.imagePath);
      if (page.inpaintedImagePath)
        storage.assertLibraryImagePath(page.inpaintedImagePath);
      if (page.inpaintMaskPath)
        storage.assertLibraryImagePath(page.inpaintMaskPath);
      if (
        new Set(page.blocks.map((block) => block.id)).size !==
        page.blocks.length
      )
        throw new Error("페이지에 중복된 글자 블록이 있습니다.");
      return page;
    },
    resources({ chapterId, pageId }, model) {
      const page = pageContentResource(chapterId, pageId);
      return [
        libraryStructureResource("chapter", chapterId, "read"),
        libraryStructureResource("page", page.scope, "read"),
        { ...page, access: "read" },
        ...(model ? [modelRuntimeResource(true)] : []),
      ];
    },
  };
}

function registerInpaintingJobIpc(context: IpcContext): void {
  trustedHandleJobStart(
    context,
    inpaintingIpcContracts.startInpainting,
    () => import("../jobs/inpaintingJobs.js"),
    (jobs, executionSettings, request): Promise<StartInpaintingResult> =>
      jobs.startInpaintingJob(
        {
          ...context,
          executionSettings,
        },
        request,
      ),
  );

  trustedHandleContract(
    context,
    inpaintingIpcContracts.disposeInpaintingEngine,
    async (): Promise<{ disposed: boolean }> => {
      const lease = context.jobs.gate.acquire({
        id: "dispose-inpainting",
        category: "operation",
        kind: "runtime-disposal",
        mutatesLibrary: false,
        blocksQuit: true,
        resources: [{ kind: "model-runtime", scope: "*", access: "write" }],
      });
      try {
        return {
          disposed: await disposeCachedInpaintingEngines("renderer-exit"),
        };
      } finally {
        lease.release();
      }
    },
  );
}

function registerInpaintingRetouchIpc(context: IpcContext): void {
  const revisionStore = requireRevisionStore(context);

  trustedHandleContract(
    context,
    inpaintingIpcContracts.applyInpaintingRetouch,
    async (event, request): Promise<InpaintingRetouchResult> => {
      return withLibraryContentEdit(
        [pageContentResource(request.chapterId, request.pageId)],
        async () => {
          const page = await readRetouchPage(request);
          const nextPage = await applyRetouchRequestWithWorker(
            page,
            request,
            context.appPaths,
            event.sender.id,
            context.decodeImage,
          );
          const transactionId = revisionStore.beginTransaction();
          const changeAdded = revisionStore.addChange(transactionId, {
            chapterId: request.chapterId,
            pageId: request.pageId,
            beforeRevision: createPageRevision(page),
            afterRevision: createPageRevision(nextPage),
            beforePath: page.inpaintedImagePath,
            afterPath: nextPage.inpaintedImagePath,
            beforeMaskPath: page.inpaintMaskPath,
            afterMaskPath: nextPage.inpaintMaskPath,
            beforeMaskProvenance: page.maskProvenance,
            afterMaskProvenance: nextPage.maskProvenance,
            beforeTranslationCompletion: page.translationCompletion,
            afterTranslationCompletion: nextPage.translationCompletion,
          });
          if (!changeAdded) {
            revisionStore.discardIfEmpty(transactionId);
          }
          let saved: Awaited<ReturnType<typeof updatePagesAfterInpainting>>;
          try {
            saved = await updatePagesAfterInpainting(
              request.chapterId,
              [nextPage],
              {
                expectedTargets: [
                  {
                    chapterId: request.chapterId,
                    pageId: request.pageId,
                    revision: request.expectedRevision,
                  },
                ],
                retainedInpaintedArtifactPaths:
                  revisionStore.getRetainedArtifactPaths(
                    request.chapterId,
                    request.retainedInpaintedArtifactPaths,
                  ),
              },
            );
          } catch (error) {
            if (changeAdded) {
              await revisionStore.releaseTransactions([transactionId]);
            }
            throw error;
          }
          return {
            chapter: saved,
            pageId: request.pageId,
            historyTransaction: changeAdded
              ? revisionStore.getReference(transactionId)
              : undefined,
          };
        },
      );
    },
  );
}

async function readRetouchPage(request: InpaintingRetouchRequest) {
  const chapter = await openChapter(request.chapterId);
  const page = chapter.pages.find(
    (candidate) => candidate.id === request.pageId,
  );
  if (!page) {
    throw new Error(tMain("inpainting.errors.retouchPageNotFound"));
  }
  if (createPageRevision(page) !== request.expectedRevision) {
    throw new Error(
      "[PAGE_SAVE_CONFLICT] 페이지가 변경되었습니다. 최신 내용을 확인해 주세요.",
    );
  }
  return page;
}

function registerInpaintingResultIpc(context: IpcContext): void {
  const revisionStore = requireRevisionStore(context);
  trustedHandleContract(
    context,
    inpaintingIpcContracts.setPageInpaintingResult,
    async (_event, request): Promise<SetPageInpaintingResultResult> => {
      const chapter = await setPageInpaintingResult(
        request.chapterId,
        request.pageId,
        request.inpaintedImagePath ?? undefined,
        {
          expectedTargets: [
            {
              chapterId: request.chapterId,
              pageId: request.pageId,
              revision: request.expectedRevision,
            },
          ],
          retainedInpaintedArtifactPaths:
            revisionStore.getRetainedArtifactPaths(
              request.chapterId,
              request.retainedInpaintedArtifactPaths,
            ),
        },
      );
      return {
        chapter,
        pageId: request.pageId,
      };
    },
  );
}

function registerInpaintingRevertIpc(context: IpcContext): void {
  const revisionStore = requireRevisionStore(context);
  trustedHandleContract(
    context,
    inpaintingIpcContracts.revertInpainting,
    async (_event, request): Promise<InpaintingRevertResult> => {
      const chapter = await openChapter(request.chapterId);
      const pages =
        request.scope === "page"
          ? chapter.pages.filter(
              (page) => page.id === request.pageId && page.inpaintedImagePath,
            )
          : chapter.pages.filter((page) => page.inpaintedImagePath);
      if (pages.length === 0) {
        return {
          chapter,
          pagesChanged: 0,
        };
      }
      const revisions = pages.map((page) =>
        prepareInpaintingRevertRevision({
          chapterId: request.chapterId,
          page,
        }),
      );
      const reverted = revisions.map((revision) => revision.revertedPage);
      const transactionId = revisionStore.beginTransaction();
      for (const revision of revisions) {
        revisionStore.addChange(transactionId, revision.change);
      }
      let saved: Awaited<ReturnType<typeof updatePagesAfterInpainting>>;
      try {
        saved = await updatePagesAfterInpainting(request.chapterId, reverted, {
          expectedTargets: pages.map((page) => ({
            chapterId: request.chapterId,
            pageId: page.id,
            revision: createPageRevision(page),
          })),
          retainedInpaintedArtifactPaths:
            revisionStore.getRetainedArtifactPaths(request.chapterId),
        });
      } catch (error) {
        await revisionStore.releaseTransactions([transactionId]);
        throw error;
      }
      return {
        chapter: saved,
        pagesChanged: reverted.length,
        historyTransaction: revisionStore.getReference(transactionId),
      };
    },
  );
}

function registerInpaintingHistoryIpc(context: IpcContext): void {
  const revisionStore = requireRevisionStore(context);
  trustedHandleContract(
    context,
    inpaintingIpcContracts.applyInpaintingHistoryTransaction,
    async (
      _event,
      request,
    ): Promise<ApplyInpaintingHistoryTransactionResult> => {
      return revisionStore.applyTransaction(request);
    },
  );

  trustedHandleContract(
    context,
    inpaintingIpcContracts.releaseInpaintingHistoryTransactions,
    async (
      _event,
      request,
    ): Promise<ReleaseInpaintingHistoryTransactionsResult> => {
      return {
        released: await revisionStore.releaseTransactions(
          request.transactionIds,
        ),
      };
    },
  );
}

function registerInpaintingUtilityIpc(context: IpcContext): void {
  trustedHandleContract(
    context,
    inpaintingIpcContracts.sampleInpaintingColor,
    async (_event, request): Promise<InpaintingColorSampleResult> => {
      const imagePath = assertLibraryImagePath(request.imagePath);
      return {
        color: await sampleImageColor(
          imagePath,
          request.x,
          request.y,
          context.decodeImage,
        ),
      };
    },
  );
}

function registerSampledCancel(context: IpcContext): void {
  trustedHandleContract(
    context,
    inpaintingIpcContracts.cancelInpaintingRetouch,
    async (event, requestId) => {
      await cancelSampledRetouch(event.sender.id, requestId);
    },
  );
}
