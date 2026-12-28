import { describe, expect, it, vi } from "vitest";
import { eraseMcpPage } from "../src/main/mcp/mcpErasureAdapter";
import { createPageRevision } from "../src/shared/pageRevision";
import {
  createInpaintingRuntimeHarness,
  makeChapter,
  makeContext,
  makePage,
  createDeferred,
} from "./inpaintingSelectionJobFixtures";

vi.mock("electron", () => ({ app: { isPackaged: false }, nativeImage: {} }));

function fixture(autoAcknowledge = true) {
  const page = makePage("page", "page.png");
  const chapters = new Map([
    ["chapter", makeChapter("chapter", "work", [page])],
  ]);
  const harness = createInpaintingRuntimeHarness(chapters);
  const save = harness.runtime.savePages;
  harness.runtime.savePages = vi.fn(async (id, pages, options, guard) => {
    guard?.();
    return save(id, pages, options);
  });
  const editing = {
    assertWritable: vi.fn(async () => {}),
    assertClean: vi.fn(async () => {}),
    notifySaved: vi.fn(),
  };
  const controller = new AbortController();
  const operation = {
    id: "receipt",
    signal: controller.signal,
    assertAuthorized: vi.fn(() => controller.signal.throwIfAborted()),
    progress: vi.fn(),
  };
  const app = makeContext(vi.fn());
  app.jobs.pageHandoffs.subscribe(() => {
    for (const page of app.jobs.pageHandoffs.activities)
      if (autoAcknowledge && page.phase === "finishing-edits" && page.requestId)
        app.jobs.pageHandoffs.respond({ requestId: page.requestId });
  });
  const target = {
    chapterId: "chapter",
    pageId: "page",
    revision: createPageRevision(page),
    requestId: "request",
  };
  return {
    page,
    chapters,
    harness,
    editing,
    controller,
    operation,
    app,
    target,
  };
}
describe("MCP uses the existing app erasure job", () => {
  it.each(["aot-inpainting", "flux-klein", "ideogram-4.6-q4"] as const)(
    "selects %s for just this job without changing saved settings",
    async (localModel) => {
      const f = fixture();
      const settings = await f.harness.runtime.getSettings(f.app.appPaths);
      settings.inpainting = {
        ...settings.inpainting,
        ideogramQ4LowMemory: true,
      };
      const before = structuredClone(settings);
      f.harness.runtime.getSettings = async () => settings;
      await eraseMcpPage(
        f.app,
        f.editing,
        { ...f.target, localModel },
        f.operation,
        f.harness.runtime,
      );
      expect(f.harness.acquireEngine).toHaveBeenCalledWith(
        expect.objectContaining({
          model: localModel,
          ideogramQ4LowMemory: true,
        }),
      );
      expect(settings).toEqual(before);
      expect(f.harness.releaseEngine).toHaveBeenCalledOnce();
    },
  );
  it("routes explicitly selected Codex erasure through native ownership without a local engine or layout", async () => {
    const f = fixture();
    const settings = await f.harness.runtime.getSettings(f.app.appPaths);
    f.harness.runtime.getSettings = async () => ({
      ...settings,
      codex: { ...settings.codex, imageModel: "gpt-6-astra" },
    });
    const release = vi.fn(async () => {});
    const codex = vi.fn(async () => ({
      engine: {
        model: "codex" as const,
        backend: "imagegen" as const,
        runtimePath: "codex",
        runRootDir: "test",
        inpaint: f.harness.runEngine,
        dispose: release,
      },
      release,
    }));
    f.harness.runtime.acquireCodexEngine = codex;
    f.harness.runtime.reviewImages = async (_input, run) => run();
    const layout = vi.fn();
    f.harness.runtime.createBubbleLayoutRunner = layout;
    const before = structuredClone(f.page.blocks);
    const result = await eraseMcpPage(
      f.app,
      f.editing,
      {
        ...f.target,
        engine: "codex",
        expectedModel: "gpt-6-astra",
        allowExternalProcessing: true,
      },
      f.operation,
      f.harness.runtime,
    );
    expect(result).toMatchObject({
      status: "completed",
      engine: "codex",
      pagesChanged: 1,
    });
    expect(codex).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(f.harness.acquireEngine).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
    expect(f.chapters.get("chapter")?.pages[0].blocks).toEqual(before);
    expect(f.app.jobs.current).toBeNull();
  });
  it("refuses an unapproved or mismatched Codex controller before starting any job", async () => {
    const f = fixture();
    const codex = vi.fn();
    f.harness.runtime.acquireCodexEngine = codex;
    for (const external of [false, true]) {
      await expect(
        eraseMcpPage(
          f.app,
          f.editing,
          {
            ...f.target,
            engine: "codex",
            expectedModel: "unknown",
            allowExternalProcessing: external,
          },
          f.operation,
          f.harness.runtime,
        ),
      ).rejects.toThrow();
    }
    expect(codex).not.toHaveBeenCalled();
    expect(f.harness.acquireEngine).not.toHaveBeenCalled();
    expect(f.harness.runtime.savePages).not.toHaveBeenCalled();
  });
  it("prepares local FLUX masks without committing layout or invoking Codex", async () => {
    const f = fixture();
    const codex = vi.fn();
    const runPage = vi.fn(async () => ({ patches: [] }));
    const layout = vi.fn(() => ({ runPage }));
    f.harness.runtime.acquireCodexEngine = codex;
    f.harness.runtime.createBubbleLayoutRunner = layout;
    const before = structuredClone(f.page.blocks);
    const result = await eraseMcpPage(
      f.app,
      f.editing,
      f.target,
      f.operation,
      f.harness.runtime,
    );
    expect(result).toMatchObject({
      status: "completed",
      pagesChanged: 1,
      performed: ["erase-original"],
    });
    expect(f.harness.acquireEngine).toHaveBeenCalledTimes(1);
    expect(f.harness.inpaintPatternPage).toHaveBeenCalledTimes(1);
    expect(f.harness.releaseEngine).toHaveBeenCalledTimes(1);
    expect(codex).not.toHaveBeenCalled();
    expect(layout).toHaveBeenCalledOnce();
    expect(runPage).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceEraseMask: true,
        includeTypographySegmentation: true,
      }),
    );
    expect(f.chapters.get("chapter")?.pages[0].blocks).toEqual(before);
    expect(f.editing.assertClean).toHaveBeenCalled();
    expect(f.app.jobs.current).toBeNull();
    expect(JSON.stringify(result)).not.toContain("C:");
  });
  it("rejects stale revisions before acquiring an engine", async () => {
    const f = fixture();
    f.page.blocks[0].translatedText = "new manual text";
    await expect(
      eraseMcpPage(f.app, f.editing, f.target, f.operation, f.harness.runtime),
    ).rejects.toThrow();
    expect(f.harness.acquireEngine).not.toHaveBeenCalled();
    expect(f.harness.runtime.savePages).not.toHaveBeenCalled();
  });
  it("rechecks authorization after processing and leaves saved data untouched", async () => {
    const f = fixture();
    f.harness.inpaintPatternPage.mockImplementationOnce(async (page) => {
      f.operation.assertAuthorized.mockImplementation(() => {
        throw new Error("revoked");
      });
      return {
        page: { ...page, inpaintedImagePath: "not-saved.png" },
        blocksErased: 1,
      };
    });
    await expect(
      eraseMcpPage(f.app, f.editing, f.target, f.operation, f.harness.runtime),
    ).rejects.toThrow();
    expect(
      f.chapters.get("chapter")?.pages[0].inpaintedImagePath,
    ).toBeUndefined();
    expect(f.app.jobs.current).toBeNull();
  });
  it("cancels only the native job acquired by this request", async () => {
    const f = fixture();
    const entered = createDeferred<void>();
    f.harness.inpaintPatternPage.mockImplementationOnce(
      async (_page, options) => {
        entered.resolve();
        await new Promise<void>((resolve) =>
          options?.signal?.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        options?.signal?.throwIfAborted();
        throw new Error("expected cancellation");
      },
    );
    const pending = eraseMcpPage(
      f.app,
      f.editing,
      f.target,
      f.operation,
      f.harness.runtime,
    );
    await entered.promise;
    f.controller.abort();
    const result = await pending;
    expect(result.status).toBe("cancelled");
    expect(f.harness.releaseEngine).toHaveBeenCalledTimes(1);
    expect(f.app.jobs.current).toBeNull();
  });
});

