import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { expect, it, onTestFinished, vi } from "vitest";
import type { McpOperationExecutor } from "../src/main/application/mcpOperationService";
import type { BubbleLayoutRunner } from "../src/main/inpainting/bubbleLayoutRunner";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import type { InpaintingJobRuntime } from "../src/main/jobs/inpaintingJobRuntime";
import type { ChapterSnapshot } from "../src/shared/libraryTypes";
import { createPageRevision } from "../src/shared/pageRevision";
import { workflowFixture } from "./mcpWorkflow.fixture";

const erase = [{ kind: "erase" as const, allowAssetDownloads: true as const }];
const models = [
  "qwen-image-2.1",
  "ideogram-4.6-q4",
  "ideogram-4.6-q8",
  "flux-klein",
] as const;

// Keep native MCP admission, handoffs, evidence, model workload, page saves
// and reconciliation. Only the inference boundaries use deterministic doubles.
async function fixture(model: (typeof models)[number] = "qwen-image-2.1") {
  const execute = vi.fn<McpOperationExecutor>();
  const f = await workflowFixture(execute);
  onTestFinished(f.close);
  const chapter: ChapterSnapshot = JSON.parse(
    await readFile(f.chapterPath, "utf8"),
  );
  for (const page of chapter.pages) delete page.maskProvenance;
  const saveInput = () => writeFile(f.chapterPath, JSON.stringify(chapter));
  await saveInput();
  const { eraseMcpPage } = await import("../src/main/mcp/mcpErasureAdapter");
  const { productionInpaintingJobRuntime } =
    await import("../src/main/jobs/inpaintingJobRuntime");
  const { acquireInpaintingEngine } =
    await import("../src/main/inpainting/inpaintingEnginePool");
  const calls: string[] = [];
  const detector = layout(calls);
  const pool = nativePool(model, calls);
  f.settings.inpainting = { ...f.settings.inpainting, model };
  const inpaint = vi.fn<InpaintingJobRuntime["inpaintPatternPage"]>(
    async (page) => {
      calls.push("erase:" + page.id);
      return {
        page,
        blocksErased: page.blocks.length,
        erasedBlockIds: page.blocks.map((b) => b.id),
      };
    },
  );
  const runtime: InpaintingJobRuntime = {
    ...productionInpaintingJobRuntime,
    getSettings: async () => f.settings,
    acquireEngine: (options) => acquireInpaintingEngine(options, pool),
    createBubbleLayoutRunner: detector.create,
    disposeBubbleLayoutSessions: async () => true,
    inpaintPatternPage: inpaint,
    emitEvent: (jobs, _window, event) => jobs.updateLastEvent(event.id, event),
    logError: vi.fn(),
  };
  const dispatch: McpOperationExecutor = (target, operation) =>
    eraseMcpPage(
      f.app,
      { ...f.editing, assertClean: async () => {} },
      target,
      operation,
      runtime,
    );
  execute.mockImplementation(dispatch);
  return {
    ...f,
    chapter,
    saveInput,
    execute,
    dispatch,
    calls,
    detector,
    inpaint,
  };
}

function nativePool(model: (typeof models)[number], calls: string[]) {
  const engine: InpaintingEngine = {
    model,
    backend: "fixture",
    runtimePath: "",
    runRootDir: "",
    inpaint: vi.fn(),
    dispose: vi.fn(),
  };
  const acquire = async () => {
    calls.push("open");
    return {
      engine,
      release: async () => {
        calls.push("close");
      },
    };
  };
  const dispose = async () => false;
  return {
    qwen: { acquire, dispose },
    acquireIdeogram: acquire,
    acquireFlux: acquire,
    acquireKoharu: acquire,
    disposeFlux: dispose,
    disposeKoharu: dispose,
    totalMemoryBytes: () => 32 * 1024 ** 3,
  };
}

function layout(calls: string[]) {
  const preparePages = vi.fn<NonNullable<BubbleLayoutRunner["preparePages"]>>(
    async (pages, signal, onProgress) => {
      for (const [index, page] of pages.entries()) {
        signal.throwIfAborted();
        onProgress?.(page, index);
        calls.push("detect:" + page.id);
      }
      calls.push("detector released");
    },
  );
  const dispose = vi.fn(async () => {
    calls.push("discard");
  });
  const runPage = vi.fn<BubbleLayoutRunner["runPage"]>(async ({ page }) => {
    calls.push("read:" + page.id);
    return { patches: [] };
  });
  const create = vi.fn<
    NonNullable<InpaintingJobRuntime["createBubbleLayoutRunner"]>
  >(() => ({ preparePages, runPage, dispose }));
  return { create, preparePages, runPage, dispose };
}

