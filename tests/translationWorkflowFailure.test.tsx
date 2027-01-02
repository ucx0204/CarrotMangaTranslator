import type { ChapterSnapshot } from "../src/shared/libraryTypes";
import { makeChapter, makeOptions } from "./translationWorkflowFixtures";
// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import type { NotificationPort } from "../src/renderer/src/lib/notificationPort";
import { AppActivityGate } from "../src/main/appActivityGate";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { translationActivityResources } from "../src/main/jobs/jobActivityResources";
import { modelRuntimeResource } from "../src/shared/appActivityTypes";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { useRegionTranslationPreparation } from "../src/renderer/src/hooks/useRegionTranslationPreparation";

const startAnalysis = vi.fn();
const disposeInpaintingEngine = vi.fn();
const startPageWorkflow = vi.fn();
const startInpainting = vi.fn();
const startSoundEffectTranslation = vi.fn();
const openChapter = vi.fn();
const finishPageTimingSession = vi.fn(async () => ({ updated: true }));
const notificationMocks: NotificationPort = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
};

beforeEach(() => {
  startAnalysis.mockReset();
  disposeInpaintingEngine.mockReset();
  startPageWorkflow.mockReset();
  startInpainting.mockReset();
  openChapter.mockReset();
  window.mangaApi = createTestMangaGatewayStub({
    disposeInpaintingEngine,
    startPageWorkflow,
    finishPageTimingSession,
    openChapter,
    startAnalysis,
    startInpainting,
    startSoundEffectTranslation,
  });
});

import { useTranslationActions } from "../src/renderer/src/hooks/useTranslationActions";

afterEach(() => {
  cleanup();
  window.mangaApi = createTestMangaGatewayStub();
  vi.clearAllMocks();
});

