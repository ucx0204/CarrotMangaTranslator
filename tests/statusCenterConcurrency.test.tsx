/** @vitest-environment jsdom */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { useStatusCenterTasks } from "../src/renderer/src/hooks/useStatusCenterTasks";
import { StatusDockButton } from "../src/renderer/src/components/StatusDockButton";
import { loadStatusCenterHistory } from "../src/renderer/src/lib/statusCenterHistoryStore";
import type {
  AppActivityState,
  PageProcessingActivity,
} from "../src/shared/appActivityTypes";
import type { JobEvent, JobState } from "../src/shared/jobTypes";
import type { AppOperationActivityEvent } from "../src/shared/appOperationTypes";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});
const model: JobState = {
  id: "model-A",
  kind: "gemma-analysis",
  status: "running",
  progressText: "A 모델 처리 중",
};
function operation(
  id: string,
  status: AppOperationActivityEvent["status"] = "running",
  updatedAt = 1,
): AppOperationActivityEvent {
  return {
    id,
    kind: "web-import-preview",
    status,
    phase: "web-loading",
    startedAt: 1,
    updatedAt,
    cancellable: status === "running",
    mutatesLibrary: false,
  };
}
function bridge(snapshot: JobState = model) {
  let emitJob: (job: JobEvent) => void = () => {};
  let emitOperation: (event: AppOperationActivityEvent) => void = () => {};
  window.mangaApi = createTestMangaGatewayStub({
    getActiveJobs: async () => [snapshot],
    getActiveAppOperations: async () => [],
    onJobEvent: (callback) => {
      emitJob = callback;
      return () => {};
    },
    onAppOperationActivity: (callback) => {
      emitOperation = callback;
      return () => {};
    },
  });
  return {
    job: (event: JobEvent) => emitJob(event),
    operation: (event: AppOperationActivityEvent) => emitOperation(event),
  };
}

const transfer: JobEvent = {
  ...model,
  phase: "model_downloading",
  progressText: "Downloading model",
  progressMode: "determinate",
  progressBytes: 240,
  progressTotalBytes: 800,
  progressBytesPerSecond: 40,
};
const installLog: JobEvent = {
  ...model,
  progressMode: "log-only",
  installLogLine: "Installing a dependency",
};

it("keeps a startup transfer visible when installer output arrives before the snapshot", async () => {
  const events = bridge(transfer);
  const { result } = renderHook(() => useStatusCenterTasks(model));
  act(() => events.job(installLog));
  await waitFor(() => expect(result.current.selected.job).toEqual(transfer));
  act(() => events.job(installLog));
  expect(result.current.selected.job).toEqual(transfer);
  expect(result.current.tasks).toHaveLength(1);
});

it("keeps concurrent transfers independent of late snapshots and installer output", async () => {
  const events = bridge(transfer);
  const { result } = renderHook(() => useStatusCenterTasks(model));
  const current = { ...transfer, progressBytes: 480 };
  const background: JobEvent = {
    ...transfer,
    id: "background",
    phase: "ocr_downloading",
    progressText: "Downloading OCR",
  };
  await act(async () => {
    events.job(current);
    events.job(background);
    result.current.select(background.id);
    events.job({ ...installLog, id: background.id });
    events.job(installLog);
  });
  expect(result.current.selected.job).toEqual(background);
  expect(result.current.tasks.map((task) => task.job)).toEqual([
    current,
    background,
  ]);
});

it("replaces a finished workflow with its resumed attempt and rejects the old attempt", async () => {
  const events = bridge(transfer);
  const { result } = renderHook(() => useStatusCenterTasks(model));
  await waitFor(() => expect(result.current.selected.job).toEqual(transfer));
  const first = { ...transfer, id: "workflow", executionId: "first" };
  const resumed = { ...first, executionId: "second", progressBytes: 40 };
  act(() => {
    events.job(first);
    result.current.select(first.id);
    events.job({ ...first, status: "cancelled" });
  });
  expect(result.current.selected.job?.status).toBe("cancelled");
  act(() => events.job({ ...resumed, status: "starting" }));
  expect(result.current.selected.job?.status).toBe("starting");
  expect(result.current.completed).toEqual([]);
  act(() => {
    events.job(resumed);
    events.job(first);
    events.job({ ...first, status: "completed" });
  });
  expect(result.current.selected.job).toEqual(resumed);
  expect(result.current.tasks.map((task) => task.id)).toEqual([
    model.id,
    first.id,
  ]);
  act(() => events.job({ ...resumed, status: "completed" }));
  expect(result.current.completed[0]?.job).toEqual({
    ...resumed,
    status: "completed",
  });
});

