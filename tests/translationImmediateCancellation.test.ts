import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { registerJobControlIpc } from "../src/main/ipc/jobControlIpc";
import {
  startAnalysisJob,
  translateRegionJob,
} from "../src/main/jobs/translationJobs";
import { jobControlIpcContracts } from "../src/shared/ipcContracts";
import type { ChapterSnapshot, MangaPage } from "../src/shared/libraryTypes";
import type { JobEvent } from "../src/shared/jobTypes";
import {
  confirmImageRedaction,
  withImageRedactionReview,
} from "../src/main/jobs/imageRedactionReview";
import { createTempDir } from "./helpers/runtimeModelContracts";

type InvokeHandler = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => Promise<unknown> | unknown;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, InvokeHandler>();
  return {
    handlers,
    handle: vi.fn((channel: string, handler: InvokeHandler) => {
      handlers.set(channel, handler);
    }),
  };
});

vi.mock("electron", () => ({
  app: { isPackaged: false },
  BrowserWindow: class {},
  ipcMain: { handle: electronMock.handle },
}));

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  electronMock.handlers.clear();
  electronMock.handle.mockClear();
});

describe("translation immediate cancellation", () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    "reserves the page and local runtime for region erasure (%s) or Ideogram lettering (%s)",
    async (eraseOriginal, lettering) => {
      const chapter = makeChapter();
      const jobs = new ActiveJobStore();
      const page = firstPage(chapter);
      const runRegionTranslationJob = vi.fn(async ({ id }: { id: string }) => {
        const resources = jobs.gate.activities.find(
          (activity) => activity.id === id,
        )?.resources;
        expect(resources).toEqual(
          expect.arrayContaining([
            {
              kind: "model-runtime",
              scope: "*",
              access: eraseOriginal || lettering ? "write" : "read",
            },
            {
              kind: "page-content",
              scope: `${chapter.id}/${page.id}`,
              access: "write",
            },
          ]),
        );
        expect(resources?.some(({ kind }) => kind === "codex-auth")).toBe(
          false,
        );
        return { status: "completed" as const, chapter };
      });
      await expect(
        translateRegionJob(
          {
            ...makeContext(jobs, []),
            executionSettings: {
              ...resolveDefaultAppSettings({}),
              modelProvider: "openai-api",
            },
          },
          {
            chapterId: chapter.id,
            pageId: page.id,
            bbox: { x: 0, y: 0, w: 10, h: 10 },
            eraseOriginal,
            ...(lettering && {
              textReviewSessionId: crypto.randomUUID(),
              ideogramLettering: {
                variant: "ideogram-4.6-q4" as const,
                seed: 42,
              },
            }),
          },
          { runRegionTranslationJob, handleRegionJobError: vi.fn() },
        ),
      ).resolves.toMatchObject({ status: "completed" });
      expect(runRegionTranslationJob).toHaveBeenCalledOnce();
      expect(jobs.current).toBeNull();
    },
  );

  it("the modal's targeted cancel IPC releases a pending SFX image-redaction review", async () => {
    const chapter = makeChapter();
    const imagePath = join(createTempDir("sfx-review-cancel-"), "page.png");
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    firstPage(chapter).imagePath = imagePath;
    const jobs = new ActiveJobStore();
    const order: string[] = [];
    const job = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "sound-effect-translation" as const,
      abortController: new AbortController(),
    };
    jobs.start(job);
    const mainWindow = makeWindow(jobs, order);
    registerJobControlIpc({ jobs, getMainWindow: () => mainWindow });
    const entered = createDeferred<JobEvent>();
    const run = vi.fn(async () => "should not run");
    const save = vi.fn(async () => undefined);
    const review = withImageRedactionReview(
      {
        jobId: job.id,
        kind: job.kind,
        pages: chapter.pages,
        signal: job.abortController.signal,
        imageEdit: true,
        emit: (event) => {
          jobs.updateLastEvent(job.id, event);
          entered.resolve(event);
        },
      },
      run,
      {
        read: async () => ({ enabled: true, pages: {} }),
        save,
        settings: async () => {
          throw new Error("Unexpected settings read");
        },
      },
    );
    const settled = review.catch((error: unknown) => error);
    try {
      const event = await entered.promise;
      const pending = event.imageRedactionReview;
      if (!pending)
        throw new Error("Expected a pending image-redaction review");
      expect(pending.pages).toEqual([
        expect.objectContaining({ id: firstPage(chapter).id, imagePath }),
      ]);
      const handler = electronMock.handlers.get(
        jobControlIpcContracts.cancelJob.channel,
      );
      if (!handler) throw new Error("Missing cancellation handler");
      const invocation = {
        sender: { id: 17 },
        senderFrame: { url: "http://127.0.0.1:5173/" },
      } as IpcMainInvokeEvent;
      expect(await handler(invocation, { jobId: "other-job" })).toEqual({
        cancelled: false,
      });
      expect(job.abortController.signal.aborted).toBe(false);
      expect(jobs.current?.lastEvent?.imageRedactionReview).toBe(pending);
      expect(await handler(invocation, { jobId: job.id })).toEqual({
        cancelled: true,
      });
      expect(job.abortController.signal.aborted).toBe(true);
      expect(await settled).toBe(job.abortController.signal.reason);
      expect(run).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      await expect(
        confirmImageRedaction({
          jobId: job.id,
          sessionId: pending.sessionId,
          pages: pending.pages.map(({ id, fingerprint, strokes }) => ({
            id,
            fingerprint,
            strokes,
          })),
        }),
      ).rejects.toThrow("이미지 확인이 만료되었습니다.");
    } finally {
      job.abortController.abort();
      await settled;
      jobs.clearIfCurrent(job.id);
    }
  });

  it("keeps cancel cleanup pending while page resolution finishes the outer job", async () => {
    const chapter = makeChapter();
    const resolution = createDeferred<{
      chapter: ChapterSnapshot;
      pages: MangaPage[];
    }>();
    const jobs = new ActiveJobStore();
    const events: string[] = [];
    const runtime: NonNullable<Parameters<typeof startAnalysisJob>[2]> = {
      resolvePagesForRun: vi.fn(() => resolution.promise),
      runResolvedAnalysisJob: vi.fn(),
      handleAnalysisJobError: vi.fn(async ({ emit, id }) => {
        emit(cancelledEvent(id));
        return { status: "cancelled" as const, chapter };
      }),
    };

    const startPromise = startAnalysisJob(
      makeContext(jobs, events),
      { chapterId: chapter.id, runMode: "all" },
      runtime,
    );
    const job = requireCurrentJob(jobs);
    job.abortController.abort();

    let cancelSettled = false;
    const cancelPromise = jobs.runCleanup(job, "cancel").then(() => {
      cancelSettled = true;
    });
    await Promise.resolve();
    expect(cancelSettled).toBe(false);

    resolution.resolve({ chapter, pages: chapter.pages });
    await cancelPromise;
    const result = await startPromise;

    expect(runtime.runResolvedAnalysisJob).not.toHaveBeenCalled();
    expect(result.status).toBe("cancelled");
    expect(events).toContain("cancelled");
    expect(jobs.current).toBeNull();
  });

  it("actual cancel IPC waits for late resource cleanup, terminal event, and active clear", async () => {
    const chapter = makeChapter();
    const jobs = new ActiveJobStore();
    const runnerEntered = createDeferred<void>();
    const allowRegistration = createDeferred<void>();
    const resourceGate = createDeferred<void>();
    const resourceCleanup = vi.fn(() => resourceGate.promise);
    const order: string[] = [];
    const clearIfCurrent = jobs.clearIfCurrent.bind(jobs);
    vi.spyOn(jobs, "clearIfCurrent").mockImplementation((jobId) => {
      order.push("clear");
      clearIfCurrent(jobId);
    });
    const mainWindow = makeWindow(jobs, order);
    registerJobControlIpc({ jobs, getMainWindow: () => mainWindow });

    const runtime: NonNullable<Parameters<typeof startAnalysisJob>[2]> = {
      resolvePagesForRun: vi.fn().mockResolvedValue({
        chapter,
        pages: chapter.pages,
      }),
      runResolvedAnalysisJob: vi.fn(async ({ registerResourceCleanup }) => {
        runnerEntered.resolve(undefined);
        await allowRegistration.promise;
        registerResourceCleanup(resourceCleanup);
        throw new DOMException("Aborted", "AbortError");
      }),
      handleAnalysisJobError: vi.fn(async ({ emit, id }) => {
        emit(cancelledEvent(id));
        return { status: "cancelled" as const, chapter };
      }),
    };

    const startPromise = startAnalysisJob(
      {
        jobs,
        getMainWindow: () => mainWindow,
        decodeImage: vi.fn(),
      },
      { chapterId: chapter.id, runMode: "all" },
      runtime,
    );
    await runnerEntered.promise;

    const handler = electronMock.handlers.get(
      jobControlIpcContracts.cancelJob.channel,
    );
    if (!handler) throw new Error("Cancel job IPC handler was not registered.");
    let responseSettled = false;
    const invocation = Promise.resolve(
      handler({
        sender: { id: 17 },
        senderFrame: { url: "http://127.0.0.1:5173/" },
      } as IpcMainInvokeEvent),
    ).then((value) => {
      responseSettled = true;
      order.push("response");
      return value;
    });

    await Promise.resolve();
    expect(requireCurrentJob(jobs).abortController.signal.aborted).toBe(true);
    expect(responseSettled).toBe(false);
    allowRegistration.resolve(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(resourceCleanup).toHaveBeenCalledTimes(1);
    expect(responseSettled).toBe(false);

    await startPromise;
    expect(order).toEqual(["cancelling", "cancelled", "clear"]);
    expect(responseSettled).toBe(false);

    resourceGate.resolve(undefined);
    await expect(invocation).resolves.toEqual({ cancelled: true });
    expect(order).toEqual(["cancelling", "cancelled", "clear", "response"]);
    expect(jobs.current).toBeNull();
  });

  it("does not self-clean registered resources on normal completion", async () => {
    const chapter = makeChapter();
    const jobs = new ActiveJobStore();
    const runCleanup = vi.spyOn(jobs, "runCleanup");
    const resourceCleanup = vi.fn(async () => undefined);
    const runtime: NonNullable<Parameters<typeof startAnalysisJob>[2]> = {
      resolvePagesForRun: vi.fn().mockResolvedValue({
        chapter,
        pages: chapter.pages,
      }),
      runResolvedAnalysisJob: vi.fn(async ({ registerResourceCleanup }) => {
        registerResourceCleanup(resourceCleanup);
        return { status: "completed" as const, chapter, warnings: [] };
      }),
      handleAnalysisJobError: vi.fn(),
    };

    await expect(
      startAnalysisJob(
        makeContext(jobs, []),
        {
          chapterId: chapter.id,
          runMode: "all",
          timingSession: {
            id: "99999999-9999-4999-8999-999999999999",
            startedAtEpochMs: 1_000,
          },
        },
        runtime,
      ),
    ).resolves.toMatchObject({ status: "completed" });

    expect(resourceCleanup).not.toHaveBeenCalled();
    expect(runCleanup).not.toHaveBeenCalled();
    expect(jobs.current).toBeNull();
  });

  it("keeps region cancellation pending until the region outer job finishes", async () => {
    const chapter = makeChapter();
    const jobs = new ActiveJobStore();
    const runnerEntered = createDeferred<void>();
    const runnerGate = createDeferred<void>();
    const runtime: NonNullable<Parameters<typeof translateRegionJob>[2]> = {
      runRegionTranslationJob: vi.fn(async () => {
        runnerEntered.resolve(undefined);
        await runnerGate.promise;
        throw new DOMException("Aborted", "AbortError");
      }),
      handleRegionJobError: vi.fn(async ({ emit, id }) => {
        emit(cancelledEvent(id));
        return {
          status: "cancelled" as const,
          chapter,
          pageId: chapter.pages[0]?.id,
        };
      }),
    };

    const startPromise = translateRegionJob(
      makeContext(jobs, []),
      {
        chapterId: chapter.id,
        pageId: firstPage(chapter).id,
        bbox: { x: 100, y: 100, w: 400, h: 400 },
      },
      runtime,
    );
    await runnerEntered.promise;
    const job = requireCurrentJob(jobs);
    job.abortController.abort();

    let cancelSettled = false;
    const cancelPromise = jobs.runCleanup(job, "cancel").then(() => {
      cancelSettled = true;
    });
    await Promise.resolve();
    expect(cancelSettled).toBe(false);

    runnerGate.resolve(undefined);
    await cancelPromise;
    await expect(startPromise).resolves.toMatchObject({ status: "cancelled" });
    expect(jobs.current).toBeNull();
  });
});

