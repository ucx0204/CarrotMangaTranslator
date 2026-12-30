import { randomUUID } from "node:crypto";
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from "electron";
import {
  pageContentResource,
  type AppActivityResource,
} from "../../shared/appActivityTypes";
import type { IdeogramLetteringProgress } from "../../shared/ideogramContracts";
import type {
  ApproveIdeogramLetteringRequest,
  CommitIdeogramLetteringRequest,
  IdeogramLetteringCandidate,
  IdeogramLetteringRequest,
} from "../../shared/ideogramLettering";
import { ipcEventContracts } from "../../shared/ipcEventContracts";
import { ideogramIpcContracts as contracts } from "../../shared/ipcRetouchContracts";
import type { PageJobTargetSnapshot } from "../../shared/pageRevision";
import {
  runManagedAppOperation,
  type AppOperationLease,
} from "../appOperationRegistry";
import {
  createIdeogramLetteringPreviewService,
  type IdeogramLetteringPorts,
} from "../application/ideogramLetteringPreview";
import {
  IdeogramLetteringHold,
  type PublishLettering,
} from "../application/ideogramLetteringHold";
import { createIdeogramEditorCommit } from "../jobs/ideogramEditorCommit";
import { IdeogramLetteringRetry } from "../application/ideogramLetteringRetry";
import { updatePagesAfterInpainting } from "../library";
import { withLibraryContentEdit } from "../library/lock";
import type { prepareIdeogramEditorPreview } from "../jobs/ideogramEditorPreview";
import type { runIdeogramLetteringPreview } from "../jobs/ideogramLetteringJob";
import type { IpcContext } from "./context";
import type { trustedHandleContract } from "./trustedIpc";

type Context = Pick<
  IpcContext,
  "getMainWindow" | "operations" | "appPaths" | "reportError"
> &
  Partial<Pick<IpcContext, "decodeImage" | "inpaintingRevisionStore">>;
export type IdeogramIpcPorts = Omit<IdeogramLetteringPorts, "prepare"> & {
  publish?: PublishLettering;
  trustedHandleContract: typeof trustedHandleContract;
  readSettings: Parameters<
    typeof runIdeogramLetteringPreview
  >[0]["readSettings"];
  resources(
    target: PageJobTargetSnapshot,
    model: boolean,
  ): AppActivityResource[];
};

const native: {
  prepare: (
    job: Parameters<typeof prepareIdeogramEditorPreview>[0],
  ) => ReturnType<typeof prepareIdeogramEditorPreview>;
} = {
  async prepare(job) {
    const { prepareIdeogramEditorPreview } =
      await import("../jobs/ideogramEditorPreview.js");
    return prepareIdeogramEditorPreview(job);
  },
};

type Session = {
  id: string;
  pending?: Promise<unknown>;
  lease?: AppOperationLease;
  cancelled?: boolean;
  timedOut?: boolean;
  timer?: NodeJS.Timeout;
  items?: IdeogramLetteringCandidate[];
};

function isCurrent(context: Context, sender: WebContents, frame: WebFrameMain) {
  const window = context.getMainWindow();
  return (
    window &&
    !window.isDestroyed() &&
    window.webContents === sender &&
    !sender.isDestroyed() &&
    !frame.isDestroyed() &&
    !frame.detached &&
    sender.mainFrame === frame
  );
}

function mainFrame(context: Context, event: IpcMainInvokeEvent) {
  const frame = event.senderFrame;
  if (!frame || !isCurrent(context, event.sender, frame))
    throw new Error("편집기 기본 창에서만 실행할 수 있습니다.");
  return frame;
}

function expired() {
  return new Error("글자 미리보기가 만료되었습니다. 다시 생성해 주세요.");
}

/** A document may own one pending job or one review. No native lease is
 * retained during review. A navigation invalidates even a same-URL reload. */
class LetteringWindow {
  private readonly service;
  private readonly hold = new IdeogramLetteringHold();
  private readonly retry = new IdeogramLetteringRetry();
  private readonly issued = new Set<string>();
  private active?: Session;
  private disposed = false;

