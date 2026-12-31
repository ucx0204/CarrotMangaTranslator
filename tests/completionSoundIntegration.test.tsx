/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppSessionUiState } from "../src/renderer/src/app/session/useAppSessionUiState";
import { useAppSessionLifecycleEffects } from "../src/renderer/src/app/session/useAppSessionLifecycleEffects";
import { useJobEvents } from "../src/renderer/src/hooks/useJobEvents";
import { useRunPageWorkflow } from "../src/renderer/src/hooks/useRunPageWorkflow";
import { useCompletionSoundController } from "../src/renderer/src/hooks/useCompletionSound";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import {
  createPageWorkflowPlan,
  type PageWorkflowResult,
} from "../src/shared/pageWorkflowTypes";
import type { JobEvent, JobState } from "../src/shared/jobTypes";
import { makeOptions } from "./translationWorkflowFixtures";
import { toast } from "../src/renderer/src/lib/toastStore";

const noop = () => undefined;
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
const play = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    "carrot-manga-translator.completion-sound.v1",
    JSON.stringify({ muted: false, volume: 0.55 }),
  );
  frames.clear();
  play.mockClear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "Audio",
    class {
      currentTime = 0;
      preload = "";
      volume = 1;
      onended: (() => void) | null = null;
      play = () => {
        const result = play();
        this.onended?.();
        return result;
      };
      pause = noop;
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
function flushFrames() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  });
}
const event = (
  id: string,
  status: JobState["status"],
  kind: JobState["kind"] = "gemma-analysis",
): JobEvent => ({ id, status, kind, progressText: status });

function harness(openErrorReport = vi.fn()) {
  const listeners = new Set<(event: JobEvent) => void>();
  const subscribe = (callback: (event: JobEvent) => void) => {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  };
  const options = makeOptions();
  const status = vi.fn();
  const hook = renderHook(() => {
    const ui = useAppSessionUiState();
    const sound = useCompletionSoundController();
    const [jobState, setJobState] = React.useState<JobState>(
      event("idle", "idle"),
    );
    const onJobTerminal = useAppSessionLifecycleEffects({
      currentChapter: null,
      jobState,
      onAudibleCompletion: sound.playCompletionSound,
      onJobStart: noop,
      onPageChange: noop,
      openErrorReport,
      refreshLibrary: noop,
      resetChapterScopedUi: noop,
      selectedPageId: null,
      setRegionSelection: noop,
      translationFlowActive: ui.exclusiveFlowActive,
    });
    useJobEvents({
      appendStatusLine: status,
      currentChapterRef: options.currentChapterRef,
      jobState,
      mergeLiveChapter: noop,
      setJobState,
      onJobTerminal,
      suppressTerminalEvents: ui.exclusiveFlowActive,
      subscribeJobEvents: subscribe,
    });
    const run = useRunPageWorkflow(
      {
        ...options,
        setFlowActive: ui.setJobFlowActive,
        pushStatus: status,
        setJobState,
      },
      { warn: toast.warn, error: noop, success: noop, info: noop },
    );
    return { ui, sound, jobState, run, setJobState };
  });
  return {
    ...hook,
    status,
    emit: (job: JobEvent) =>
      act(() => {
        listeners.forEach((callback) => callback(job));
      }),
  };
}

