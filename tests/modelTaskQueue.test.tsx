// @vitest-environment jsdom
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { preflightPageWorkflow } from "../src/shared/pageWorkflowPolicy";
import { createEmptyConditionalBatchSnapshot } from "../src/shared/conditionalBatchRules";
import { resolveDefaultAppSettings } from "../src/main/settings/appSettingsDefaults";
import { AutoInpaintingOptionsModal } from "../src/renderer/src/components/AutoInpaintingOptionsModal";
import { TranslationOptionsModal } from "../src/renderer/src/components/TranslationOptionsModal";
import { StatusDockButton } from "../src/renderer/src/components/StatusDockButton";
import { getToasts, dismissToast } from "../src/renderer/src/lib/toastStore";
import {
  ModelTaskQueueContext,
  type ModelTask,
} from "../src/renderer/src/hooks/modelTaskQueue";
import {
  useModelTaskQueue,
  type QueueOptions,
} from "../src/renderer/src/hooks/useModelTaskQueue";
import { pageWorkflowStartIssue } from "../src/renderer/src/hooks/useRunPageWorkflow";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";

function sample(title: string) {
  const page = {
    ...makePage({ blockPatch: { translatedText: "" } }),
    id: "page-" + title,
  };
  const chapter = {
    ...makeChapter(page),
    id: "chapter-" + title,
    workId: "work-" + title,
  };
  const work = {
    id: chapter.workId,
    title,
    chapterOrder: [chapter.id],
    chapters: [{ ...chapter, pageCount: 1 }],
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
  const targets = [{ chapterId: chapter.id, pageIds: [page.id] }];
  const workflow = {
    kind: "workflow",
    request: {
      plan: createPageWorkflowPlan(["detect", "sfx"]),
      selection: targets,
    },
  } satisfies ModelTask;
  const erase = {
    kind: "erase",
    request: { selection: [{ chapterId: chapter.id, mode: "all" }] },
  } satisfies ModelTask;
  const translation = {
    kind: "translation",
    request: {
      blockMode: "auto",
      workflowMode: "cumulative",
      selection: [{ chapterId: chapter.id, mode: "pending" }],
    },
  } satisfies ModelTask;
  return { page, chapter, work, workflow, erase, translation };
}
const a = sample("첫 작품"),
  b = sample("둘째 작품"),
  c = sample("셋째 작품");
const library = {
  works: [a.work, b.work, c.work],
  workOrder: [a.work.id, b.work.id, c.work.id],
};

function runners() {
  const translation = {
    pageWorkflowStartIssue: vi.fn<
      QueueOptions["translation"]["pageWorkflowStartIssue"]
    >(() => null),
    runPageWorkflow: vi.fn<QueueOptions["translation"]["runPageWorkflow"]>(
      async () => {},
    ),
    runTranslationFlow: vi.fn<
      QueueOptions["translation"]["runTranslationFlow"]
    >(async () => "completed"),
  };
  return {
    busy: true,
    provider: "gemma",
    library,
    flowActive: { current: false },
    translation,
    erase: vi.fn<QueueOptions["erase"]>(async () => {}),
    pushStatus: vi.fn(),
  };
}

beforeEach(() => {
  window.mangaApi = createTestMangaGatewayStub({
    getCodexAccount: async () => ({
      authenticated: false,
      accountKind: null,
      email: null,
      planType: null,
      requiresOpenaiAuth: false,
      appServerVersion: "test",
      models: [],
    }),
    listConditionalBatchSchemes: async () =>
      createEmptyConditionalBatchSnapshot(),
    preflightPageWorkflow: async (request) =>
      preflightPageWorkflow(request, [a.chapter, b.chapter, c.chapter]),
    getPageImageDataUrl: async () => "",
  });
});
afterEach(() => {
  cleanup();
  cancel.mockClear();
  direct.mockClear();
  for (const item of getToasts()) dismissToast(item.id);
  window.localStorage.clear();
});
describe("work-scoped model queue", () => {
  it("keeps the queue paused on undo of its last item even when the previous job is done", async () => {
    const options = runners();
    const { result, rerender } = renderHook(
      (props: QueueOptions) => useModelTaskQueue(props),
      { initialProps: options },
    );
    act(() => {
      result.current.enqueue(b.erase, b.chapter);
      result.current.togglePause();
    });
    const [entry] = result.current.waiting;
    act(() => result.current.remove(entry.id));
    expect(result.current.waiting).toHaveLength(0);
    rerender({ ...options, busy: false });
    const undo = getToasts()[0].action;
    act(() => undo?.onClick());
    expect(result.current.waiting).toEqual([entry]);
    expect(result.current.paused).toBe(true);
    expect(options.erase).not.toHaveBeenCalled();
    await act(async () => result.current.togglePause());
    expect(options.erase).toHaveBeenCalledOnce();
  });

  it("waits for the entire running flow, claims once and continues after rejection using fresh runners", async () => {
    const first = runners();
    const { result, rerender } = renderHook(
      (props: QueueOptions) => useModelTaskQueue(props),
      { initialProps: first, wrapper: React.StrictMode },
    );
    const request = structuredClone(a.workflow);
    act(() => {
      result.current.enqueue(request, a.chapter);
      result.current.enqueue(b.erase, b.chapter);
      result.current.enqueue(c.translation, c.chapter);
    });
    request.request.selection[0].pageIds.length = 0;
    expect(result.current.waiting[0].source).toEqual({
      id: a.chapter.id,
      workId: a.work.id,
    });
    expect(JSON.stringify(result.current.waiting)).not.toContain("imagePath");
    const live = runners();
    let fail: (error: Error) => void;
    let finish: () => void;
    live.translation.runPageWorkflow.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    live.erase.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    rerender({ ...live, busy: false, flowActive: { current: true } });
    expect(live.translation.runPageWorkflow).not.toHaveBeenCalled();
    live.translation.pageWorkflowStartIssue.mockReturnValue(
      "resource reserved",
    );
    rerender({ ...live, busy: false });
    expect(live.translation.runPageWorkflow).not.toHaveBeenCalled();
    live.translation.pageWorkflowStartIssue.mockReturnValue(null);
    rerender({ ...live, busy: false });
    expect(live.translation.runPageWorkflow).toHaveBeenCalledWith(
      a.workflow.request,
    );
    expect(first.translation.runPageWorkflow).not.toHaveBeenCalled();
    const current = result.current.current;
    expect(current?.source.workId).toBe(a.work.id);
    act(() => {
      result.current.remove(current?.id ?? "");
      result.current.move(current?.id ?? "", -1);
    });
    rerender({ ...live, busy: true });
    await act(async () => fail(new Error("provider offline")));
    expect(live.erase).not.toHaveBeenCalled();
    expect(live.pushStatus).toHaveBeenCalledWith(
      expect.stringContaining("provider offline"),
      a.chapter.id,
    );
    rerender({ ...live, busy: false });
    expect(live.erase).toHaveBeenCalledWith(
      b.erase.request.selection,
      undefined,
      b.work.id,
    );
    expect(live.translation.runTranslationFlow).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(live.translation.runTranslationFlow).toHaveBeenCalledWith({
      ...c.translation.request,
      queuedFrom: { id: c.chapter.id, workId: c.work.id },
    });
    expect(live.translation.runPageWorkflow).toHaveBeenCalledOnce();
    expect(result.current.current).toBeNull();
    expect(result.current.waiting).toEqual([]);
  });
  it("rejects mixed selections, deleted works and provider changes without blocking the next eligible item", async () => {
    const props = runners();
    const { result, rerender } = renderHook(
      (input: QueueOptions) => useModelTaskQueue(input),
      { initialProps: props },
    );
    act(() => {
      expect(result.current.enqueue(c.erase, b.chapter)).toBe(false);
      result.current.enqueue(c.erase, c.chapter);
      result.current.enqueue(a.workflow, a.chapter);
      result.current.enqueue(b.erase, b.chapter);
    });
    rerender({
      ...props,
      busy: false,
      provider: "openai-codex",
      library: { works: [a.work, b.work], workOrder: [a.work.id, b.work.id] },
    });
    await waitFor(() => expect(result.current.current).toBeNull());
    expect(props.translation.runPageWorkflow).not.toHaveBeenCalled();
    expect(props.erase).toHaveBeenCalledOnce();
    expect(props.erase).toHaveBeenCalledWith(
      b.erase.request.selection,
      undefined,
      b.work.id,
    );
    expect(props.pushStatus).toHaveBeenCalledWith(
      expect.stringContaining("엔진이 바뀌어"),
      a.chapter.id,
    );
  });
});

type View = "workflow" | "translation" | "erase" | "center";
const settings = resolveDefaultAppSettings({});
settings.ocr.pipeline = "hayai";
settings.modelProvider = "gemma";
const cancel = vi.fn();
const direct = vi.fn(async () => {});
function QueueFixture({
  options,
  view,
}: {
  options: QueueOptions;
  view: View;
}) {
  const queue = useModelTaskQueue(options);
  const { chapter, page } = view === "workflow" ? a : view === "erase" ? b : c;
  return (
    <ModelTaskQueueContext.Provider value={queue}>
      {view === "center" ? (
        <StatusDockButton
          jobState={{
            id: "job",
            kind: "gemma-analysis",
            status: "running",
            phase: "page_running",
            progressText: "running",
          }}
          progressSnapshot={null}
          showProgressBar={false}
          statusLines={["entry"]}
          onCancelJob={cancel}
          onClear={vi.fn()}
        />
      ) : view === "erase" ? (
        <AutoInpaintingOptionsModal
          chapter={chapter}
          currentPageId={page.id}
          initialScope="current"
          library={library}
          onStart={direct}
          onClose={vi.fn()}
        />
      ) : (
        <TranslationOptionsModal
          key={view}
          settings={settings}
          chapter={chapter}
          library={library}
          uiSettings={{
            hayaiTranslationUi: view === "workflow" ? "workflow" : "classic",
            showPagePickerThumbnails: false,
            pageWorkflowDefault: a.workflow.request.plan,
          }}
          pageWorkflowStartIssue={(req) =>
            pageWorkflowStartIssue(req, {
              settings,
              library,
              jobActive: options.busy,
            })
          }
          onStart={direct}
          onStartPageWorkflow={direct}
          onPersistDefaults={vi.fn()}
          onClose={vi.fn()}
        />
      )}
    </ModelTaskQueueContext.Provider>
  );
}

it("queues from the actual three dialogs and supports ordered moves, undo and pause without cancelling the running task", async () => {
  const options = runners();
  const view = render(<QueueFixture view="workflow" options={options} />);
  const submit = async () => {
    const button = screen.getByRole("button", { name: "대기열에 추가" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    if (screen.queryByText("선택 범위를 다시 번역할까요?")) {
      fireEvent.click(
        screen.getAllByRole("button", { name: "대기열에 추가" }).at(-1) ??
          button,
      );
    }
  };
  await submit();
  expect(getToasts()[0]?.message).toContain("1번째");
  view.rerender(<QueueFixture view="erase" options={options} />);
  await submit();
  expect(getToasts()[0]?.message).toContain("2번째");
  view.rerender(<QueueFixture view="translation" options={options} />);
  await submit();
  expect(getToasts()[0]?.message).toContain("3번째");
  expect(direct).not.toHaveBeenCalled();
  view.rerender(<QueueFixture view="center" options={options} />);
  fireEvent.click(
    screen.getByRole("button", { name: /작업 센터 열기 · 대기 3개/ }),
  );
  const row = (work: string) =>
    within(screen.getByRole("group", { name: new RegExp(work) }));
  const button = (work: string, name: string) =>
    row(work).getByRole("button", { name });
  const order = () =>
    screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(button(a.work.title, "위로 이동")).toHaveProperty("disabled", true);
  expect(button(c.work.title, "아래로 이동")).toHaveProperty("disabled", true);
  fireEvent.click(button(b.work.title, "위로 이동"));
  expect(order()[0]).toContain(b.work.title);
  expect(document.activeElement).toBe(button(b.work.title, "아래로 이동"));
  fireEvent.click(button(a.work.title, "아래로 이동"));
  expect(order()[1]).toContain(c.work.title);
  fireEvent.click(button(c.work.title, "대기열에서 빼기"));
  expect(order()).toHaveLength(2);
  expect(cancel).not.toHaveBeenCalled();
  const undo = getToasts()[0]?.action;
  expect(undo?.label).toBe("되돌리기");
  act(() => undo?.onClick());
  expect(order()[1]).toContain(c.work.title);
  fireEvent.click(screen.getByRole("button", { name: "일시정지" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 작업 취소" }));
  expect(cancel).toHaveBeenCalledOnce();
  view.rerender(
    <QueueFixture view="center" options={{ ...options, busy: false }} />,
  );
  expect(options.erase).not.toHaveBeenCalled();
  expect(order()).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "대기열 재개" }));
  await waitFor(() =>
    expect(options.translation.runPageWorkflow).toHaveBeenCalledOnce(),
  );
  expect(options.erase).toHaveBeenCalledWith(
    [{ chapterId: b.chapter.id, mode: "page-set", pageIds: [b.page.id] }],
    expect.objectContaining({
      bubbleLayout: expect.objectContaining({ enabled: true }),
    }),
    b.work.id,
  );
  expect(options.translation.runTranslationFlow).toHaveBeenCalledOnce();
  expect(options.erase.mock.invocationCallOrder[0]).toBeLessThan(
    options.translation.runTranslationFlow.mock.invocationCallOrder[0],
  );
  expect(
    options.translation.runTranslationFlow.mock.invocationCallOrder[0],
  ).toBeLessThan(
    options.translation.runPageWorkflow.mock.invocationCallOrder[0],
  );
  expect(screen.queryByRole("region", { name: /대기열/ })).toBeNull();
});

it.each(["erase", "workflow", "translation"] as const)(
  "keeps the %s dialog available if its work disappears before enqueue",
  async (view) => {
    const options = { ...runners(), library: { works: [], workOrder: [] } };
    render(<QueueFixture view={view} options={options} />);
    const button = screen.getByRole("button", { name: "대기열에 추가" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    if (screen.queryByText("선택 범위를 다시 번역할까요?")) {
      fireEvent.click(
        screen.getAllByRole("button", { name: "대기열에 추가" }).at(-1) ??
          button,
      );
    }
    expect(getToasts()[0]?.message).toContain("작품이나 화를 찾지 못했습니다");
    expect(direct).not.toHaveBeenCalled();
    expect(options.erase).not.toHaveBeenCalled();
    expect(options.translation.runTranslationFlow).not.toHaveBeenCalled();
    expect(options.translation.runPageWorkflow).not.toHaveBeenCalled();
  },
);

it("retains the selected scope and gives focus back to the work center after removing the last waiting item", async () => {
  const chapters = Array.from({ length: 6 }, (_, i) => ({
    ...b.work.chapters[0],
    id: b.chapter.id + i,
    title: i + 1 + "화",
  }));
  const work = {
    ...b.work,
    chapters,
    chapterOrder: chapters.map((ch) => ch.id),
  };
  const opts = {
    ...runners(),
    library: { works: [a.work, work], workOrder: [a.work.id, work.id] },
  };
  const { result } = renderHook(() => useModelTaskQueue(opts));
  act(() => {
    result.current.enqueue(
      {
        kind: "workflow",
        request: {
          selection: chapters.map((ch) => ({
            chapterId: ch.id,
            pageIds: [b.page.id],
          })),
          plan: createPageWorkflowPlan(["detect", "ocr"]),
        },
      },
      b.chapter,
    );
    result.current.enqueue(
      {
        kind: "translation",
        request: {
          ...b.translation.request,
          selection: chapters
            .slice(0, 2)
            .map((ch) => ({ chapterId: ch.id, mode: "pending" })),
        },
      },
      b.chapter,
    );
    result.current.enqueue(
      {
        kind: "workflow",
        request: {
          plan: createPageWorkflowPlan(["sfx"]),
          selection: a.workflow.request.selection,
        },
      },
      a.chapter,
    );
  });
  const center = () => (
    <ModelTaskQueueContext.Provider value={result.current}>
      <StatusDockButton
        jobState={{
          id: "finished",
          kind: "gemma-analysis",
          status: "completed",
          phase: "done",
          progressText: "완료",
        }}
        progressSnapshot={null}
        showProgressBar={false}
        statusLines={[]}
        onCancelJob={cancel}
        onClear={vi.fn()}
      />
    </ModelTaskQueueContext.Provider>
  );
  const view = render(center());
  act(() => getToasts()[0].action?.onClick());
  expect(await screen.findByText("1–6화 · 6페이지")).toBeDefined();
  expect(screen.getByText("1–2화 · 미완료 페이지만")).toBeDefined();
  expect(
    screen.getByRole("button", {
      name: /1화 · 1페이지 · 효과음 번역 범위 보기/,
    }),
  ).toBeDefined();
  for (let index = 0; index < 3; index++) {
    fireEvent.click(
      screen.getAllByRole("button", { name: "대기열에서 빼기" })[0],
    );
    view.rerender(center());
  }
  expect(result.current.waiting).toHaveLength(0);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "작업 센터" }),
  );
  expect(cancel).not.toHaveBeenCalled();
});

it("keeps a directly started classic translation visible until the entire flow returns", async () => {
  const options = { ...runners(), busy: false };
  let finish!: () => void;
  direct.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<QueueFixture view="translation" options={options} />);
  const go = await screen.findByRole("button", {
    name: /선택 범위 (이어서 )?번역$/,
  });
  await waitFor(() => expect(go).toHaveProperty("disabled", false));
  fireEvent.click(go);
  const overwrite = screen.queryByRole("button", {
    name: "선택 범위 다시 번역",
  });
  if (overwrite) fireEvent.click(overwrite);
  await waitFor(() => expect(direct).toHaveBeenCalledOnce());
  view.rerender(<QueueFixture view="center" options={options} />);
  fireEvent.click(screen.getByRole("button", { name: /작업 센터 열기/ }));
  fireEvent.click(screen.getByRole("button", { name: /셋째 작품.*범위 보기/ }));
  const dialog = screen.getByRole("dialog", { name: "작업 범위" });
  expect(within(dialog).getByText("셋째 작품")).toBeDefined();
  await act(async () => finish());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(options.translation.runTranslationFlow).not.toHaveBeenCalled();
});

it("resolves only the selected page numbers of an unopened chapter when opening details", async () => {
  const pageList = Array.from({ length: 9 }, (_, i) => ({
    ...b.page,
    id: "other-" + i,
  }));
  const other = {
    ...b.work.chapters[0],
    id: "other",
    title: "8화",
    pageCount: pageList.length,
  };
  const work = {
    ...b.work,
    chapters: [...b.work.chapters, other],
    chapterOrder: [b.chapter.id, other.id],
  };
  const options = {
    ...runners(),
    library: { works: [work], workOrder: [work.id] },
  };
  const read = vi.fn(async () => pageList);
  const readImage = vi.fn(async () => "");
  window.mangaApi = createTestMangaGatewayStub({
    getChapterPageMetadata: read,
    getPageImageDataUrl: readImage,
  });
  const { result } = renderHook(() => useModelTaskQueue(options));
  expect(result.current.workTitle?.(work.id)).toBe(work.title);
  expect(result.current.workTitle?.("missing")).toBeUndefined();
  act(() => {
    result.current.enqueue(
      {
        kind: "erase",
        request: {
          selection: [
            {
              chapterId: other.id,
              mode: "page-set",
              pageIds: ["other-1", "other-2", "other-7"],
            },
          ],
        },
      },
      b.chapter,
    );
  });
  render(
    <ModelTaskQueueContext.Provider value={result.current}>
      <StatusDockButton
        jobState={{
          id: "idle",
          kind: "inpainting",
          status: "idle",
          progressText: "",
        }}
        progressSnapshot={null}
        showProgressBar={false}
        statusLines={[]}
        onCancelJob={cancel}
        onClear={vi.fn()}
      />
    </ModelTaskQueueContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /작업 센터 열기/ }));
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: /8화 · 3페이지.*범위 보기/ }),
  );
  const dialog = screen.getByRole("dialog", { name: "대기 작업 범위" });
  expect(await within(dialog).findByText("2–3, 8페이지")).toBeDefined();
  expect(read).toHaveBeenCalledExactlyOnceWith(work.id, other.id);
  expect(readImage).not.toHaveBeenCalled();
});