describe("translation start admission", () => {
  it("keeps queued translation and its layout in the submitted work after switching editors", async () => {
    const options = makeOptions();
    const other = { ...makeChapter(), id: "chapter-2", workId: "work-2" };
    startAnalysis.mockResolvedValue({ status: "completed", chapter: other });
    startInpainting.mockResolvedValue({
      status: "completed",
      chapters: [other],
      pagesChanged: 1,
      blocksErased: 1,
    });
    const { result } = renderHook(() =>
      useTranslationActions(options, notificationMocks),
    );
    await act(async () => {
      expect(
        await result.current.runTranslationFlow({
          selection: [{ chapterId: other.id, mode: "all" }],
          queuedFrom: { id: other.id, workId: other.workId },
          blockMode: "auto",
          workflowMode: "cumulative",
          bubbleLayoutWorkflow: true,
        }),
      ).toBe("completed");
    });
    expect(startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ chapterId: other.id }),
    );
    expect(startInpainting).toHaveBeenCalledWith(
      expect.objectContaining({
        workId: other.workId,
        selections: [{ chapterId: other.id, mode: "all" }],
      }),
    );
    expect(options.clearRetouchHistory).not.toHaveBeenCalled();
    expect(options.mergeLiveChapter).not.toHaveBeenCalled();
    expect(options.setShowBlockChrome).not.toHaveBeenCalled();
  });

  it("only updates the editor for the chapter still open when the workflow completes", async () => {
    const options = { ...makeOptions(), recordTranslationCheckpoint: vi.fn() };
    const chapter = makeChapter();
    const other = { ...chapter, id: "other", workId: "other-work" };
    const request = {
      selection: [{ chapterId: chapter.id, pageIds: chapter.pageOrder }],
      plan: createPageWorkflowPlan(["detect"]),
    };
    startPageWorkflow.mockResolvedValue({
      status: "completed",
      chapters: [chapter],
      issues: [],
    });
    const { result } = renderHook(() =>
      useTranslationActions(options, notificationMocks),
    );
    await act(async () => {
      await result.current.runPageWorkflow(request);
    });
    expect(options.recordTranslationCheckpoint).toHaveBeenCalledOnce();
    expect(options.syncSavedPageVersion).toHaveBeenCalledWith(
      chapter,
      chapter.pageOrder[0],
    );
    options.currentChapterRef.current = other;
    await act(async () => {
      await result.current.runPageWorkflow(request);
    });
    expect(startPageWorkflow).toHaveBeenCalledTimes(2);
    expect(options.mergeLiveChapter).toHaveBeenCalledOnce();
    expect(options.setShowBlockChrome).toHaveBeenCalledOnce();
    expect(options.clearPageImageCache).toHaveBeenCalledOnce();
    expect(options.refreshLibrary).toHaveBeenCalledTimes(2);
  });

  it("exposes local model conflicts before starting an erasure workflow", () => {
    const options = { ...makeOptions(), modelResourceBusy: true };
    const { result } = renderHook(() =>
      useTranslationActions(options, notificationMocks),
    );
    const issue = result.current.pageWorkflowStartIssue({
      plan: {
        ...createPageWorkflowPlan(["translate", "erase"]),
        erasureEngine: "local",
      },
      selection: [{ chapterId: "chapter-1", pageIds: ["p1"] }],
    });
    expect(issue).toContain("로컬 모델을 쓰는 작업");
    expect(startAnalysis).not.toHaveBeenCalled();
  });
  it.each(["openai-api", "openai-codex", "claude-code"] as const)(
    "starts %s alongside an existing shared job without requesting exclusive cleanup",
    async (modelProvider) => {
      const gate = new AppActivityGate();
      const first = gate.acquire({
        id: "first",
        category: "job",
        kind: "gemma-analysis",
        mutatesLibrary: true,
        blocksQuit: true,
        resources: [modelRuntimeResource(false)],
      });
      const settings = { ...resolveDefaultAppSettings({}), modelProvider };
      disposeInpaintingEngine.mockImplementation(async () => {
        gate.assertAvailable([modelRuntimeResource(true)]);
        return { disposed: false };
      });
      startAnalysis.mockImplementation(async () => {
        gate.assertAvailable(translationActivityResources(settings));
        return { status: "completed" };
      });
      const options = makeOptions();
      const { result } = renderHook(() =>
        useTranslationActions(
          {
            ...options,
            settings,
            modelResourceBusy: true,
            beforeTranslate: useRegionTranslationPreparation({
              modelProvider: settings.modelProvider,
              pushStatus: options.pushStatus,
            }),
          },
          notificationMocks,
        ),
      );
      await act(async () => {
        expect(await result.current.runAnalysis("pending")).toBe("completed");
      });
      expect(disposeInpaintingEngine).not.toHaveBeenCalled();
      expect(startAnalysis).toHaveBeenCalledOnce();
      expect(gate.activities.map(({ id }) => id)).toEqual(["first"]);
      first.release();
    },
  );

  it("preserves local cleanup and stops before analysis if cleanup fails", async () => {
    const options = makeOptions();
    disposeInpaintingEngine.mockRejectedValue(
      new Error("native cleanup failed"),
    );
    const { result } = renderHook(() =>
      useTranslationActions(
        {
          ...options,
          beforeTranslate: useRegionTranslationPreparation({
            modelProvider: "gemma",
            pushStatus: options.pushStatus,
          }),
        },
        notificationMocks,
      ),
    );
    await act(async () => {
      expect(await result.current.runAnalysis("pending")).toBe("failed");
    });
    expect(disposeInpaintingEngine).toHaveBeenCalledOnce();
    expect(startAnalysis).not.toHaveBeenCalled();
    expect(options.pushStatus).toHaveBeenCalledWith(
      "번역 작업을 시작하지 못했습니다.",
      "chapter-1",
    );
  });

  it("skips cleanup for a shared page plan even with Gemma selected, and keeps it for local translation", async () => {
    const options = makeOptions();
    const beforeTranslate = vi.fn(async () => {});
    const settings = resolveDefaultAppSettings({});
    settings.modelProvider = "gemma";
    startPageWorkflow.mockResolvedValue({
      status: "completed",
      chapters: [],
      issues: [],
    });
    const { result } = renderHook(() =>
      useTranslationActions(
        { ...options, beforeTranslate, settings },
        notificationMocks,
      ),
    );
    const selection = [{ chapterId: "chapter-1", pageIds: ["page-1"] }];
    await act(async () => {
      await result.current.runPageWorkflow({
        selection,
        plan: createPageWorkflowPlan(["detect"]),
      });
      expect(beforeTranslate).not.toHaveBeenCalled();
      await result.current.runPageWorkflow({
        selection,
        plan: createPageWorkflowPlan(["translate"]),
      });
    });
    expect(beforeTranslate).toHaveBeenCalledOnce();
    expect(startPageWorkflow).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: "APP_ACTIVITY_BUSY" },
    new Error(
      "Error invoking remote method 'start-analysis': [APP_ACTIVITY_BUSY] private-path",
    ),
  ])(
    "explains a conflict at start without exposing IPC details (%#)",
    async (error) => {
      const options = makeOptions();
      startAnalysis.mockRejectedValue(error);
      const { result } = renderHook(() =>
        useTranslationActions(options, notificationMocks),
      );
      await act(async () => {
        expect(await result.current.runAnalysis("pending")).toBe("failed");
      });
      const detail =
        "다른 작업이 같은 자원을 사용 중입니다. 작업 센터에서 진행 상황을 확인하고 완료 후 다시 시도해 주세요.";
      expect(options.pushStatus).toHaveBeenCalledWith(detail, "chapter-1");
      expect(options.setJobState).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "failed", detail }),
      );
    },
  );
});

