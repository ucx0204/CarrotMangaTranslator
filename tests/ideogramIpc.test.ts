import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppActivityGate } from "../src/main/appActivityGate";
import { AppOperationRegistry } from "../src/main/appOperationRegistry";
import { InpaintingRevisionStore } from "../src/main/inpainting/inpaintingRevisionStore";
import type { PublishLettering } from "../src/main/application/ideogramLetteringHold";
import { registerIdeogramIpc } from "../src/main/ipc/ideogramIpc";
import { createIdeogramIpcPorts } from "../src/main/ipc/inpaintingIpc";
import type { runIdeogramLetteringPreview } from "../src/main/jobs/ideogramLetteringJob";
import { createContractInvoker } from "../src/preload/ipcContracts";
import { createMangaApi } from "../src/preload/mangaApi";
import { ideogramGateway as api } from "../src/renderer/src/api/ideogramGateway";
import {
  libraryStructureResource,
  modelRuntimeResource,
  pageContentResource,
} from "../src/shared/appActivityTypes";
import type { IdeogramLetteringRequest } from "../src/shared/ideogramLettering";
import {
  ipcEventContracts,
  ipcInvokeContracts,
} from "../src/shared/ipcContracts";
import { AppOperationActivityEventSchema } from "../src/shared/ipcAppOperationContracts";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { clipboardChapter } from "./fixtures/blockClipboard";
import { paths } from "./fixtures/environmentBackup";

type Invoke = (
  event: ReturnType<typeof editor>["event"],
  ...args: unknown[]
) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Invoke>());
vi.mock("electron", () => ({
  app: { getLocale: () => "ko", isPackaged: false },
  BrowserWindow: class {},
  nativeImage: {},
  ipcMain: {
    handle: (channel: string, handler: Invoke) =>
      handlers.set(channel, handler),
  },
}));

afterEach(() => {
  handlers.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rendererUrl = "http://127.0.0.1:5173/";
function editor(id: number) {
  const events = new EventEmitter();
  const frame = {
    url: rendererUrl,
    isDestroyed: () => false,
    detached: false,
    send: vi.fn((channel: string, data: unknown) =>
      events.emit(channel, {}, data),
    ),
  };
  const sender = Object.assign(new EventEmitter(), {
    id,
    getURL: () => rendererUrl,
    mainFrame: frame,
    isDestroyed: () => false,
  });
  const window = Object.assign(new BrowserWindow(), {
    webContents: sender,
    isDestroyed: () => false,
  });
  return {
    events,
    frame,
    sender,
    window,
    event: { sender, senderFrame: frame },
  };
}

type Job = Parameters<typeof runIdeogramLetteringPreview>[0];
type PublisherMode = "custom" | "history" | "missing";
function harness(mode: PublisherMode = "custom", native = false) {
  const gate = new AppActivityGate();
  const operations = new AppOperationRegistry(gate);
  const initial = editor(41);
  const appPaths = paths(tmpdir());
  const chapter = clipboardChapter(undefined, {
    workId: randomUUID(),
    chapterId: randomUUID(),
    pageId: randomUUID(),
  });
  const page = chapter.pages[0];
  page.imagePath = join(appPaths.libraryDir, "page.png");
  const target = createPageJobTargetSnapshot(chapter.id, page);
  const block = page.blocks[0];
  const item = {
    blockId: block.id,
    sourceText: block.sourceText,
    translatedText: block.translatedText,
    guide: block.generatedLettering?.dataUrl,
  };
  const request: IdeogramLetteringRequest = {
    requestId: randomUUID(),
    target,
    blockIds: [block.id],
    variant: "guide",
    seed: 42,
  };
  const selections = [{ blockId: block.id, choice: "guide" as const }];
  const approval = { target, requestId: request.requestId, selections };
  const storage = {
    getAppSettings: vi.fn(async () => {
      throw new Error("Unexpected settings read");
    }),
    openChapter: vi.fn(async () => structuredClone(chapter)),
    assertLibraryImagePath: vi.fn((path: string) => path),
  };
  const runtime = {
    prepare: vi.fn<typeof runIdeogramLetteringPreview>(async ({ progress }) => {
      progress({ phase: "rendering", completed: 1, total: 1 });
      return [item];
    }),
  };
  const current = { editor: initial };
  const publish = vi.fn<PublishLettering>(
    async (_approved, _backgrounds, assertCurrent) => {
      assertCurrent();
      return {
        chapter,
        pageId: page.id,
        historyTransaction: { transactionId: randomUUID() },
      };
    },
  );
  const context = {
    operations,
    appPaths,
    inpaintingRevisionStore:
      mode === "history" ? new InpaintingRevisionStore() : undefined,
    reportError: vi.fn(),
    getMainWindow: () => current.editor.window,
  };
  registerIdeogramIpc(
    context,
    {
      ...createIdeogramIpcPorts(appPaths, storage),
      publish: mode === "custom" ? publish : undefined,
    },
    native ? undefined : runtime,
  );
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error("Missing " + channel);
    return handler(current.editor.event, ...args);
  });
  const warn = vi.fn();
  const mangaApi = createMangaApi({
    events: initial.events,
    invoke: createContractInvoker({ invoke }),
    getPathForFile: () => "",
    warn,
  });
  vi.stubGlobal("window", { mangaApi });
  return {
    gate,
    operations,
    initial,
    current,
    request,
    approval,
    publish,
    item,
    runtime,
    invoke,
    warn,
    storage,
    page,
    chapter,
    context,
  };
}

