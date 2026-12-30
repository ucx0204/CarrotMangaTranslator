import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { InpaintingRevisionStore } from "../src/main/inpainting/inpaintingRevisionStore";
import type { IpcContext } from "../src/main/ipc/context";
import { registerInpaintingIpc } from "../src/main/ipc/inpaintingIpc";
import { registerPageWorkflowIpc } from "../src/main/ipc/pageWorkflowIpc";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { trustedHandleJobStart } from "../src/main/ipc/jobControlIpc";
import { registerTranslationJobIpc } from "../src/main/ipc/translationJobIpc";
import { withExecutionSettings } from "../src/main/settings/executionSettings";
import { ipcInvokeContracts } from "../src/shared/ipcContracts";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { paths } from "./fixtures/environmentBackup";

type Invoke = (event: unknown, request: unknown) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Invoke>());
vi.mock("electron", () => ({
  app: { isPackaged: false },
  BrowserWindow: class {},
  ipcMain: {
    handle: (key: string, handler: Invoke) => handlers.set(key, handler),
  },
}));

function fixture() {
  handlers.clear();
  const url = "http://127.0.0.1:5173/";
  let current = 41;
  const event = { sender: { id: 41 }, senderFrame: { url } };
  const context: IpcContext = Object.create(null);
  context.inpaintingRevisionStore = new InpaintingRevisionStore();
  context.appPaths = paths(tmpdir());
  context.getMainWindow = () =>
    ({
      isDestroyed: () => false,
      webContents: { id: current, getURL: () => url },
    }) as BrowserWindow;
  context.jobs = new ActiveJobStore();
  const settings = resolveDefaultAppSettings();
  const invoke = (key: keyof typeof ipcInvokeContracts, request: unknown) => {
    const handler = handlers.get(ipcInvokeContracts[key].channel);
    if (!handler) throw Error("Missing " + key);
    return withExecutionSettings(settings, () => handler(event, request));
  };

  return {
    context,
    invoke,
    settings,
    setOwner(id: number) {
      current = id;
    },
  };
}

it("validates before loading and rechecks the window after a job start waits for code and settings", async () => {
  const { context, invoke, settings, setOwner } = fixture();
  const result = { status: "failed" as const, error: "fixture" };
  const run = vi.fn(async () => result);
  const load = vi.fn(async () => ({ run }));
  trustedHandleJobStart(
    context,
    ipcInvokeContracts.startAnalysis,
    load,
    (job, executionSettings, request) => {
      expect(executionSettings).toEqual(settings);
      expect(request).toEqual(analysis);
      return job.run();
    },
  );
  const analysis = { chapterId: randomUUID(), runMode: "all" };
  expect(load).not.toHaveBeenCalled();
  await expect(
    invoke("startAnalysis", { ...analysis, unexpected: true }),
  ).rejects.toThrow();
  setOwner(42);
  await expect(invoke("startAnalysis", analysis)).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  setOwner(41);
  const lost = invoke("startAnalysis", analysis);
  setOwner(42);
  await expect(lost).rejects.toThrow();
  expect(load).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
  setOwner(41);
  run.mockResolvedValueOnce({ ...result, unexpected: true } as typeof result);
  await expect(invoke("startAnalysis", analysis)).rejects.toThrow();
  await expect(invoke("startAnalysis", analysis)).resolves.toEqual(result);
  expect(run).toHaveBeenCalledTimes(2);
});

it("uses the actual deferred job handlers without replacing a running job or opening a workflow on an unsupported OCR engine", async () => {
  const { context, invoke, settings } = fixture();
  settings.ocr.pipeline = "paddle-legacy";
  registerTranslationJobIpc(context);
  registerPageWorkflowIpc(context);
  registerInpaintingIpc(context);
  const chapterId = randomUUID(),
    pageId = randomUUID(),
    bbox = { x: 50, y: 160, w: 200, h: 100 };
  const pageRevision = "page-v1:0000000000000000";
  context.jobs.start({
    id: "running",
    kind: "gemma-analysis",
    abortController: new AbortController(),
  });
  try {
    const busy = /실행 중인 작업/;
    await expect(
      invoke("startAnalysis", { chapterId, runMode: "all" }),
    ).rejects.toThrow(busy);
    await expect(
      invoke("translateRegion", { chapterId, pageId, bbox }),
    ).rejects.toThrow(busy);
    await expect(
      invoke("translateRegions", {
        chapterId,
        pageId,
        pageRevision,
        regions: [{ id: randomUUID(), bbox }],
      }),
    ).rejects.toThrow(busy);
    await expect(
      invoke("startSoundEffectTranslation", {
        chapterId,
        targets: [{ pageId, pageRevision, regionIds: ["FX001"] }],
        inpaintAfterTranslation: false,
        autoFontMatching: true,
      }),
    ).rejects.toThrow(busy);
    await expect(
      invoke("startInpainting", { chapterId, mode: "chapter-pattern-pending" }),
    ).rejects.toThrow(busy);
    await expect(
      invoke("startPageWorkflow", {
        selection: [{ chapterId, pageIds: [pageId] }],
        plan: createPageWorkflowPlan(["ocr"]),
      }),
    ).rejects.toThrow(/HayaiOCR/);
    expect(context.jobs.current?.id).toBe("running");
  } finally {
    context.jobs.clearIfCurrent("running");
  }
});