  constructor(
    private readonly context: Context,
    private readonly ports: IdeogramIpcPorts,
    private readonly sender: WebContents,
    readonly frame: WebFrameMain,
    runtime: typeof native,
  ) {
    this.service = createIdeogramLetteringPreviewService({
      createPageRevision: ports.createPageRevision,
      openPage: ports.openPage,
      prepare: (page, request, signal) =>
        runtime.prepare({
          page,
          request,
          signal,
          appPaths: context.appPaths,
          readSettings: ports.readSettings,
          decode: context.decodeImage,
          retry: this.retry,
          progress: (value) => this.progress(request.requestId, value),
        }),
    });
    sender.once("destroyed", this.close);
    sender.once("render-process-gone", this.close);
    sender.on("did-start-navigation", this.navigating);
  }

  private readonly navigating = (details: {
    isMainFrame: boolean;
    isSameDocument: boolean;
  }) => {
    if (details.isMainFrame && !details.isSameDocument) this.close();
  };

  readonly close = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.sender.removeListener("destroyed", this.close);
    this.sender.removeListener("render-process-gone", this.close);
    this.sender.removeListener("did-start-navigation", this.navigating);
    if (this.active) clearTimeout(this.active.timer);
    this.active = undefined;
    this.hold.clear();
    this.retry.clear();
    this.issued.clear();
    void this.service
      .dispose()
      .catch(() =>
        this.context.reportError?.("Ideogram preview disposal failed"),
      );
  };

  matches(frame: WebFrameMain) {
    return !this.disposed && this.frame === frame;
  }

  private assertCurrent(session: Session) {
    if (session.timedOut)
      throw new Error("글자 미리보기 대기 시간이 초과되었습니다.");
    if (
      this.active !== session ||
      session.cancelled ||
      !isCurrent(this.context, this.sender, this.frame)
    )
      throw new DOMException("글자 미리보기가 취소되었습니다.", "AbortError");
  }

  private progress(
    id: string,
    value: Omit<IdeogramLetteringProgress, "requestId">,
  ) {
    const session = this.active;
    if (!session?.lease || session.id !== id || session.cancelled) return;
    try {
      this.assertCurrent(session);
      const contract = ipcEventContracts.ideogramLetteringProgress;
      this.frame.send(
        contract.channel,
        contract.payload.parse({ requestId: id, ...value }),
      );
      session.timer?.refresh();
      const bytes = value.phase === "downloading";
      session.lease.updateActivity({
        progressCurrent: bytes ? value.progressBytes : value.completed,
        progressTotal:
          (bytes ? value.progressTotalBytes : value.total) || undefined,
        progressUnit: bytes ? "bytes" : "items",
      });
    } catch (_error) {
      // Never throw through a model acquisition or a native download callback.
      this.abort(session);
      this.context.reportError?.("Ideogram progress delivery failed");
    }
  }

  private abort(session: Session) {
    void this.cancel(session.id).catch(() =>
      this.context.reportError?.("Ideogram cancellation failed"),
    );
  }

  async cancel(requestId: string, retryId?: string) {
    this.hold.clear(requestId);
    const session = this.active;
    const ready =
      session?.id === requestId &&
      session.items &&
      !session.pending &&
      !session.cancelled;
    this.retry.release(requestId, ready ? retryId : undefined);
    if (!session || session.id !== requestId) return;
    session.cancelled = true;
    clearTimeout(session.timer);
    await this.service.cancelIdeogramLettering({ requestId });
    if (session.pending) await Promise.allSettled([session.pending]);
    if (this.active === session) this.active = undefined;
  }

  private deadline(session: Session, minutes: number) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      session.timedOut = true;
      this.abort(session);
    }, minutes * 60_000);
    session.timer.unref();
  }

  async preview(request: IdeogramLetteringRequest) {
    if (this.active || this.hold.busy || this.issued.has(request.requestId))
      throw new Error("진행 중인 글자 미리보기를 닫고 새로 요청해 주세요.");
    this.issued.add(request.requestId);
    const session: Session = { id: request.requestId };
    this.active = session;
    try {
      this.deadline(session, 15);
      const result = await this.run(
        session,
        request.target,
        request.variant !== "guide",
        true,
        async () => {
          const value = await this.service.previewIdeogramLettering(request);
          // A rejected delivery must not leave an invisible review blocking a retry.
          if (
            !contracts.previewIdeogramLettering.result.safeParse(value).success
          )
            throw new Error("글자 미리보기 결과를 확인할 수 없습니다.");
          return value;
        },
      );
      this.assertCurrent(session);
      session.items = result.items;
      this.deadline(session, 60);
      return result;
    } catch (error) {
      await this.cancel(session.id);
      if (session.timedOut)
        throw new Error("글자 미리보기 대기 시간이 초과되었습니다.", {
          cause: error,
        });
      throw error;
    }
  }

  async approve(request: ApproveIdeogramLetteringRequest) {
    const session = this.active;
    if (
      !session ||
      session.pending ||
      session.cancelled ||
      session.id !== request.requestId
    )
      throw expired();
    let retryId: string | undefined;
    try {
      const result = await this.run(session, request.target, false, false, () =>
        this.service.approveIdeogramLettering(request),
      );
      if (request.holdId) {
        this.assertCurrent(session);
        if (this.issued.has(request.holdId) || !session.items) throw expired();
        this.hold.keep(request.holdId, result, session.items);
      }
      retryId = request.retryId;
      return result;
    } finally {
      await this.cancel(session.id, retryId);
    }
  }

  commit(request: CommitIdeogramLetteringRequest) {
    if (this.active) throw expired();
    this.retry.clear();
    return this.hold.commit(
      request,
      this.ports.publish,
      () =>
        !this.disposed && !!isCurrent(this.context, this.sender, this.frame),
    );
  }

  private async run<T>(
    session: Session,
    target: PageJobTargetSnapshot,
    model: boolean,
    preview: boolean,
    task: () => Promise<T>,
  ) {
    const pending = runManagedAppOperation(
      this.context.operations,
      {
        id: "ideogram-lettering-" + randomUUID(),
        kind: "ideogram-lettering",
        resources: this.ports.resources(target, model),
        mutatesLibrary: false,
        presentation: preview ? { cancellable: true } : undefined,
      },
      async (signal, lease) => {
        const abort = () => this.abort(session);
        signal.addEventListener("abort", abort, { once: true });
        try {
          signal.throwIfAborted();
          session.lease = lease;
          if (preview) this.progress(session.id, { phase: "preparing" });
          this.assertCurrent(session);
          const value = await task();
          this.assertCurrent(session);
          return value;
        } finally {
          signal.removeEventListener("abort", abort);
          session.lease = undefined;
        }
      },
    );
    session.pending = pending;
    try {
      return await pending;
    } finally {
      session.pending = undefined;
    }
  }
}