function pause() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

function stall(runtime: ReturnType<typeof harness>["runtime"]) {
  const entered = pause(),
    release = pause();
  let job!: Job;
  runtime.prepare.mockImplementationOnce(async (active) => {
    job = active;
    entered.release();
    await release.pending;
    active.signal.throwIfAborted();
    throw new Error("Expected cancellation");
  });
  return { started: entered.pending.then(() => job), done: release.release };
}

async function stagedArtwork(mode: PublisherMode = "custom") {
  const data = harness(mode);
  const { runtime, request, approval, item } = data;
  const erased = {
    rect: { x: 100, y: 200, w: 1, h: 1 },
    dataUrl: item.guide ?? "",
  };
  runtime.prepare.mockImplementationOnce(async ({ progress }) => {
    progress({ phase: "erasing" });
    return [{ ...item, erased, generated: item.guide }];
  });
  const preview = await api.previewIdeogramLettering({
    ...request,
    variant: "ideogram-4.6-q4",
    matchOriginal: true,
    eraseOriginal: true,
  });
  const holdId = randomUUID();
  const commit = {
    requestId: holdId,
    target: request.target,
    blockIds: request.blockIds,
  };
  await api.approveIdeogramLettering({ ...approval, holdId });
  return { ...data, erased, preview, commit };
}