it.each(models)(
  "prepares all cold originals before the one %s lease",
  async (model) => {
    const f = await fixture(model);
    const { id } = await f.prepare(erase);
    await f.run(id);
    expect((await f.done(id)).status, JSON.stringify(f.errors)).toBe(
      "completed",
    );
    expect(f.calls).toEqual([
      "detect:page",
      "detect:second",
      "detector released",
      "open",
      "read:page",
      "erase:page",
      "read:second",
      "erase:second",
      "discard",
      "close",
    ]);
    expect(f.detector.create).toHaveBeenCalledOnce();
    expect(!!f.detector.create.mock.calls[0][0].prepareQwenContext).toBe(
      model !== "flux-klein",
    );
    expect(f.handoffPages).toEqual(["page", "second"]);
    expect(f.editing.notifySaved).toHaveBeenCalledTimes(2);
    expect(f.app.jobs.all).toEqual([]);
  },
);

it("leaves individual MCP calls page-local with independent model cleanup", async () => {
  const f = await fixture();
  for (const page of f.chapter.pages) {
    const receipt = (await f.invoke("carrot_run_page_erasure", {
      chapterId: f.chapter.id,
      pageId: page.id,
      revision: createPageRevision(page),
      requestId: randomUUID(),
    })) as { jobId: string };
    const job = await f
      .current()
      .operations.waitForCompletion(
        receipt.jobId,
        f.owner,
        new AbortController().signal,
      );
    expect(job.status).toBe("completed");
    expect(f.detector.preparePages.mock.lastCall?.[0].map((p) => p.id)).toEqual(
      [page.id],
    );
    expect(f.calls.slice(-2)).toEqual(["close", "discard"]);
  }
  expect(f.detector.create).toHaveBeenCalledTimes(2);
});

it.each([0, 1])(
  "skips excluded page %i without prefetch or handoff",
  async (index) => {
    const f = await fixture();
    for (const b of f.chapter.pages[index].blocks) b.inpaintExcluded = true;
    await f.saveInput();
    const { id } = await f.prepare(erase);
    await f.run(id);
    const done = await f.done(id);
    expect(done.status).toBe("completed");
    expect(done.steps[index].outcome).toBe("no_eligible_erasure_blocks");
    expect(f.detector.preparePages.mock.calls[0][0].map((p) => p.id)).toEqual([
      f.chapter.pages[1 - index].id,
    ]);
    expect(f.handoffPages).toEqual([f.chapter.pages[1 - index].id]);
  },
);

it("rejects a mismatched child attempt before touching the detector", async () => {
  const f = await fixture();
  f.execute.mockImplementationOnce((target, op) =>
    f.dispatch({ ...target, requestId: randomUUID() }, op),
  );
  const { id } = await f.prepare(erase);
  await f.run(id);
  expect((await f.done(id)).status).toBe("failed");
  expect(f.calls).toEqual([]);
  expect(f.detector.create).not.toHaveBeenCalled();
  expect(f.app.jobs.all).toEqual([]);
});

it("stops on revoked authorization between originals and releases the batch", async () => {
  const f = await fixture();
  const { id, version } = await f.prepare(erase);
  const caller = f.auth();
  f.detector.preparePages.mockImplementationOnce(
    async (pages, _signal, check) => {
      check?.(pages[0], 0);
      caller.assertJobAuthorized.mockImplementation(() => {
        throw Error("revoked");
      });
      check?.(pages[1], 1);
      f.calls.push("unexpected second detection");
    },
  );
  await f.invoke(
    "carrot_run_workflow",
    { id, version, requestId: randomUUID() },
    caller,
  );
  expect((await f.done(id)).status).toBe("failed");
  expect(f.calls).toEqual(["discard"]);
  expect(f.editing.notifySaved).not.toHaveBeenCalled();
});

