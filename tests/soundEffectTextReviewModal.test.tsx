// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SoundEffectTextReviewModal } from "../src/renderer/src/components/SoundEffectTextReviewModal";
import { SoundEffectTextReviewDialog } from "../src/renderer/src/components/SoundEffectTextReviewDialog";
import { StatusDockButton } from "../src/renderer/src/components/StatusDockButton";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import type { SoundEffectTextReview } from "../src/shared/soundEffectTextReview";
import type { JobEvent } from "../src/shared/jobTypes";

const sessionId = "11111111-1111-4111-8111-111111111111";
const review: SoundEffectTextReview = {
  sessionId,
  pages: ["one", "two"].map((pageId) => ({
    pageId,
    name: `${pageId}.png`,
    imagePath: `${pageId}.png`,
    width: 800,
    height: 1200,
    review: {
      sessionId,
      regions: [
        {
          id: pageId,
          sourceText: "ゴ",
          translatedText: "고오",
          sourceBbox: { x: 100, y: 200, w: 200, h: 100 },
        },
      ],
    },
  })),
};

beforeEach(() => {
  window.mangaApi = createTestMangaGatewayStub({
    getPageImageDataUrl: async () => "data:image/png;base64,AA==",
  });
});
afterEach(cleanup);

it("hands focus from an open page range to a workflow review without stacking dialogs", async () => {
  const job: JobEvent = {
    id: "workflow",
    kind: "gemma-analysis",
    status: "running",
    progressText: "효과음 번역",
    workflowProgress: { pageCount: 2, stageCount: 1 },
    pageScope: {
      workId: "work",
      chapters: [{ id: "chapter", title: "1화", total: 2 }],
      stages: ["sfx"],
      lettering: "ideogram",
      reviewBeforeGeneration: true,
    },
  };
  const listeners = new Set<(event: JobEvent) => void>();
  window.mangaApi = createTestMangaGatewayStub({
    onJobEvent: (listen) => {
      listeners.add(listen);
      return () => {
        listeners.delete(listen);
      };
    },
    getActiveJobs: async () => [job],
    getActiveAppOperations: async () => [],
    getPageImageDataUrl: async () => "data:image/png;base64,AA==",
  });
  render(
    <>
      <StatusDockButton
        jobState={job}
        progressSnapshot={null}
        showProgressBar={false}
        statusLines={[]}
        onCancelJob={vi.fn()}
        onClear={vi.fn()}
      />
      <SoundEffectTextReviewDialog />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: /작업 센터 열기/ }));
  fireEvent.click(await screen.findByRole("button", { name: /범위 보기/ }));
  expect(screen.getByRole("dialog", { name: "작업 범위" })).toBeDefined();
  act(() => {
    for (const listener of listeners)
      listener({
        ...job,
        soundEffectTextReview: review,
        progressText: "효과음 번역문 확인",
      });
  });
  expect(screen.queryByRole("dialog", { name: "작업 범위" })).toBeNull();
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
    true,
  );
  await screen.findByRole("textbox", { name: "번역문 1" });
});

it("blocks Escape while a batch submission is busy", () => {
  const onClose = vi.fn();
  render(
    <SoundEffectTextReviewModal
      review={review}
      busy
      onClose={onClose}
      onConfirm={vi.fn()}
    />,
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps edits across pages and confirms the entire batch together", async () => {
  const onConfirm = vi.fn();
  render(
    <SoundEffectTextReviewModal
      review={review}
      onConfirm={onConfirm}
      onClose={vi.fn()}
    />,
  );
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "전체 확정 후 생성",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "번역문 1" }), {
    target: { value: "수정된 첫 효과음" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "원문 1" }), {
    target: { value: "ゴゴゴ" },
  });
  fireEvent.click(screen.getByRole("button", { name: /two.png/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "번역문 1" }), {
    target: { value: "두 번째 효과음" },
  });
  fireEvent.click(screen.getByRole("button", { name: /one.png/ }));
  expect(
    (screen.getByRole("textbox", { name: "번역문 1" }) as HTMLInputElement)
      .value,
  ).toBe("수정된 첫 효과음");
  expect(
    (screen.getByRole("textbox", { name: "원문 1" }) as HTMLInputElement).value,
  ).toBe("ゴゴゴ");
  expect(onConfirm).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "전체 확정 후 생성",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "전체 확정 후 생성" }));
  await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  expect(onConfirm.mock.calls[0][0]).toMatchObject([
    {
      pageId: "one",
      translations: [
        { regionId: "one", text: "수정된 첫 효과음", sourceText: "ゴゴゴ" },
      ],
    },
    {
      pageId: "two",
      translations: [{ regionId: "two", text: "두 번째 효과음" }],
    },
  ]);
});

it("uses the newly selected effect as the reference after unmatching and linking in reverse", async () => {
  const input = structuredClone(review);
  const { regions } = input.pages[0].review;
  regions.push({
    ...regions[0],
    id: "anchor",
    translatedText: "쿵",
    sourceBbox: { x: 600, y: 500, w: 200, h: 100 },
  });
  const onConfirm = vi.fn();
  render(
    <SoundEffectTextReviewModal
      review={input}
      onConfirm={onConfirm}
      onClose={vi.fn()}
    />,
  );
  const peer = await screen.findByRole("checkbox", {
    name: "2번과 스타일 맞추기",
  });
  fireEvent.click(peer);
  fireEvent.click(peer);
  fireEvent.focus(screen.getByRole("textbox", { name: "번역문 2" }));
  const first = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "1번과 스타일 맞추기",
  });
  expect(first.checked).toBe(false);
  fireEvent.click(first);
  expect(first.checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /two.png/ }));
  const submit = screen.getByRole<HTMLButtonElement>("button", {
    name: "전체 확정 후 생성",
  });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  expect(onConfirm.mock.calls[0][0]).toMatchObject([
    {
      pageId: "one",
      translations: [
        { regionId: "one", styleGroupId: "anchor" },
        { regionId: "anchor", styleGroupId: "anchor" },
      ],
    },
    { pageId: "two", translations: [{ regionId: "two", styleGroupId: "two" }] },
  ]);
});