describe("Ideogram trusted IPC and preload", () => {
  it.each(["missing", "history"] as const)(
    "fails closed when the editor cannot re-open a page for a new history entry (%s)",
    async (mode) => {
      const { commit, storage, gate, publish } = await stagedArtwork(mode);
      storage.openChapter.mockClear();
      storage.openChapter.mockRejectedValueOnce(new Error("Page was removed"));
      await expect(api.commitIdeogramLettering(commit)).rejects.toThrow(
        mode === "history" ? /Page was removed/ : /원문 지우기 기록/,
      );
      expect(storage.openChapter).toHaveBeenCalledTimes(
        mode === "history" ? 1 : 0,
      );
      expect(publish).not.toHaveBeenCalled();
      expect(gate.current).toBeNull();
    },
  );

  it("does not publish during a preview or accept an old preview id as a selection id", async () => {
    const { request, approval, publish } = harness();
    await api.previewIdeogramLettering(request);
    await api.cancelIdeogramLettering({ requestId: request.requestId });
    const requestId = randomUUID();
    await api.previewIdeogramLettering({ ...request, requestId });
    await expect(
      api.commitIdeogramLettering({
        target: request.target,
        requestId: request.requestId,
        blockIds: request.blockIds,
      }),
    ).rejects.toThrow();
    await expect(
      api.approveIdeogramLettering({
        ...approval,
        requestId,
        holdId: request.requestId,
      }),
    ).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  });
  it("publishes once from a native selection, never accepting the renderer's pixels or paths", async () => {
    const { publish, erased, preview, commit, initial } = await stagedArtwork();
    expect(publish).not.toHaveBeenCalled();
    expect(initial.frame.send).toHaveBeenCalledWith(
      "ideogram:lettering-progress",
      expect.objectContaining({ phase: "erasing" }),
    );
    expect(preview.items[0].erased).toEqual(erased);
    preview.items[0].erased = undefined;
    await expect(
      api.commitIdeogramLettering({ ...commit, blockIds: ["unknown"] }),
    ).rejects.toThrow();
    await expect(
      api.commitIdeogramLettering({
        ...commit,
        target: { ...commit.target, pageId: randomUUID() },
      }),
    ).rejects.toThrow();
    expect(() =>
      Reflect.apply(api.commitIdeogramLettering, api, [{ ...commit, erased }]),
    ).toThrow();
    expect(() =>
      Reflect.apply(api.commitIdeogramLettering, api, [
        { ...commit, inpaintedImagePath: "page.png" },
      ]),
    ).toThrow();
    expect(publish).not.toHaveBeenCalled();
    const saved = await api.commitIdeogramLettering(commit);
    expect(saved.historyTransaction?.transactionId).toBeTruthy();
    expect(publish.mock.calls[0][1]).toEqual([erased]);
    await expect(api.commitIdeogramLettering(commit)).rejects.toThrow();
    expect(publish).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "navigation", "expiry"] as const)(
    "drops held layers on %s without changing the page",
    async (reason) => {
      vi.useFakeTimers();
      const { commit, initial, publish } = await stagedArtwork();
      if (reason === "cancel")
        await api.cancelIdeogramLettering({ requestId: commit.requestId });
      if (reason === "navigation")
        initial.sender.emit("did-start-navigation", {
          isMainFrame: true,
          isSameDocument: false,
        });
      if (reason === "expiry") await vi.advanceTimersByTimeAsync(61 * 60_000);
      await expect(api.commitIdeogramLettering(commit)).rejects.toThrow();
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("rejects parallel commits and invalidates the pre-write guard on document cancellation", async () => {
    const { publish, commit } = await stagedArtwork();
    const started = pause(),
      waiting = pause();
    publish.mockImplementationOnce(
      async (_approved, _backgrounds, assertCurrent) => {
        started.release();
        await waiting.pending;
        assertCurrent();
        throw new Error("Expected a cancelled guard");
      },
    );
    const pending = api.commitIdeogramLettering(commit);
    await started.pending;
    await expect(api.commitIdeogramLettering(commit)).rejects.toThrow();
    await api.cancelIdeogramLettering({ requestId: commit.requestId });
    waiting.release();
    await expect(pending).rejects.toThrow(/만료/);
    expect(publish).toHaveBeenCalledOnce();
  });
  it("registers preview, approval, commit and cancellation without starting a model", () => {
    const { runtime, storage } = harness();
    expect(
      [...handlers.keys()].filter((key) => key.startsWith("ideogram:")).sort(),
    ).toEqual([
      "ideogram:approve-lettering",
      "ideogram:cancel-lettering",
      "ideogram:commit-lettering",
      "ideogram:preview-lettering",
    ]);
    expect(runtime.prepare).not.toHaveBeenCalled();
    expect(storage.getAppSettings).not.toHaveBeenCalled();
  });

  it("reaches the editor's settings boundary only for a validated native preview", async () => {
    const { request, storage, publish } = harness("custom", true);
    const preview = {
      ...request,
      variant: "ideogram-4.6-q4" as const,
      eraseOriginal: true,
    };
    await expect(
      api.previewIdeogramLettering({
        ...preview,
        requestId: randomUUID(),
        target: { ...request.target, pageId: randomUUID() },
      }),
    ).rejects.toThrow();
    expect(storage.getAppSettings).not.toHaveBeenCalled();
    await expect(api.previewIdeogramLettering(preview)).rejects.toThrow(
      "Unexpected settings read",
    );
    expect(storage.getAppSettings).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  });

  it("refuses another origin, a panel, a same-origin iframe and a detached frame", async () => {
    const { initial, runtime, request } = harness();
    initial.frame.url = "https://invalid.example";
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
    initial.frame.url = rendererUrl;
    initial.event.sender = editor(42).sender;
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
    initial.event.sender = initial.sender;
    initial.event.senderFrame = { ...initial.frame };
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
    initial.event.senderFrame = initial.frame;
    initial.frame.detached = true;
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
    expect(runtime.prepare).not.toHaveBeenCalled();
  });

  it("rejects unknown fields and malformed identities at both ends of the bridge", async () => {
    const { invoke, request, approval, runtime } = harness();
    const overflow = Array.from({ length: 501 }, (_, i) => "b" + i);
    for (const invalid of [
      { requestId: "bad" },
      { seed: -1 },
      { seed: 1.5 },
      { seed: 2 ** 31 },
      { target: { ...request.target, revision: "old" } },
      { target: { ...request.target, imagePath: "outside.png" } },
      { blockIds: [] },
      { blockIds: [""] },
      { blockIds: ["a", "a"] },
      { blockIds: ["a".repeat(201)] },
      { blockIds: overflow },
      { variant: "q8" },
      { q4LowMemory: true },
      { q4LowMemory: false },
      { variant: "ideogram-4.6-q8", q4LowMemory: false },
      { variant: "ideogram-4.6-q8", q4LowMemory: true },
      { variant: "ideogram-4.6-q4", q4LowMemory: "true" },
      { variant: "ideogram-4.6-q4", q4LowMemory: 1 },
      { variant: "ideogram-4.6-q4", q4LowMemory: null },
      { variant: "ideogram-4.6-q4", q4LowMemory: undefined },
      { variant: "ideogram-4.6-q4", ideogramQ4LowMemory: true },
      { guideStyle: "font.ttf" },
      { guideStyle: "myeongjo" },
      { token: "none" },
      { modelPath: "invalid" },
      { prompt: "other" },
      { computeGpuIndex: 0 },
    ]) {
      const value = { ...request, ...invalid };
      expect(() =>
        Reflect.apply(api.previewIdeogramLettering, api, [value]),
      ).toThrow();
      await expect(
        invoke("ideogram:preview-lettering", value),
      ).rejects.toThrow();
    }
    for (const selections of [
      [],
      [...approval.selections, ...approval.selections],
      [{ ...approval.selections[0], dataUrl: "invalid" }],
      [{ blockId: "a", choice: "keep" }],
    ]) {
      await expect(
        invoke("ideogram:approve-lettering", { ...approval, selections }),
      ).rejects.toThrow();
    }
    await expect(
      invoke("ideogram:cancel-lettering", request),
    ).rejects.toThrow();
    expect(runtime.prepare).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "passes the Q4 choice (%s) only to preparation and keeps it out of review and approval",
    async (q4LowMemory) => {
      const { request, runtime, item, approval } = harness();
      const q4 = { ...request, variant: "ideogram-4.6-q4" as const };
      const preview = await api.previewIdeogramLettering({
        ...q4,
        q4LowMemory,
      });
      expect(runtime.prepare.mock.calls[0][0].request).toStrictEqual({
        ...q4,
        q4LowMemory,
      });
      expect(preview).toEqual({ ...q4, items: [item] });
      expect(preview).not.toHaveProperty("q4LowMemory");
      expect(
        ipcInvokeContracts.previewIdeogramLettering.result.safeParse({
          ...preview,
          q4LowMemory,
        }).success,
      ).toBe(false);
      expect(() =>
        Reflect.apply(api.approveIdeogramLettering, api, [
          { ...approval, q4LowMemory },
        ]),
      ).toThrow();
      const approved = await api.approveIdeogramLettering(approval);
      expect(approved.patches[0].generatedLettering.dataUrl).toBe(item.guide);
      expect(approved.patches[0].generatedLettering).not.toHaveProperty(
        "q4LowMemory",
      );
    },
  );

  it("validates result membership, progress payloads and stale listener cleanup", async () => {
    const { request, initial, item, warn, approval, storage } = harness();
    const listener = vi.fn();
    const off = api.onIdeogramLetteringProgress(listener);
    const result = await api.previewIdeogramLettering(request);
    expect(storage.assertLibraryImagePath).toHaveBeenCalledTimes(2);
    expect(storage.getAppSettings).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith({
      requestId: request.requestId,
      phase: "rendering",
      completed: 1,
      total: 1,
    });
    const channel = ipcEventContracts.ideogramLetteringProgress.channel;
    initial.events.emit(
      channel,
      {},
      { requestId: request.requestId, phase: "rendering", prompt: "unsafe" },
    );
    expect(warn).toHaveBeenCalledOnce();
    off();
    expect(initial.events.listenerCount(channel)).toBe(0);
    const schema = ipcInvokeContracts.previewIdeogramLettering.result;
    for (const patch of [
      { guide: "file:///bad" },
      { blockId: "other" },
      { generated: item.guide },
      { private: true },
    ])
      expect(
        schema.safeParse({ ...result, items: [{ ...item, ...patch }] }).success,
      ).toBe(false);
    result.items[0].guide = "changed";
    const approved = await api.approveIdeogramLettering(approval);
    expect(approved.patches[0].generatedLettering.dataUrl).toBe(item.guide);
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
  });

  it("delivers only typed GPU wait reasons for the active preview without mixing download data", async () => {
    const { request, runtime, item, warn, initial } = harness();
    const listener = vi.fn();
    const off = api.onIdeogramLetteringProgress(listener);
    const counts = { completed: 0, total: 1 };
    const waits = ["memory", "inference", "telemetry"] as const;
    runtime.prepare.mockImplementationOnce(async ({ progress }) => {
      for (const gpuWaitReason of waits)
        progress({ phase: "waiting", gpuWaitReason, ...counts });
      progress({ phase: "rendering", ...counts });
      return [item];
    });
    const { requestId } = request;
    await api.previewIdeogramLettering({
      ...request,
      variant: "ideogram-4.6-q4",
    });
    expect(listener.mock.calls).toEqual([
      [{ requestId, phase: "preparing" }],
      ...waits.map((gpuWaitReason) => [
        { requestId, phase: "waiting", gpuWaitReason, ...counts },
      ]),
      [{ requestId, phase: "rendering", ...counts }],
    ]);
    const waiting = { requestId, phase: "waiting", gpuWaitReason: "memory" };
    for (const patch of [
      { gpuWaitReason: undefined },
      { gpuWaitReason: "ready" },
      { phase: "rendering" },
      { phase: "downloading" },
      { progressBytes: 1 },
      { detail: "private" },
    ])
      initial.events.emit(
        ipcEventContracts.ideogramLetteringProgress.channel,
        {},
        { ...waiting, ...patch },
      );
    expect(warn).toHaveBeenCalledTimes(6);
    expect(listener).toHaveBeenCalledTimes(5);
    off();
    await api.cancelIdeogramLettering({ requestId });
  });

  it("drops an incomplete Q4 review before retrying the same seed with the other profile", async () => {
    const { request, runtime, approval } = harness();
    const q4 = { ...request, variant: "ideogram-4.6-q4" as const };
    runtime.prepare.mockResolvedValueOnce([]);
    await expect(
      api.previewIdeogramLettering({ ...q4, q4LowMemory: true }),
    ).rejects.toThrow(/누락/);
    const next = { ...q4, requestId: randomUUID() };
    const preview = await api.previewIdeogramLettering({
      ...next,
      q4LowMemory: false,
    });
    expect(preview).toMatchObject(next);
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
    await api.cancelIdeogramLettering({ requestId: next.requestId });
  });

  it("discards an undeliverable review so the next request can use another guide", async () => {
    const { request, item, runtime } = harness();
    runtime.prepare.mockResolvedValueOnce([{ ...item, hollow: true }]);
    await expect(
      api.previewIdeogramLettering({ ...request, guideStyle: "current" }),
    ).rejects.toThrow(/미리보기 결과/);
    const next = {
      ...request,
      requestId: randomUUID(),
      guideStyle: "myeongjo-bold" as const,
    };
    await expect(api.previewIdeogramLettering(next)).resolves.toMatchObject(
      next,
    );
    await api.cancelIdeogramLettering({ requestId: next.requestId });
  });

  it("binds a retry seed or a hollow-stroke warning to a valid generated candidate only", () => {
    const { request, item } = harness();
    const schema = ipcInvokeContracts.previewIdeogramLettering.result;
    const valid = (fields: object) =>
      schema.safeParse({
        ...request,
        variant: "ideogram-4.6-q4",
        items: [{ ...item, generated: item.guide, ...fields }],
      }).success;
    expect(valid({ retrySeed: 0 })).toBe(true);
    expect(valid({ retrySeed: 2 ** 31 - 1 })).toBe(true);
    expect(valid({ hollow: true })).toBe(true);
    for (const patch of [
      { retrySeed: 2 ** 31 },
      { retrySeed: -1 },
      { retrySeed: 1.5 },
      { retrySeed: 84, hollow: true },
      { hollow: "true" },
      { generated: undefined, hollow: true },
      { generated: undefined, retrySeed: 84 },
    ])
      expect(valid(patch)).toBe(false);
  });
});

describe("Ideogram window and page ownership", () => {
  it("checks saved chapter, page, revision and block identity before any preparation", async () => {
    const { request, runtime, storage, chapter, page } = harness();
    const preview = (patch = {}) =>
      api.previewIdeogramLettering({
        ...request,
        requestId: randomUUID(),
        ...patch,
      });
    await expect(preview({ blockIds: ["missing"] })).rejects.toThrow();
    await expect(
      preview({ target: { ...request.target, pageId: randomUUID() } }),
    ).rejects.toThrow();
    storage.openChapter.mockResolvedValueOnce({ ...chapter, id: randomUUID() });
    await expect(preview()).rejects.toThrow();
    page.blocks.push(page.blocks[0]);
    await expect(preview()).rejects.toThrow(/중복/);
    page.blocks.pop();
    page.blocks[0].fontSizePx++;
    await expect(preview()).rejects.toThrow(/변경/);
    expect(runtime.prepare).not.toHaveBeenCalled();
  });

  it("reopens the current page on approval and refuses an edit or a duplicate approval", async () => {
    const { request, approval, page, storage, chapter, gate } = harness();
    await api.previewIdeogramLettering(request);
    expect(gate.activities).toEqual([]);
    const entered = pause(),
      finish = pause();
    storage.openChapter.mockImplementationOnce(async () => {
      entered.release();
      await finish.pending;
      return structuredClone(chapter);
    });
    const pending = api.approveIdeogramLettering(approval);
    await entered.pending;
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
    page.blocks[0].translatedText += "!";
    finish.release();
    await expect(pending).rejects.toThrow(/변경/);
    expect(gate.activities).toEqual([]);
    expect(storage.openChapter).toHaveBeenCalledTimes(3);
  });

  it("refuses to transfer approval or cancellation to a replacement editor", async () => {
    const { request, approval, current, initial } = harness();
    await api.previewIdeogramLettering(request);
    current.editor = editor(43);
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
    await api.cancelIdeogramLettering({ requestId: request.requestId });
    current.editor = initial;
    await expect(
      api.approveIdeogramLettering(approval),
    ).resolves.toHaveProperty("patches");
  });

  it("expires a review on a full reload and ignores subframe navigation", async () => {
    const { request, initial, approval } = harness();
    await api.previewIdeogramLettering(request);
    const navigate = (isMainFrame: boolean, isSameDocument: boolean) =>
      initial.sender.emit("did-start-navigation", {
        isMainFrame,
        isSameDocument,
      });
    navigate(false, false);
    navigate(true, true);
    expect(initial.sender.listenerCount("destroyed")).toBe(1);
    navigate(true, false);
    expect(initial.sender.listenerCount("destroyed")).toBe(0);
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
  });

  it("reclaims stale reviews and does not silently approve after timeout", async () => {
    vi.useFakeTimers();
    const { request, approval } = harness();
    await api.previewIdeogramLettering(request);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow();
  });

  it("discards a finished preview if its deadline passes before delivery", async () => {
    vi.useFakeTimers();
    const { request, approval, operations, gate } = harness();
    const unsubscribe = operations.subscribeActivity(({ status }) => {
      if (status === "completed") vi.advanceTimersByTime(15 * 60_000);
    });
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow(/초과/);
    unsubscribe();
    await expect(api.approveIdeogramLettering(approval)).rejects.toThrow(
      /만료/,
    );
    expect(gate.activities).toEqual([]);
    const next = { ...request, requestId: randomUUID() };
    await expect(api.previewIdeogramLettering(next)).resolves.toMatchObject(
      next,
    );
    await api.cancelIdeogramLettering({ requestId: next.requestId });
  });
});

describe("Ideogram model reservation and cancellation", () => {
  it("blocks a queued model or a page write, while the guide stays independent of a busy GPU", async () => {
    const { request, runtime, gate, operations } = harness();
    const held = operations.begin({
      id: "model-removal",
      kind: "model-removal",
      mutatesLibrary: false,
      resources: [modelRuntimeResource(true)],
    });
    await expect(
      api.previewIdeogramLettering({ ...request, variant: "ideogram-4.6-q4" }),
    ).rejects.toThrow(/APP_ACTIVITY_BUSY/);
    expect(runtime.prepare).not.toHaveBeenCalled();
    const fresh = { ...request, requestId: randomUUID() };
    await api.previewIdeogramLettering(fresh);
    await api.cancelIdeogramLettering({ requestId: fresh.requestId });
    held.finish();
    const { chapterId, pageId } = request.target;
    const page = gate.acquire({
      id: "save",
      category: "job",
      kind: "save",
      mutatesLibrary: true,
      blocksQuit: true,
      resources: [pageContentResource(chapterId, pageId)],
    });
    await expect(
      api.previewIdeogramLettering({ ...request, requestId: randomUUID() }),
    ).rejects.toThrow(/APP_ACTIVITY_BUSY/);
    page.release();
  });

  it.each([
    "modal",
    "status",
    "quit",
    "destroyed",
    "render-process-gone",
    "reload",
    "timeout",
  ])(
    "holds the exclusive lease until native cleanup settles after %s",
    async (reason) => {
      if (reason === "timeout") vi.useFakeTimers();
      const { gate, operations, runtime, request, initial } = harness();
      const control = stall(runtime);
      const pending = api.previewIdeogramLettering({
        ...request,
        variant: "ideogram-4.6-q8",
      });
      const active = await control.started;
      const { chapterId, pageId } = request.target;
      active.progress({
        phase: "downloading",
        progressBytes: 1,
        progressTotalBytes: 5,
        progressPercent: 0.2,
      });
      expect(
        AppOperationActivityEventSchema.parse(operations.currentActivity),
      ).toMatchObject({
        kind: "ideogram-lettering",
        progressCurrent: 1,
        progressTotal: 5,
        progressUnit: "bytes",
      });
      await expect(
        api.previewIdeogramLettering({ ...request, requestId: randomUUID() }),
      ).rejects.toThrow();
      await api.cancelIdeogramLettering({ requestId: randomUUID() });
      expect(active.signal.aborted).toBe(false);
      let cancellation: Promise<unknown> | undefined;
      if (reason === "modal")
        cancellation = api.cancelIdeogramLettering({
          requestId: request.requestId,
        });
      else if (reason === "status")
        expect(operations.requestCancel(operations.current?.id ?? "")).toBe(
          true,
        );
      else if (reason === "quit")
        cancellation = operations.abortCurrentAndWait("quit");
      else if (reason === "reload")
        initial.sender.emit("did-start-navigation", {
          isMainFrame: true,
          isSameDocument: false,
        });
      else if (reason === "timeout")
        await vi.advanceTimersByTimeAsync(15 * 60_000);
      else initial.sender.emit(reason);
      await Promise.resolve();
      expect(active.signal.aborted).toBe(true);
      const deliveries = initial.frame.send.mock.calls.length;
      active.progress({ phase: "rendering", completed: 1, total: 1 });
      expect(initial.frame.send).toHaveBeenCalledTimes(deliveries);
      for (const resource of [
        modelRuntimeResource(false),
        modelRuntimeResource(true),
        pageContentResource(chapterId, pageId),
        libraryStructureResource("chapter", chapterId),
      ])
        expect(() => gate.assertAvailable([resource])).toThrow(
          /APP_ACTIVITY_BUSY/,
        );
      control.done();
      await expect(pending).rejects.toThrow(
        reason === "timeout" ? /초과/ : /abort|취소/i,
      );
      await cancellation;
      expect(gate.activities).toEqual([]);
      expect(operations.hasActive).toBe(false);
    },
  );

  it.each([
    ["status", "Ideogram cancellation failed"],
    ["reload", "Ideogram preview disposal failed"],
  ])(
    "keeps the page reserved until cleanup if abort delivery fails on %s",
    async (source, diagnostic) => {
      const { request, runtime, operations, initial, context, gate, approval } =
        harness();
      const control = stall(runtime);
      // Node can deliver abort without calling signal.dispatchEvent.
      // Fail at the controller boundary after the real signal has fired.
      let failOn: AbortSignal | undefined;
      vi.stubGlobal(
        "AbortController",
        class extends AbortController {
          override abort(reason?: unknown) {
            super.abort(reason);
            if (this.signal === failOn) {
              failOn = undefined;
              throw new Error("Worker cancellation channel closed");
            }
          }
        },
      );
      const pending = api.previewIdeogramLettering(request);
      const { signal } = await control.started;
      failOn = signal;
      if (source === "status")
        expect(operations.requestCancel(operations.current?.id ?? "")).toBe(
          true,
        );
      else
        initial.sender.emit("did-start-navigation", {
          isMainFrame: true,
          isSameDocument: false,
        });
      expect(signal.aborted).toBe(true);
      const { chapterId, pageId } = request.target;
      expect(() =>
        gate.assertAvailable([pageContentResource(chapterId, pageId)]),
      ).toThrow(/APP_ACTIVITY_BUSY/);
      control.done();
      await expect(pending).rejects.toThrow(/abort|취소/i);
      expect(context.reportError).toHaveBeenCalledExactlyOnceWith(diagnostic);
      expect(gate.activities).toEqual([]);
      await expect(api.approveIdeogramLettering(approval)).rejects.toThrow(
        /만료/,
      );
      const next = { ...request, requestId: randomUUID() };
      await expect(api.previewIdeogramLettering(next)).resolves.toMatchObject(
        next,
      );
      await api.cancelIdeogramLettering({ requestId: next.requestId });
      initial.sender.emit("destroyed");
      expect(initial.sender.listenerCount("did-start-navigation")).toBe(0);
    },
  );

  it("drops progress after renderer loss and allows a fresh preview after a failed worker", async () => {
    const { runtime, request, initial, gate, context } = harness();
    initial.frame.send.mockImplementationOnce(() => {
      throw new Error("gone");
    });
    await expect(api.previewIdeogramLettering(request)).rejects.toThrow();
    expect(context.reportError).toHaveBeenCalledOnce();
    expect(runtime.prepare).not.toHaveBeenCalled();
    runtime.prepare.mockRejectedValueOnce(new Error("worker failed"));
    const preview = () =>
      api.previewIdeogramLettering({ ...request, requestId: randomUUID() });
    await expect(preview()).rejects.toThrow("worker failed");
    expect(gate.activities).toEqual([]);
    const value = await preview();
    await api.cancelIdeogramLettering({ requestId: value.requestId });
    expect(gate.activities).toEqual([]);
  });
});