describe("completion sound event integration", () => {
  it("reports an immediate resumed failure in one frame without carrying the old error", () => {
    const openReport = vi.fn();
    const errorToast = vi.spyOn(toast, "error");
    const h = harness(openReport);
    h.emit({
      ...event("same-run", "failed"),
      executionId: "attempt-1",
      detail: "OLD_ERROR",
    });
    flushFrames();
    h.emit({ ...event("same-run", "starting"), executionId: "attempt-2" });
    h.emit({
      ...event("same-run", "failed"),
      executionId: "attempt-2",
      progressText: "NEW_ERROR",
    });
    flushFrames();
    expect(errorToast).toHaveBeenCalledTimes(2);
    errorToast.mock.calls.at(-1)?.[1]?.action?.onClick();
    expect(openReport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        executionId: "attempt-2",
        message: "NEW_ERROR",
      }),
      { force: true },
    );
  });
  it("offers a report for each failed resume and keeps its execution context", () => {
    const openReport = vi.fn();
    const errorToast = vi.spyOn(toast, "error");
    const h = harness(openReport);
    for (const executionId of ["attempt-1", "attempt-2"]) {
      h.emit({ ...event("same-run", "running"), executionId });
      flushFrames();
      h.emit({
        ...event("same-run", "failed"),
        executionId,
        phase: "failed",
        detail: "failure reason",
      });
      flushFrames();
      const options = errorToast.mock.calls.at(-1)?.[1];
      options?.action?.onClick();
      expect(openReport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          jobId: "same-run",
          executionId,
          incidentAt: expect.any(String),
          message: "failure reason",
        }),
        { force: true },
      );
    }
    expect(errorToast).toHaveBeenCalledTimes(2);
  });
  it("covers all four audible job categories and excludes export/context jobs", () => {
    const h = harness();
    h.emit(event("translation", "completed", "gemma-analysis"));
    h.emit(event("sfx", "completed", "sound-effect-translation"));
    h.emit(event("erase", "completed", "inpainting"));
    h.emit(event("research", "completed", "internet-research"));
    h.emit(event("export", "completed", "page-export"));
    h.emit(event("work-context-analysis", "completed", "gemma-analysis"));
    flushFrames();
    expect(play).toHaveBeenCalledTimes(4);
  });
  it("announces each successful resume attempt once even when it reuses the same run id", () => {
    const h = harness();
    h.emit({ ...event("resumed-run", "completed"), executionId: "attempt-1" });
    flushFrames();
    h.emit({ ...event("resumed-run", "completed"), executionId: "attempt-1" });
    h.emit({ ...event("resumed-run", "running"), executionId: "attempt-2" });
    flushFrames();
    h.emit({ ...event("resumed-run", "completed"), executionId: "attempt-2" });
    flushFrames();
    expect(play).toHaveBeenCalledTimes(2);
  });
  it("plays once for a successful job despite duplicate IPC and foreground updates", () => {
    const h = harness();
    h.emit(event("standalone", "running"));
    flushFrames();
    h.emit(event("standalone", "completed"));
    h.emit(event("standalone", "completed"));
    flushFrames();
    expect(play).toHaveBeenCalledOnce();
  });

  it("shows one warning for a multi-page erasure across both job and request completion", async () => {
    const warn = vi.spyOn(toast, "warn").mockReturnValue("warning");
    const issues = Array.from({ length: 10 }, (_, i) => ({
      chapterId: "chapter-1",
      pageId: String(i),
      stage: "erase" as const,
      message: "원문이 남았습니다.",
      incompleteBlockCount: i === 7 ? 2 : 1,
    }));
    vi.stubGlobal(
      "mangaApi",
      createTestMangaGatewayStub({
        startPageWorkflow: async () => ({
          runId: "run",
          status: "partial",
          issues,
          chapters: [],
        }),
      }),
    );
    const h = harness();
    h.emit(event("run", "running"));
    flushFrames();
    h.emit({
      ...event("run", "partial"),
      workflowProgress: { pageCount: 114, stageCount: 7 },
    });
    flushFrames();
    await act(() =>
      h.result.current.run({
        plan: createPageWorkflowPlan(["erase"]),
        selection: [
          { chapterId: "chapter-1", pageIds: issues.map((i) => i.pageId) },
        ],
      }),
    );
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "10개 페이지에서 원문 11개를 지우지 못했습니다.",
    );
    expect(play).toHaveBeenCalledOnce();
  });

  it("finishes a Hayai page workflow with terminal state and one sound", async () => {
    let resolve!: (result: PageWorkflowResult) => void;
    const promise = new Promise<PageWorkflowResult>((done) => {
      resolve = done;
    });
    vi.stubGlobal(
      "mangaApi",
      createTestMangaGatewayStub({ startPageWorkflow: () => promise }),
    );
    const h = harness();
    let run: Promise<void> | undefined;
    await act(async () => {
      run = h.result.current.run({
        plan: createPageWorkflowPlan(["ocr", "translate"]),
        selection: [{ chapterId: "chapter-1", pageIds: ["page-1"] }],
      });
    });
    expect(h.result.current.ui.jobFlowActive).toBe(true);
    expect(h.result.current.ui.exclusiveFlowActive).toBe(false);
    h.emit(event("page-workflow", "running"));
    flushFrames();
    h.emit(event("page-workflow", "completed"));
    flushFrames();
    await act(async () => {
      resolve({
        runId: "page-workflow",
        status: "completed",
        chapters: [],
        issues: [],
      });
      await run;
    });
    expect(h.result.current.ui.jobFlowActive).toBe(false);
    expect(h.status).toHaveBeenCalledWith("페이지 작업 완료");
    expect(h.result.current.jobState.status).toBe("completed");
    h.emit(event("page-workflow", "completed"));
    flushFrames();
    expect(play).toHaveBeenCalledOnce();
  });

  it("announces a background completion while keeping the running foreground", () => {
    const h = harness();
    h.emit(event("A", "running"));
    flushFrames();
    h.emit(event("B", "running", "internet-research"));
    flushFrames();
    h.emit(event("B", "completed", "internet-research"));
    flushFrames();
    expect(h.result.current.jobState.id).toBe("A");
    expect(play).toHaveBeenCalledOnce();
    h.emit(event("A", "completed"));
    flushFrames();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("announces consecutive completions even when both rendered states say completed", () => {
    const h = harness();
    h.emit(event("A", "running"));
    flushFrames();
    h.emit(event("A", "completed"));
    flushFrames();
    h.emit(event("B", "running", "internet-research"));
    h.emit(event("B", "completed", "internet-research"));
    flushFrames();
    expect(h.result.current.jobState.id).toBe("B");
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("announces every completed job in a single frame", () => {
    const h = harness();
    h.emit(event("A", "completed"));
    h.emit(event("B", "completed"));
    h.emit(event("C", "completed"));
    flushFrames();
    expect(play).toHaveBeenCalledTimes(3);
  });

  it.each(["failed", "partial", "cancelled"] as const)(
    "announces aggregate %s once after all children settle",
    (status) => {
      const h = harness();
      act(() => h.result.current.ui.setJobFlowActive(true));
      h.emit(event("child", "running"));
      h.emit(event("child", "failed"));
      flushFrames();
      const total = event("translation-flow-" + status, status);
      act(() => h.result.current.setJobState(total));
      expect(play).not.toHaveBeenCalled();
      act(() => h.result.current.ui.setJobFlowActive(false));
      h.emit(event("child", "failed"));
      flushFrames();
      expect(play).toHaveBeenCalledTimes(status === "cancelled" ? 0 : 1);
    },
  );
  it("ignores duplicate SFX result displays and distinguishes local start failures", () => {
    const h = harness();
    h.emit(event("sfx-run", "partial", "sound-effect-translation"));
    flushFrames();
    act(() =>
      h.result.current.setJobState(
        event(
          "sound-effect-translation-result",
          "partial",
          "sound-effect-translation",
        ),
      ),
    );
    expect(play).toHaveBeenCalledTimes(1);
    for (const executionId of ["first", "second"])
      act(() =>
        h.result.current.setJobState({
          ...event("failed-analysis", "failed"),
          executionId,
        }),
      );
    expect(play).toHaveBeenCalledTimes(3);
  });
  it("waits for aggregate completion, ignores late children, and allows a second flow", () => {
    const h = harness();
    for (const child of ["child-1", "child-2"]) {
      act(() => h.result.current.ui.setJobFlowActive(true));
      h.emit(event(child, "running"));
      flushFrames();
      h.emit(event(child, "completed"));
      flushFrames();
      const before = play.mock.calls.length;
      act(() =>
        h.result.current.setJobState(
          event("translation-flow-completed", "completed"),
        ),
      );
      expect(play).toHaveBeenCalledTimes(before);
      act(() => h.result.current.ui.setJobFlowActive(false));
      expect(play).toHaveBeenCalledTimes(before + 1);
      h.emit(event(child, "completed"));
      flushFrames();
      expect(play).toHaveBeenCalledTimes(before + 1);
    }
    expect(play).toHaveBeenCalledTimes(2);
    h.emit(event("independent-after-flow", "completed", "internet-research"));
    expect(play).toHaveBeenCalledTimes(3);
  });

  it.each(["failed", "cancelled", "partial"] as const)(
    "does not play success audio for %s or a late completed duplicate",
    (status) => {
      const h = harness();
      h.emit(event("A", "running"));
      flushFrames();
      h.emit(event("A", status));
      flushFrames();
      h.emit(event("A", "completed"));
      flushFrames();
      expect(play).toHaveBeenCalledTimes(status === "cancelled" ? 0 : 1);
    },
  );

  it("uses the latest category and master mute settings without replaying old completions", () => {
    const h = harness();
    act(() =>
      h.result.current.sound.setPreferences({
        muted: false,
        volume: 0.55,
        researchMuted: true,
      }),
    );
    h.emit(event("research", "completed", "internet-research"));
    flushFrames();
    expect(play).not.toHaveBeenCalled();
    act(() =>
      h.result.current.sound.setPreferences({ muted: false, volume: 0.55 }),
    );
    h.emit(event("research", "completed", "internet-research"));
    expect(play).not.toHaveBeenCalled();
    h.emit(event("research-2", "completed", "internet-research"));
    expect(play).toHaveBeenCalledOnce();
    act(() =>
      h.result.current.sound.setPreferences({ muted: true, volume: 0.55 }),
    );
    h.emit(event("translation", "completed"));
    expect(play).toHaveBeenCalledOnce();
  });
});