describe("translation failure propagation", () => {
  it.each([
    [
      new Error("[APP_ACTIVITY_BUSY] private details"),
      "다른 작업이 같은 자원을 사용 중입니다. 작업 센터에서 진행 상황을 확인하고 완료 후 다시 시도해 주세요.",
    ],
    [null, "번역 작업 실패"],
  ] as const)(
    "uses safe feedback when a multi-step flow cannot start (%#)",
    async (error, detail) => {
      const options = makeOptions();
      openChapter.mockResolvedValue(makeChapter());
      startAnalysis.mockRejectedValue(error);
      const { result } = renderHook(() =>
        useTranslationActions(options, notificationMocks),
      );
      await act(async () => {
        await result.current.runTranslationFlow({
          selection: [{ chapterId: "chapter-1", mode: "pending" }],
          workflowMode: "cumulative",
          blockMode: "auto",
          eraseOriginalWorkflow: true,
        });
      });
      expect(startInpainting).not.toHaveBeenCalled();
      expect(notificationMocks.error).toHaveBeenCalledWith(detail);
    },
  );
  it.each(["all", "page-set", "empty", "inpainting-failure", "cancelled"])(
    "limits postprocessing to persisted successes and preserves stop rules: %s",
    async (scenario) => {
      const options = makeOptions();
      const page = makeChapter().pages[0];
      const bubbleLayout = scenario !== "page-set";
      const good = {
        ...page,
        id: "good",
        analysisStatus: "completed" as const,
        translationCompletion: {
          workflow: bubbleLayout
            ? ("bubble-layout" as const)
            : ("erase-original" as const),
          status: "pending" as const,
        },
      };
      const chapter: ChapterSnapshot = {
        ...makeChapter(),
        pages: [
          {
            ...page,
            analysisStatus: "failed",
            lastError: "checkpoint validation",
          },
          {
            ...good,
            analysisStatus: scenario === "empty" ? "failed" : "completed",
          },
          { ...good, id: "outside-selection" },
          { ...good, id: "unready", analysisStatus: "idle" },
          {
            ...good,
            id: "wrong-workflow",
            translationCompletion: {
              workflow: bubbleLayout ? "erase-original" : "bubble-layout",
              status: "pending",
            },
          },
        ],
      };
      openChapter.mockImplementation(async (id: string) => ({
        ...chapter,
        id,
      }));
      startAnalysis
        .mockResolvedValueOnce({
          status: "failed",
          failureScope: "page",
          failureGuidance: "increase-context-length",
          error: "page failed",
        })
        .mockResolvedValueOnce({ status: "completed" });
      startInpainting.mockImplementation(async (request) => {
        if (scenario === "inpainting-failure")
          return { status: "failed", error: "disk write failed" };
        if (scenario === "cancelled") return { status: "cancelled" };
        return {
          status: "completed",
          chapters: [{ ...chapter, id: request.selections[0].chapterId }],
          pagesChanged: 1,
          blocksErased: 1,
        };
      });
      const { result } = renderHook(() =>
        useTranslationActions(options, notificationMocks),
      );
      await act(async () => {
        expect(
          await result.current.runTranslationFlow({
            selection: [
              scenario === "all"
                ? { chapterId: "chapter-1", mode: "all" }
                : {
                    chapterId: "chapter-1",
                    mode: "page-set",
                    pageIds: [page.id, "good", "unready", "wrong-workflow"],
                    restartPageIds: [],
                  },
              { chapterId: "chapter-2", mode: "all" },
            ],
            workflowMode: "cumulative",
            blockMode: "auto",
            eraseOriginalWorkflow: true,
            bubbleLayoutWorkflow: bubbleLayout,
          }),
        ).toBe(scenario === "cancelled" ? "cancelled" : "failed");
      });
      const halted =
        scenario === "inpainting-failure" || scenario === "cancelled";
      expect(startAnalysis).toHaveBeenCalledTimes(halted ? 1 : 2);
      const firstSelection = startInpainting.mock.calls[0][0].selections[0];
      expect(firstSelection).toEqual(
        scenario === "empty"
          ? { chapterId: "chapter-2", mode: "all" }
          : {
              chapterId: "chapter-1",
              mode: "page-set",
              pageIds:
                scenario === "all" ? ["good", "outside-selection"] : ["good"],
            },
      );
      expect(notificationMocks.success).not.toHaveBeenCalled();
    },
  );

  it.each([
    [false, undefined],
    [true, undefined],
    [false, "increase-context-length"],
    [true, "increase-max-output-tokens"],
    [false, "increase-work-context-budget"],
  ] as const)(
    "continues queued chapters after persisted page failures (all failed=%s, guidance=%s)",
    async (allFailed, failureGuidance) => {
      const options = makeOptions();
      const failed: ChapterSnapshot = {
        ...makeChapter(),
        pages: makeChapter().pages.map((page) => ({
          ...page,
          analysisStatus: "failed" as const,
          lastError: "checkpoint validation",
        })),
      };
      if (!allFailed)
        failed.pages.push({
          ...failed.pages[0],
          id: "completed-page",
          analysisStatus: "completed" as const,
        });
      openChapter.mockImplementation(async (id: string) => ({
        ...makeChapter(),
        id,
      }));
      startAnalysis
        .mockResolvedValueOnce({
          status: "failed",
          failureScope: "page",
          failureGuidance,
          chapter: failed,
          error: "1 page failed",
        })
        .mockResolvedValueOnce({ status: "completed" })
        .mockResolvedValueOnce({ status: "completed" });
      const { result } = renderHook(() =>
        useTranslationActions(options, notificationMocks),
      );
      await act(async () => {
        expect(
          await result.current.runTranslationFlow({
            selection: ["chapter-1", "chapter-2", "chapter-3"].map(
              (chapterId) => ({ chapterId, mode: "all" as const }),
            ),
            workflowMode: "cumulative",
            blockMode: "auto",
          }),
        ).toBe("failed");
      });
      expect(
        startAnalysis.mock.calls.map(([request]) => request.chapterId),
      ).toEqual(["chapter-1", "chapter-2", "chapter-3"]);
      expect(notificationMocks.success).not.toHaveBeenCalled();
      expect(options.setJobState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "failed",
          ...(failureGuidance ? { failureGuidance } : {}),
        }),
      );
      expect(finishPageTimingSession).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["result", "exception"])(
    "retains the actual translation failure before inpainting starts (%s)",
    async (kind) => {
      const options = makeOptions();
      const message = "자동 폰트 맞춤 실패: source evidence unavailable";
      openChapter.mockResolvedValue(makeChapter());
      if (kind === "result")
        startAnalysis.mockResolvedValue({ status: "failed", error: message });
      else startAnalysis.mockRejectedValue(new Error(message));
      const { result } = renderHook(() =>
        useTranslationActions(options, notificationMocks),
      );
      await act(async () => {
        expect(
          await result.current.runTranslationFlow({
            selection: [{ chapterId: "chapter-1", mode: "pending" }],
            workflowMode: "cumulative",
            blockMode: "auto",
            eraseOriginalWorkflow: true,
            bubbleLayoutWorkflow: true,
          }),
        ).toBe("failed");
      });
      expect(startInpainting).not.toHaveBeenCalled();
      expect(notificationMocks.error).toHaveBeenCalledWith(message);
      expect(options.setJobState).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "failed", detail: message }),
      );
    },
  );
});