function makeContext(jobs: ActiveJobStore, events: string[]) {
  return {
    jobs,
    getMainWindow: () => makeWindow(jobs, events),
    decodeImage: vi.fn(),
  };
}

function makeWindow(jobs: ActiveJobStore, events: string[]): BrowserWindow {
  return {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      getURL: () => "http://127.0.0.1:5173/",
      id: 17,
      send: (_channel: string, event: JobEvent) => {
        if (event.status === "cancelled" || event.status === "cancelling") {
          expect(jobs.hasActive).toBe(true);
        }
        events.push(event.status);
      },
    },
  } as BrowserWindow;
}

function cancelledEvent(id: string): JobEvent {
  return {
    id,
    kind: "gemma-analysis",
    status: "cancelled",
    progressText: "작업이 취소됨",
    phase: "cancelled",
  };
}

function requireCurrentJob(jobs: ActiveJobStore) {
  const job = jobs.current;
  if (!job) throw new Error("Expected an active job.");
  return job;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function firstPage(chapter: ChapterSnapshot): MangaPage {
  const page = chapter.pages[0];
  if (!page) throw new Error("Expected a chapter page.");
  return page;
}

function makePage(): MangaPage {
  return {
    id: "page-1",
    name: "001.png",
    imagePath: "C:/001.png",
    dataUrl: "",
    width: 1000,
    height: 1000,
    blocks: [],
    analysisStatus: "idle",
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}

function makeChapter(): ChapterSnapshot {
  const pages = [makePage()];
  return {
    id: "chapter-1",
    workId: "work-1",
    title: "1화",
    sourceKind: "images",
    status: "completed",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
}