it("waits for cancellation cleanup without starting a model or saving any page", async () => {
  const f = await fixture();
  const { id } = await f.prepare(erase);
  const before = await readFile(f.chapterPath);
  f.detector.preparePages.mockImplementationOnce(async (_, signal) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    signal.throwIfAborted();
  });
  let finish!: () => void;
  const closing = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.detector.dispose.mockImplementationOnce(() => closing);
  await f.run(id);
  try {
    await vi.waitFor(() =>
      expect(f.detector.preparePages).toHaveBeenCalledOnce(),
    );
    await f.invoke("carrot_cancel_workflow", { id });
    await vi.waitFor(() => expect(f.detector.dispose).toHaveBeenCalledOnce());
    expect(f.app.jobs.hasActive).toBe(true);
  } finally {
    finish();
  }
  expect((await f.done(id)).status).toBe("cancelled");
  expect(f.calls).toEqual([]);
  expect(f.app.jobs.all).toEqual([]);
  expect(await readFile(f.chapterPath)).toEqual(before);
});

it.each(["missing", "failed"])(
  "fails closed on %s detector preparation",
  async (mode) => {
    const f = await fixture();
    if (mode === "missing")
      f.detector.create.mockReturnValueOnce({
        runPage: f.detector.runPage,
        dispose: f.detector.dispose,
      });
    else
      f.detector.preparePages.mockRejectedValueOnce(
        Error("detector release failed"),
      );
    const { id } = await f.prepare(erase);
    await f.run(id);
    expect((await f.done(id)).status).toBe("failed");
    expect(f.calls).toEqual(["discard"]);
    expect(f.editing.notifySaved).not.toHaveBeenCalled();
    expect(f.app.jobs.all).toEqual([]);
  },
);

it("preserves the first receipt on page two failure and prepares only the explicit retry", async () => {
  const f = await fixture();
  const { id } = await f.prepare(erase);
  f.inpaint
    .mockImplementationOnce(async (page) => ({
      page,
      blocksErased: page.blocks.length,
    }))
    .mockRejectedValueOnce(Error("second page failed"));
  await f.run(id);
  const failed = await f.done(id);
  expect(failed.steps.map((step) => step.status)).toEqual([
    "completed",
    "failed",
  ]);
  expect(f.calls.slice(-2)).toEqual(["discard", "close"]);
  f.calls.length = 0;
  await f.run(id, true);
  const done = await f.done(id);
  expect(done.status).toBe("completed");
  expect(done.steps[0]).toEqual(failed.steps[0]);
  expect(f.calls).toEqual([
    "detect:second",
    "detector released",
    "open",
    "read:second",
    "erase:second",
    "discard",
    "close",
  ]);
});

it("never analyzes a future page beyond the remaining attempt budget", async () => {
  const f = await fixture();
  const { id } = await f.prepare(erase, { maxPageAttempts: 1 });
  await f.run(id);
  expect(await f.done(id)).toMatchObject({
    status: "failed",
    pageAttemptsUsed: 1,
    completedSteps: 1,
  });
  expect(f.calls.filter((entry) => entry.startsWith("detect:"))).toEqual([
    "detect:page",
  ]);
  expect(f.handoffPages).toEqual(["page"]);
});

it("rechecks the next original even after its detection was prepared", async () => {
  const f = await fixture();
  const { id } = await f.prepare(erase);
  f.inpaint.mockImplementationOnce(async (page) => {
    const next = PNG.sync.read(f.bytes);
    next.data[0] ^= 255;
    await writeFile(f.chapter.pages[1].imagePath, PNG.sync.write(next));
    return { page, blocksErased: page.blocks.length };
  });
  await f.run(id);
  expect(await f.done(id)).toMatchObject({
    status: "failed",
    lastError: "revision_conflict",
  });
  expect(f.calls).toContain("detect:second");
  expect(f.calls).not.toContain("read:second");
  expect(f.inpaint).toHaveBeenCalledOnce();
  expect(f.calls.slice(-2)).toEqual(["discard", "close"]);
});

it("reports spill cleanup failure after the saved receipts and still releases the engine", async () => {
  const f = await fixture();
  f.detector.dispose.mockRejectedValueOnce(new Error("cleanup failed"));
  const { id } = await f.prepare(erase);
  await f.run(id);
  expect(await f.done(id)).toMatchObject({
    status: "failed",
    completedSteps: 2,
  });
  expect(f.calls.at(-1)).toBe("close");
  expect(f.app.jobs.all).toEqual([]);
});