it("keeps automatic lettering by default and the same scope dialog when a waiting workflow starts", async () => {
  const options = runners();
  let release!: () => void;
  options.translation.runPageWorkflow.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const view = render(<QueueFixture view="workflow" options={options} />);
  fireEvent.click(screen.getByRole("button", { name: /효과음 번역.*설정/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Ideogram 4.6" }));
  expect(
    screen.getByRole("checkbox", { name: "생성 전 번역문 확인" }),
  ).toHaveProperty("checked", false);
  const add = screen.getByRole("button", { name: "대기열에 추가" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  fireEvent.click(add);
  view.rerender(<QueueFixture view="center" options={options} />);
  fireEvent.click(
    screen.getByRole("button", { name: /작업 센터 열기 · 대기 1개/ }),
  );
  const target = screen.getByRole("button", { name: /첫 작품.*범위 보기/ });
  fireEvent.click(target);
  const dialog = screen.getByRole("dialog", { name: "대기 작업 범위" });
  expect(within(dialog).getByText(/Ideogram · 자동 생성/)).toBeDefined();
  expect(within(dialog).getByText("선택")).toBeDefined();
  expect(within(dialog).queryByText(/남은/)).toBeNull();
  view.rerender(
    <QueueFixture view="center" options={{ ...options, busy: false }} />,
  );
  await waitFor(() =>
    expect(options.translation.runPageWorkflow).toHaveBeenCalledOnce(),
  );
  const args = options.translation.runPageWorkflow.mock.calls[0];
  expect(args[0].plan.soundEffects).toMatchObject({
    lettering: "ideogram",
    reviewBeforeGeneration: false,
  });
  expect(screen.getByRole("dialog", { name: "작업 범위" })).toBe(dialog);
  expect(within(dialog).getByText("남은 1페이지")).toBeDefined();
  await act(async () => release());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(cancel).not.toHaveBeenCalled();
});