function editorPublisher(
  context: Context,
  ports: IdeogramIpcPorts,
): PublishLettering {
  return (approved, backgrounds, assertCurrent) => {
    const history = context.inpaintingRevisionStore;
    if (!history)
      throw new Error("지금은 원문 지우기 기록을 사용할 수 없습니다.");
    const publish = createIdeogramEditorCommit({
      history,
      save: updatePagesAfterInpainting,
      openPage: ports.openPage,
      decode: context.decodeImage,
    });
    const { chapterId, pageId } = approved.target;
    return withLibraryContentEdit(
      [pageContentResource(chapterId, pageId)],
      () => publish(approved, backgrounds, assertCurrent),
    );
  };
}

export function registerIdeogramIpc(
  context: Context,
  ports: IdeogramIpcPorts,
  runtime = native,
) {
  const { trustedHandleContract: handle } = ports;
  const editor = {
    ...ports,
    publish: ports.publish ?? editorPublisher(context, ports),
  };
  let owner: LetteringWindow | undefined;
  handle(context, contracts.previewIdeogramLettering, (event, request) => {
    const frame = mainFrame(context, event);
    if (!owner?.matches(frame)) {
      owner?.close();
      owner = new LetteringWindow(
        context,
        editor,
        event.sender,
        frame,
        runtime,
      );
    }
    return owner.preview(request);
  });
  handle(context, contracts.approveIdeogramLettering, (event, request) => {
    const frame = mainFrame(context, event);
    if (!owner?.matches(frame)) throw expired();
    return owner.approve(request);
  });
  handle(context, contracts.commitIdeogramLettering, (event, request) => {
    if (!owner?.matches(mainFrame(context, event))) throw expired();
    return owner.commit(request);
  });
  handle(context, contracts.cancelIdeogramLettering, (event, request) => {
    const frame = mainFrame(context, event);
    if (owner?.matches(frame))
      return owner.cancel(request.requestId, request.retryId);
  });
}