it("ignores a stale terminal operation without blocking its next progress event", async () => {
  const events = bridge();
  const { result } = renderHook(() => useStatusCenterTasks(model));
  await act(async () => {
    events.operation(operation("download", "running", 20));
    result.current.select("download");
    events.operation(operation("download", "completed", 10));
    events.operation(operation("download", "running", 30));
  });
  expect(result.current.selected.operation).toEqual(
    operation("download", "running", 30),
  );
});

it("retains active tasks while many independent tasks finish and ignores late progress", async () => {
  const events = bridge();
  const { result } = renderHook(() => useStatusCenterTasks(model));
  await waitFor(() =>
    expect(result.current.tasks.some((t) => t.id === model.id)).toBe(true),
  );
  act(() => {
    events.operation(operation("download"));
    events.job({
      ...model,
      id: "export-B",
      kind: "page-export",
      progressText: "B export",
    });
    for (let i = 0; i < 70; i++)
      events.operation(operation(`finished-${i}`, "completed", i + 2));
  });
  expect(result.current.tasks.map((t) => t.id)).toEqual(
    expect.arrayContaining([model.id, "download", "export-B"]),
  );
  act(() => result.current.select("download"));
  act(() => events.operation(operation("download", "completed", 80)));
  act(() => events.operation(operation("download", "running", 81)));
  expect(result.current.selected.operation?.status).toBe("completed");
  expect(result.current.completed.some((t) => t.id === "download")).toBe(true);
  act(() =>
    events.job({
      ...model,
      id: "export-B",
      kind: "page-export",
      status: "completed",
    }),
  );
  act(() =>
    events.job({
      ...model,
      id: "export-B",
      kind: "page-export",
      status: "running",
    }),
  );
  expect(
    result.current.completed.find((t) => t.id === "export-B")?.job?.status,
  ).toBe("completed");
  expect(result.current.tasks.find((t) => t.id === model.id)?.job?.status).toBe(
    "running",
  );
  act(() => {
    for (let i = 0; i < 70; i++)
      events.operation(operation(`later-${i}`, "completed", 100 + i));
    events.operation(operation("download", "running", 200));
  });
  expect(result.current.tasks.some((task) => task.id === "download")).toBe(
    false,
  );
});
it("records background completions without replacing the active model and keeps clear effective", async () => {
  const events = bridge();
  render(
    <StatusDockButton
      jobState={model}
      progressSnapshot={null}
      showProgressBar={false}
      statusLines={[]}
      onCancelJob={vi.fn()}
      onClear={vi.fn()}
    />,
  );
  act(() => {
    events.job({
      ...model,
      id: "export-B",
      kind: "page-export",
      status: "completed",
      progressText: "B 내보내기 완료",
    });
    events.operation(operation("download", "completed", 20));
    events.job({
      ...model,
      id: "workflow-C",
      status: "completed",
      progressText: "페이지 작업 완료",
      workflowProgress: { pageCount: 80, stageCount: 7 },
      progressCurrent: 560,
      progressTotal: 560,
    });
  });
  await waitFor(() =>
    expect(loadStatusCenterHistory().map((e) => e.id)).toEqual(
      expect.arrayContaining(["export-B", "download"]),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
  expect(
    loadStatusCenterHistory().find((entry) => entry.id === "workflow-C")
      ?.pageTotal,
  ).toBe(80);
  expect(screen.getByText("B 내보내기 완료")).not.toBeNull();
  act(() => events.job({ ...model, progressText: "A 계속 처리 중" }));
  expect(screen.getByText("B 내보내기 완료")).not.toBeNull();
  const clear = screen.getByRole("button", { name: "상태 기록 지우기" });
  fireEvent.click(clear);
  await waitFor(() => expect(loadStatusCenterHistory()).toEqual([]));
  act(() => events.job({ ...model, progressText: "A 다음 페이지" }));
  expect(loadStatusCenterHistory()).toEqual([]);
});

it("does not resurrect finished tasks from stale foreground props", async () => {
  const events = bridge();
  const download = operation("download");
  const { result } = renderHook(() => useStatusCenterTasks(model, download));
  await waitFor(() => expect(result.current.tasks).toHaveLength(2));
  act(() => {
    events.operation(operation("download", "completed", 3));
    events.job({ ...model, status: "completed" });
  });
  expect(result.current.tasks).toEqual([]);
  expect(result.current.selected.job?.status).toBe("completed");
  act(() => events.operation(operation("other")));
  expect(result.current.tasks.map((task) => task.id)).toEqual(["other"]);
  expect(result.current.selected.id).toBe("other");
});

function progressCenter(job: JobState, lines: string[], cancel = vi.fn()) {
  const current = job.progressCurrent ?? 0;
  return (
    <StatusDockButton
      jobState={job}
      progressSnapshot={{
        mode: "determinate",
        current,
        total: 100,
        ratio: current / 100,
      }}
      showProgressBar
      statusLines={lines}
      onCancelJob={cancel}
      onClear={vi.fn()}
    />
  );
}

const preparing: JobState = {
  ...model,
  status: "starting",
  phase: "booting",
  progressText: "페이지 작업 준비",
  workflowProgress: { pageCount: 37, stageCount: 7 },
};

async function openPreparingCenter() {
  vi.useFakeTimers();
  let emit: (state: AppActivityState) => void = () => {};
  let version = 0;
  const retry = vi.fn(async () => true);
  window.mangaApi = createTestMangaGatewayStub({
    onAppActivities: (callback) => {
      emit = callback;
      return () => {};
    },
    retryPageEditHandoff: retry,
  });
  const view = render(progressCenter(preparing, [preparing.progressText]));
  fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
  await act(async () => {});
  const center = within(screen.getByRole("region", { name: "작업 센터" }));
  const page = (
    pageId: string,
    phase: PageProcessingActivity["phase"],
    reason?: string,
  ) => {
    act(() =>
      emit({
        version: ++version,
        activities: [],
        pages: [
          {
            jobId: preparing.id,
            chapterId: "chapter",
            pageId,
            phase,
            requestId: pageId,
            reason,
          },
        ],
      }),
    );
  };
  return { center, page, retry, view };
}

it("keeps the same progress, log and cancel controls through the pre-detection page handoffs", async () => {
  const { center, page, view } = await openPreparingCenter();
  const bar = center.getByRole("progressbar");
  const cancel = center.getByRole("button", { name: "현재 작업 취소" });
  const log = center.getByRole("log");
  const limit = log.dataset.visibleLimit;
  expect(log.dataset.loadedCount).toBe("0");
  expect(limit).toBe("3");
  for (const [index, ms] of [
    175, 51, 48, 49, 34, 31, 46, 30, 31, 44, 32, 45,
  ].entries()) {
    page(String(index), "finishing-edits");
    act(() => vi.advanceTimersByTime(ms));
    expect(center.queryByText(/입력을 마치고/)).toBeNull();
    expect(bar.getAttribute("aria-label")).toBe(preparing.progressText);
    page(String(index), "processing");
    act(() => vi.advanceTimersByTime(1));
  }
  const lines = [preparing.progressText];
  for (const progressText of ["블록 검출", "001.webp", "글자 인식 준비 중"]) {
    lines.unshift(progressText);
    view.rerender(
      progressCenter({ ...preparing, status: "running", progressText }, [
        ...lines,
      ]),
    );
    act(() => vi.advanceTimersByTime(7));
    expect(bar.getAttribute("aria-label")).toBe(preparing.progressText);
  }
  act(() => vi.advanceTimersByTime(600));
  expect(bar.getAttribute("aria-label")).toBe("글자 인식 준비 중");
  expect(center.getByRole("button", { name: "현재 작업 취소" })).toBe(cancel);
  expect(center.getByRole("log")).toBe(log);
  expect(log.dataset.visibleLimit).toBe(limit);
  expect(within(log).getByText("블록 검출")).toBeTruthy();
  expect(within(log).queryByText("글자 인식 준비 중")).toBeNull();
});

it("uses the progress headline for a slow save, with immediate recovery and retry on the right page", async () => {
  const { center, page, retry } = await openPreparingCenter();
  const bar = center.getByRole("progressbar");
  page("A", "finishing-edits");
  act(() => vi.advanceTimersByTime(1_550));
  expect(bar.getAttribute("aria-label")).toContain("입력을 마치고");
  expect(
    center.queryByRole("button", { name: "저장 후 다시 시도" }),
  ).toBeNull();
  page("B", "finishing-edits");
  expect(bar.getAttribute("aria-label")).toBe(preparing.progressText);
  page("B", "waiting", "저장에 실패했습니다");
  expect(center.getByText("저장에 실패했습니다")).toBeTruthy();
  fireEvent.click(center.getByRole("button", { name: "저장 후 다시 시도" }));
  expect(retry).toHaveBeenCalledWith("B");
  page("B", "processing");
  act(() => vi.advanceTimersByTime(1500));
  expect(center.queryByText("저장에 실패했습니다")).toBeNull();
  expect(bar.getAttribute("aria-label")).toBe(preparing.progressText);
});

it("does not accumulate short saves or mask a transfer or cancellation during startup", async () => {
  const { center, page, view } = await openPreparingCenter();
  const bar = center.getByRole("progressbar");
  page("A", "finishing-edits");
  act(() => vi.advanceTimersByTime(932));
  page("B", "finishing-edits");
  act(() => vi.advanceTimersByTime(599));
  expect(bar.getAttribute("aria-label")).toBe(preparing.progressText);
  const download = { ...preparing, ...transfer };
  view.rerender(progressCenter(download, [download.progressText]));
  expect(bar.getAttribute("aria-label")).toBe(transfer.progressText);
  act(() => vi.advanceTimersByTime(900));
  expect(bar.getAttribute("aria-label")).toBe(transfer.progressText);
  view.rerender(
    progressCenter(
      { ...preparing, status: "cancelling", progressText: "취소 중" },
      [],
    ),
  );
  expect(bar.getAttribute("aria-label")).toBe("취소 중");
  expect(center.getByRole("button", { name: "취소 요청 중…" })).toHaveProperty(
    "disabled",
    true,
  );
  view.rerender(progressCenter({ ...preparing, status: "cancelled" }, []));
  expect(center.queryByRole("log")).toBeNull();
});

it("presents a page burst once with its count and history and keeps old rows mounted", async () => {
  vi.useFakeTimers();
  const events = bridge();
  const view = render(progressCenter(model, ["이전 페이지"]));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
  const center = within(screen.getByRole("region", { name: "작업 센터" }));
  const previousRow = center.getByText("이전 페이지");
  const bar = center.getByRole("progressbar");
  const lines = ["이전 페이지"];
  for (const [index, progressText] of [
    "결과 확인",
    "결과 정리",
    "글자 인식",
    "다음 페이지 분석",
  ].entries()) {
    const job = { ...model, progressText, progressCurrent: index + 1 };
    act(() => events.job(job));
    act(() => vi.advanceTimersByTime(20));
    lines.unshift(progressText);
    view.rerender(progressCenter(job, [...lines]));
    expect(bar.getAttribute("aria-label")).toBe(model.progressText);
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
    expect(center.queryByText("결과 확인")).toBeNull();
  }
  act(() => vi.advanceTimersByTime(300));
  expect(bar.getAttribute("aria-label")).toBe("다음 페이지 분석");
  expect(bar.getAttribute("aria-valuenow")).toBe("4");
  expect(center.getAllByText("다음 페이지 분석")).toHaveLength(1);
  expect(center.getByText("이전 페이지")).toBe(previousRow);
  expect(within(center.getByRole("log")).getByText("결과 확인")).not.toBeNull();
});

it("bounds updates during continuous traffic and never replays buffered progress after cancellation", async () => {
  vi.useFakeTimers();
  const events = bridge();
  const cancel = vi.fn();
  const view = render(progressCenter(model, [], cancel));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
  const bar = screen.getByRole("progressbar");
  const seen = new Set<string | null>();
  for (let i = 1; i <= 20; i++) {
    const job = {
      ...model,
      progressCurrent: i,
      progressText: `원문 제거 ${i}`,
    };
    act(() => events.job(job));
    view.rerender(progressCenter(job, [], cancel));
    act(() => vi.advanceTimersByTime(50));
    seen.add(bar.getAttribute("aria-valuenow"));
  }
  expect(seen.size).toBeLessThanOrEqual(4);
  expect(Number(bar.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(10);
  act(() => events.job({ ...model, progressText: "대기 중이던 문구" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 작업 취소" }));
  expect(cancel).toHaveBeenCalledOnce();
  act(() =>
    events.job({ ...model, status: "cancelling", progressText: "취소 중" }),
  );
  expect(screen.getByRole("button", { name: "취소 요청 중…" })).toHaveProperty(
    "disabled",
    true,
  );
  const failed = {
    ...model,
    status: "failed" as const,
    progressText: "처리 실패",
  };
  act(() => events.job(failed));
  view.rerender(progressCenter(failed, []));
  expect(screen.queryByRole("progressbar")).toBeNull();
  act(() => vi.advanceTimersByTime(800));
  expect(screen.queryByText("대기 중이던 문구")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("shows a fresh attempt and cleared history immediately, including after reopening", async () => {
  vi.useFakeTimers();
  window.mangaApi = createTestMangaGatewayStub();
  const view = render(progressCenter(model, ["지난 기록"]));
  await act(async () => {});
  const toggle = screen.getByRole("button", { name: "작업 센터 열기" });
  fireEvent.click(toggle);
  const resumed = { ...model, executionId: "new", progressText: "다시 시작" };
  view.rerender(progressCenter(resumed, ["지난 기록"]));
  expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe(
    "다시 시작",
  );
  view.rerender(progressCenter({ ...resumed, progressText: "한 단계 더" }, []));
  expect(screen.queryByRole("log")).toBeNull();
  const long = "17.1화 · 번역 · 긴 원고 파일명 · 다음 페이지 번역 결과 확인 중";
  view.rerender(progressCenter({ ...resumed, progressText: long }, []));
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  const label = within(
    screen.getByRole("region", { name: "작업 센터" }),
  ).getByText(long);
  Object.defineProperties(label, {
    clientHeight: { value: 34 },
    scrollHeight: { value: 51 },
  });
  fireEvent.pointerEnter(label);
  expect(screen.getByRole("tooltip").textContent).toBe(long);
  fireEvent.pointerLeave(label);
  act(() => vi.advanceTimersByTime(800));
  expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe(long);
});

function scopedWorkflow(): JobEvent {
  return {
    ...model,
    executionId: "first",
    workflowProgress: { pageCount: 6, stageCount: 2 },
    pageScope: {
      workId: "work",
      stages: ["translate", "sfx"],
      lettering: "ideogram",
      reviewBeforeGeneration: false,
      chapters: [
        { id: "first", title: "3화", total: 20, pages: [3, 6], done: [3, 6] },
        {
          id: "second",
          title: "4화",
          total: 14,
          pages: [1, 3, 4, 8],
          failed: [3],
        },
      ],
      active: { chapterId: "second", stage: "translate", page: 4 },
      stageDone: [1],
    },
  };
}

it("keeps scope, checkpoint and active page if live progress precedes the reconnect snapshot", async () => {
  const job = scopedWorkflow();
  const events = bridge(job);
  const { result } = renderHook(() => useStatusCenterTasks(model));
  const live = { ...job, pageScope: undefined };
  await act(async () => {
    events.job({
      ...live,
      pageStep: {
        chapterId: "second",
        stage: "sfx",
        page: 1,
        outcome: "saved",
      },
    });
    events.job({
      ...live,
      pageStep: { chapterId: "second", stage: "sfx", page: 4 },
    });
    events.job({ ...live, progressText: "latest" });
  });
  expect(result.current.selected.job).toMatchObject({
    progressText: "latest",
    pageScope: {
      chapters: [{ done: [3, 6] }, { failed: [3], done: [1] }],
      active: { stage: "sfx", page: 4 },
      stageDone: [1],
    },
  });
  act(() => events.job({ ...live, status: "cancelled" }));
  const next = { ...live, executionId: "second" };
  act(() => events.job(next));
  expect(result.current.selected.job?.pageScope).toBeUndefined();
});

it("shows precise partial ranges and keeps an open scope on its job while the center advances", async () => {
  const job = scopedWorkflow();
  const events = bridge(job);
  const view = render(progressCenter(job, []));
  fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
  const button = await screen.findByRole("button", {
    name: /3–4화 · 6페이지.*범위 보기/,
  });
  fireEvent.click(button);
  const scope = within(
    await screen.findByRole("dialog", { name: "작업 범위" }),
  );
  for (const text of [
    "완료 2페이지",
    "남은 3페이지",
    "확인 필요 1페이지",
    "3, 6페이지",
    "다음 단계 대기",
    "4페이지",
    "8페이지",
  ])
    expect(scope.getByText(text)).toBeDefined();
  expect(scope.getByText(/Ideogram · 자동 생성/)).toBeDefined();
  fireEvent.pointerDown(scope.getByText("3화"));
  expect(screen.getByRole("heading", { name: "작업 센터" })).toBeDefined();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("heading", { name: "작업 센터" })).toBeDefined();
  fireEvent.click(button);
  const next: JobEvent = {
    ...model,
    id: "next",
    pageScope: {
      workId: "different",
      stages: ["erase"],
      chapters: [{ id: "other", title: "9화", total: 100 }],
    },
  };
  act(() => {
    events.job({
      ...job,
      status: "partial",
      pageScope: undefined,
      pageStep: undefined,
    });
    events.job(next);
  });
  view.rerender(progressCenter(next, []));
  await screen.findByRole("button", { name: /9화 · 100페이지.*범위 보기/ });
  const end = within(screen.getByRole("dialog", { name: "작업 범위" }));
  expect(end.getByText("4화")).toBeDefined();
  expect(end.queryByText("9화")).toBeNull();
  expect(end.queryByText("진행 중")).toBeNull();
  expect(end.getByText("확인 필요 1페이지")).toBeDefined();
});