it.each(["button", "escape"])(
  "keeps a failed confirmation editable and cancels the actual job with %s",
  async (method) => {
    let emit: (event: JobEvent) => void = () => {};
    const confirm = vi.fn(async () => {
      throw new Error("확정 실패");
    });
    const cancel = vi.fn(async () => ({ cancelled: true }));
    window.mangaApi = createTestMangaGatewayStub({
      onJobEvent: (listener) => {
        emit = listener;
        return () => {};
      },
      getPageImageDataUrl: async () => "data:image/png;base64,AA==",
      confirmSoundEffectTextReview: confirm,
      cancelJob: cancel,
    });
    render(<SoundEffectTextReviewDialog />);
    act(() =>
      emit({
        id: "job",
        kind: "sound-effect-translation",
        status: "running",
        progressText: "review",
        soundEffectTextReview: review,
      }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "전체 확정 후 생성",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "전체 확정 후 생성" }));
    await screen.findByText("확정 실패");
    expect(screen.getByRole("dialog")).toBeTruthy();
    if (method === "escape") fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "취소" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ jobId: "job" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);

it("restores a waiting workflow review after remount, then serves other jobs in order", async () => {
  const first: JobEvent = {
    id: "workflow-1",
    kind: "gemma-analysis",
    workflowProgress: { pageCount: 2, stageCount: 3 },
    status: "running",
    progressText: "review",
    soundEffectTextReview: review,
  };
  const second: JobEvent = {
    ...first,
    id: "workflow-2",
    soundEffectTextReview: {
      ...review,
      sessionId: "22222222-2222-4222-8222-222222222222",
    },
  };
  let emit: (event: JobEvent) => void = () => {};
  const confirm = vi.fn(async () => true);
  window.mangaApi = createTestMangaGatewayStub({
    onJobEvent: (listener) => {
      emit = listener;
      return () => {};
    },
    getActiveJobs: async () => [first],
    getPageImageDataUrl: async () => "data:image/png;base64,AA==",
    confirmSoundEffectTextReview: confirm,
  });
  render(<SoundEffectTextReviewDialog />);
  const button = () =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: "전체 확정 후 생성",
    });
  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.change(screen.getByRole("textbox", { name: "번역문 1" }), {
    target: { value: "쾅" },
  });
  act(() => {
    emit(first);
    emit(second);
    emit(second);
  });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.click(button());
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: first.id,
        sessionId: review.sessionId,
        pages: expect.arrayContaining([
          expect.objectContaining({
            pageId: "one",
            translations: expect.arrayContaining([
              expect.objectContaining({ text: "쾅" }),
            ]),
          }),
        ]),
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "번역문 1" }).value,
    ).toBe("고오"),
  );
  act(() =>
    emit({ ...first, status: "completed", soundEffectTextReview: undefined }),
  );
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.click(button());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({
      jobId: second.id,
      sessionId: second.soundEffectTextReview?.sessionId,
    }),
  );
});

it("does not reopen a cancelled review from a late startup snapshot", async () => {
  const job: JobEvent = {
    id: "workflow",
    kind: "gemma-analysis",
    status: "running",
    progressText: "review",
    soundEffectTextReview: review,
  };
  let emit: (event: JobEvent) => void = () => {};
  let resolve!: (events: JobEvent[]) => void;
  window.mangaApi = createTestMangaGatewayStub({
    onJobEvent: (listener) => {
      emit = listener;
      return () => {};
    },
    getActiveJobs: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  render(<SoundEffectTextReviewDialog />);
  await act(async () => {
    emit({ ...job, status: "cancelled", soundEffectTextReview: undefined });
    resolve([job]);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("still accepts new live reviews after startup fails, and removes a cancelled job without losing the next review", async () => {
  const failed = new Error("offline");
  const reported = vi.spyOn(console, "error").mockImplementation(() => {});
  let emit!: (event: JobEvent) => void;
  window.mangaApi = createTestMangaGatewayStub({
    getActiveJobs: async () => {
      throw failed;
    },
    onJobEvent: (listen) => {
      emit = listen;
      return () => {};
    },
    getPageImageDataUrl: async () => "data:image/png;base64,AA==",
  });
  try {
    render(<SoundEffectTextReviewDialog />);
    await waitFor(() =>
      expect(reported).toHaveBeenCalledWith(
        "Could not restore sound effect review",
        failed,
      ),
    );
    const first: JobEvent = {
      id: "first",
      kind: "gemma-analysis",
      status: "running",
      progressText: "review",
      soundEffectTextReview: review,
    };
    const second: JobEvent = {
      ...first,
      id: "second",
      soundEffectTextReview: {
        ...review,
        sessionId: "22222222-2222-4222-8222-222222222222",
        pages: review.pages.slice(1),
      },
    };
    act(() => {
      emit(first);
      emit(second);
    });
    expect(await screen.findByText(/one.png/)).toBeDefined();
    act(() =>
      emit({ ...first, status: "cancelled", soundEffectTextReview: undefined }),
    );
    await waitFor(() => expect(screen.queryByText(/one.png/)).toBeNull());
    expect(screen.getByText(/two.png/)).toBeDefined();
    act(() =>
      emit({ ...second, status: "failed", soundEffectTextReview: undefined }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    reported.mockRestore();
  }
});