it("passes a single block selector to the existing page-pattern engine without altering other blocks", async () => {
  const f = fixture();
  f.page.blocks.push({
    ...f.page.blocks[0],
    id: "second-block",
    translatedText: "untouched",
  });
  f.target.revision = createPageRevision(f.page);
  const before = structuredClone(f.page.blocks);
  const history = vi.fn();
  const result = await eraseMcpPage(
    f.app,
    f.editing,
    { ...f.target, blockId: "second-block" },
    f.operation,
    f.harness.runtime,
    history,
  );
  expect(history).toHaveBeenCalledTimes(1);
  expect(history.mock.calls[0][0].transactionId).toBeTruthy();
  expect(result).not.toHaveProperty("historyTransaction");
  expect(result).toMatchObject({
    status: "completed",
    blockId: "second-block",
  });
  expect(f.harness.inpaintPatternPage).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ blockId: "second-block" }),
  );
  expect(f.chapters.get("chapter")?.pages[0].blocks).toEqual(before);
});
it.each(["missing", "excluded"])(
  "rejects a %s selected block before acquiring the model",
  async (reason) => {
    const f = fixture();
    const blockId = reason === "missing" ? "absent" : f.page.blocks[0].id;
    if (reason === "excluded") f.page.blocks[0].inpaintExcluded = true;
    f.target.revision = createPageRevision(f.page);
    await expect(
      eraseMcpPage(
        f.app,
        f.editing,
        { ...f.target, blockId },
        f.operation,
        f.harness.runtime,
      ),
    ).rejects.toThrow();
    expect(f.harness.acquireEngine).not.toHaveBeenCalled();
    expect(f.harness.runtime.savePages).not.toHaveBeenCalled();
  },
);

it("acquires the MCP target before loading its model and retains it through native release", async () => {
  const f = fixture(false);
  const cleaning = createDeferred<void>();
  const finish = createDeferred<void>();
  const acquire = f.harness.runtime.acquireEngine;
  f.harness.runtime.acquireEngine = async (options) => {
    const lease = await acquire(options);
    return {
      ...lease,
      release: async () => {
        await lease.release();
        cleaning.resolve();
        await finish.promise;
      },
    };
  };
  const task = eraseMcpPage(
    f.app,
    f.editing,
    f.target,
    f.operation,
    f.harness.runtime,
  );
  await vi.waitFor(() =>
    expect(f.app.jobs.pageHandoffs.activities[0]?.phase).toBe(
      "finishing-edits",
    ),
  );
  expect(f.harness.acquireEngine).not.toHaveBeenCalled();
  const requestId = f.app.jobs.pageHandoffs.activities[0].requestId;
  if (!requestId) throw new Error("Missing handoff");
  f.app.jobs.pageHandoffs.respond({ requestId });
  await cleaning.promise;
  expect(() =>
    f.app.jobs.gate.assertAvailable([
      { kind: "page-content", scope: "chapter/page", access: "write" },
    ]),
  ).toThrow();
  expect(() =>
    f.app.jobs.gate.assertAvailable([
      { kind: "page-content", scope: "chapter/other", access: "write" },
    ]),
  ).not.toThrow();
  expect(() =>
    f.app.jobs.gate.assertAvailable([
      { kind: "model-runtime", scope: "*", access: "write" },
    ]),
  ).toThrow();
  finish.resolve();
  await expect(task).resolves.toMatchObject({ status: "completed" });
  expect(f.app.jobs.gate.activities).toEqual([]);
});

it("does not load a model when cancellation arrives during the page handoff", async () => {
  const f = fixture(false);
  const task = eraseMcpPage(
    f.app,
    f.editing,
    f.target,
    f.operation,
    f.harness.runtime,
  );
  await vi.waitFor(() =>
    expect(f.app.jobs.pageHandoffs.activities[0]?.phase).toBe(
      "finishing-edits",
    ),
  );
  f.controller.abort();
  await expect(task).resolves.toMatchObject({
    status: "cancelled",
    pagesChanged: 0,
  });
  expect(f.harness.acquireEngine).not.toHaveBeenCalled();
  expect(f.harness.runtime.savePages).not.toHaveBeenCalled();
  expect(f.app.jobs.all).toEqual([]);
});
