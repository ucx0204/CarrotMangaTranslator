import { LibraryTree } from "../src/renderer/src/components/LibraryTree";
// @vitest-environment jsdom

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { ChapterBulkDeleteSelection } from "../src/renderer/src/components/ChapterBulkDeleteSelection";
import { ConfirmModal } from "../src/renderer/src/components/ConfirmModal";
import { LibraryEditModals } from "../src/renderer/src/components/LibraryEditModals";
import { useChapterBulkDelete } from "../src/renderer/src/hooks/useChapterBulkDelete";
import { useConfirmDialog } from "../src/renderer/src/hooks/useConfirmDialog";
import { useLibraryRenameActions } from "../src/renderer/src/hooks/useLibraryRenameActions";
import { useReorderChaptersAction } from "../src/renderer/src/hooks/useReorderChaptersAction";
import type {
  ChapterSnapshot,
  DeleteChaptersRequest,
  LibraryIndex,
} from "../src/shared/libraryTypes";

const TS = "2026-01-01T00:00:00.000Z";
const WORK = "11111111-1111-4111-8111-111111111111";
const chapterId = (index: number) =>
  `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`;

function makeLibrary(count: number, removed: string[] = []): LibraryIndex {
  const ids = Array.from({ length: count }, (_, index) =>
    chapterId(index + 1),
  ).filter((id) => !removed.includes(id));
  return {
    workOrder: [WORK],
    works: [
      {
        id: WORK,
        title: "누적 작품",
        chapterOrder: ids,
        createdAt: TS,
        updatedAt: TS,
        chapters: ids.map((id) => ({
          id,
          workId: WORK,
          title: `${Number(id.slice(-12))}권`,
          status: "completed",
          pageCount: 10,
          createdAt: TS,
          updatedAt: TS,
        })),
      },
    ],
  };
}

const deleteChapters = vi.fn();
const getLibrary = vi.fn();
const pushStatus = vi.fn();
const clearCurrentChapter = vi.fn();
const saveNow = vi.fn(async () => undefined);
const openContext = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.mangaApi = createTestMangaGatewayStub({ deleteChapters, getLibrary });
});

afterEach(() => {
  cleanup();
  window.mangaApi = createTestMangaGatewayStub();
});

it.each(["work", "chapter"] as const)(
  "lets users rename a %s without moving result folders",
  async (kind) => {
    const rename = vi.fn(async () => makeLibrary(5));
    window.mangaApi = createTestMangaGatewayStub({
      deleteChapters,
      getLibrary,
      ...(kind === "work" ? { renameWork: rename } : { renameChapter: rename }),
    });
    render(<LibraryEditHarness />);
    fireEvent.click(
      screen.getByRole("button", {
        name: kind === "work" ? "작품 열기" : "화 열기",
      }),
    );
    const option = screen.getByRole("checkbox", {
      name: "결과 폴더도 함께 변경",
    }) as HTMLInputElement;
    expect(option.checked).toBe(true);
    fireEvent.click(option);
    const input = screen.getByRole("textbox", { name: "새 이름" });
    fireEvent.change(input, { target: { value: " 새 제목 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(rename).toHaveBeenCalledExactlyOnceWith(
        kind === "work" ? WORK : chapterId(1),
        "새 제목",
        false,
      ),
    );
  },
);

it("defaults each new rename dialog to moving result folders", async () => {
  const renameWork = vi.fn(async () => makeLibrary(5));
  window.mangaApi = createTestMangaGatewayStub({
    deleteChapters,
    getLibrary,
    renameWork,
  });
  render(<LibraryEditHarness />);
  fireEvent.click(screen.getByRole("button", { name: "작품 열기" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "결과 폴더도 함께 변경" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  fireEvent.click(screen.getByRole("button", { name: "작품 열기" }));
  expect(
    (
      screen.getByRole("checkbox", {
        name: "결과 폴더도 함께 변경",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "새 이름" }), {
    target: { value: "새 제목" },
  });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() =>
    expect(renameWork).toHaveBeenCalledExactlyOnceWith(WORK, "새 제목", true),
  );
});

function Harness({
  currentChapter = null,
  jobActive = false,
}: {
  currentChapter?: ChapterSnapshot | null;
  jobActive?: boolean;
}) {
  const [library, setLibrary] = React.useState(() => makeLibrary(5));
  const confirm = useConfirmDialog();
  const reorder = useReorderChaptersAction({ library, setLibrary, pushStatus });
  const controller = useChapterBulkDelete({
    askConfirm: confirm.askConfirm,
    clearCurrentChapter,
    currentChapter,
    dirty: true,
    library,
    pushStatus,
    saveNow,
    setLibrary,
  });
  return (
    <>
      <button onClick={() => controller.open(WORK)}>열기</button>
      {controller.work ? (
        <ChapterBulkDeleteSelection
          controller={{ ...controller, work: controller.work }}
          currentChapterId={currentChapter?.id ?? null}
          jobActive={jobActive}
          onReorderChapter={reorder}
        />
      ) : null}
      {confirm.confirmDialog ? (
        <ConfirmModal
          {...confirm.confirmDialog}
          onConfirm={() => confirm.resolveConfirmDialog(true)}
          onCancel={() => confirm.resolveConfirmDialog(false)}
        />
      ) : null}
    </>
  );
}

function checkbox(title: string): HTMLInputElement {
  return screen.getByRole("checkbox", { name: `${title} 선택` });
}

async function openDialog(): Promise<HTMLElement> {
  fireEvent.click(screen.getByText("열기"));
  return screen.findByRole("region", { name: "화 선택" });
}

describe("chapter selection reorder", () => {
  const transfer = {
    setData: vi.fn(),
    setDragImage: vi.fn(),
    dropEffect: "",
    effectAllowed: "",
  };
  function dragRow(n: number) {
    const row = checkbox(n + "권").closest<HTMLElement>("[draggable]");
    if (!row) throw new Error("Missing chapter row");
    return row;
  }
  function dragEvent(row: HTMLElement, name: string, y: number) {
    const event = new MouseEvent(name, {
      bubbles: true,
      cancelable: true,
      clientY: y,
    });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    fireEvent(row, event);
  }
  function checkedOrder() {
    return screen
      .getAllByRole("checkbox", { checked: true })
      .map((input) => input.getAttribute("aria-label"));
  }
  it.each([
    ["before", 1, -1, [2, 4, 1, 3, 5]],
    ["after", 5, 1, [1, 3, 5, 2, 4]],
  ] as const)(
    "drops the checked chapters %s the target in one save",
    async (edge, target, y, order) => {
      const reorderChapters = vi.fn(async (_workId: string, ids: string[]) => {
        const library = makeLibrary(5);
        const work = library.works[0];
        work.chapterOrder = ids;
        work.chapters.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        return library;
      });
      window.mangaApi = createTestMangaGatewayStub({ reorderChapters });
      render(<Harness />);
      await openDialog();
      fireEvent.click(checkbox("4권"));
      fireEvent.click(checkbox("2권"));
      expect(reorderChapters).not.toHaveBeenCalled();
      dragEvent(dragRow(4), "dragstart", 0);
      dragEvent(dragRow(target), "dragover", y);
      expect(screen.getByText("화 2개 이동")).toBeTruthy();
      expect(dragRow(target).dataset.dropEdge).toBe(edge);
      dragEvent(dragRow(target), "drop", y);
      await waitFor(() =>
        expect(reorderChapters).toHaveBeenCalledExactlyOnceWith(
          WORK,
          order.map(chapterId),
        ),
      );
      expect(
        screen
          .getAllByRole("checkbox")
          .map((el) => el.getAttribute("aria-label")),
      ).toEqual(order.map((n) => n + "권 선택"));
      expect(checkedOrder()).toEqual(["2권 선택", "4권 선택"]);
      expect(screen.queryByText("화 2개 이동")).toBeNull();
    },
  );
  it("ignores unchecked drags, a cancelled drag, and drops within the selection", async () => {
    const reorderChapters = vi.fn();
    window.mangaApi = createTestMangaGatewayStub({ reorderChapters });
    const view = render(<Harness />);
    await openDialog();
    fireEvent.click(checkbox("2권"));
    fireEvent.click(checkbox("4권"));
    dragEvent(dragRow(1), "dragstart", 0);
    dragEvent(dragRow(5), "drop", 1);
    dragEvent(dragRow(2), "dragstart", 0);
    dragEvent(dragRow(4), "drop", 0);
    dragEvent(dragRow(2), "dragend", 0);
    dragEvent(dragRow(5), "drop", 1);
    expect(screen.queryByText("화 2개 이동")).toBeNull();
    view.rerender(<Harness jobActive />);
    expect(dragRow(2).draggable).toBe(false);
    fireEvent.keyDown(checkbox("2권"), { key: "ArrowUp", altKey: true });
    expect(reorderChapters).not.toHaveBeenCalled();
    expect(checkedOrder()).toEqual(["2권 선택", "4권 선택"]);
  });
  it("rolls back consecutive failed moves to the last confirmed order", async () => {
    let rejectFirst: (error: Error) => void = () => {};
    const first = new Promise<LibraryIndex>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const reorderChapters = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockRejectedValue(new Error("second write failed"));
    window.mangaApi = createTestMangaGatewayStub({ reorderChapters });
    render(<Harness />);
    await openDialog();
    fireEvent.click(checkbox("2권"));
    fireEvent.click(checkbox("4권"));
    fireEvent.keyDown(checkbox("2권"), { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(checkbox("4권"), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(reorderChapters).toHaveBeenCalledTimes(1));
    rejectFirst(new Error("first write failed"));
    await waitFor(() => expect(pushStatus).toHaveBeenCalledTimes(2));
    expect(reorderChapters.mock.calls.map((call) => call[1])).toEqual([
      [2, 4, 1, 3, 5].map(chapterId),
      [1, 2, 4, 3, 5].map(chapterId),
    ]);
    expect(
      screen
        .getAllByRole("checkbox")
        .map((el) => el.getAttribute("aria-label")),
    ).toEqual([1, 2, 3, 4, 5].map((n) => n + "권 선택"));
    expect(checkedOrder()).toEqual(["2권 선택", "4권 선택"]);
  });
  it("restores the previous order and selection when a keyboard group move fails to save", async () => {
    const reorderChapters = vi.fn().mockRejectedValue(new Error("disk full"));
    window.mangaApi = createTestMangaGatewayStub({ reorderChapters });
    render(<Harness />);
    await openDialog();
    fireEvent.click(checkbox("2권"));
    fireEvent.click(checkbox("4권"));
    fireEvent.keyDown(checkbox("2권"), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(pushStatus).toHaveBeenCalledOnce());
    expect(reorderChapters).toHaveBeenCalledExactlyOnceWith(
      WORK,
      [2, 4, 1, 3, 5].map(chapterId),
    );
    expect(screen.getAllByRole("checkbox")[0]).toBe(checkbox("1권"));
    expect(checkedOrder()).toEqual(["2권 선택", "4권 선택"]);
  });
});

describe("chapter bulk delete", () => {
  it("opens the selected work context even when no chapter is open", () => {
    render(<LibraryEditHarness count={0} />);
    fireEvent.click(screen.getByRole("button", { name: "누적 작품 작업" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "용어/기억" }));
    expect(openContext).toHaveBeenCalledWith(WORK);
  });

  it("starts selection directly in the work list and leaves rename separate", async () => {
    render(<LibraryEditHarness />);
    fireEvent.click(screen.getByRole("button", { name: "누적 작품 작업" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "화 선택" }));
    const picker = await screen.findByRole("region", {
      name: "화 선택",
    });
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(within(picker).getAllByRole("checkbox")).toHaveLength(5);
    fireEvent.click(within(picker).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("region", { name: "화 선택" })).toBe(null);
    expect(deleteChapters).not.toHaveBeenCalled();
  });

  it("does not offer a work-wide picker while renaming a chapter", () => {
    render(<LibraryEditHarness />);
    fireEvent.click(screen.getByRole("button", { name: "화 열기" }));
    expect(screen.getByRole("dialog", { name: "화 이름 변경" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "화 골라서 삭제…" })).toBe(
      null,
    );
  });

  it("keeps chapter selection and focus anchored through repeated filtered visits", async () => {
    render(<LibraryEditHarness count={60} />);
    const input = screen.getByRole("textbox", { name: "보관함 검색" });
    for (const query of ["48권", "56권"]) {
      fireEvent.change(input, { target: { value: query } });
      expect(document.querySelectorAll(".chapter-select")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "누적 작품 작업" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "화 선택" }));
      const picker = await screen.findByRole("region", { name: "화 선택" });
      expect(input).toHaveProperty("disabled", true);
      expect(document.activeElement).toBe(checkbox("1권"));
      expect(within(picker).getAllByRole("checkbox")).toHaveLength(60);
      fireEvent.click(checkbox("1권"));
      fireEvent.click(
        within(picker).getByRole("button", { name: "누적 작품 작업" }),
      );
      const select = screen.getByRole("menuitem", { name: "화 선택" });
      expect(select).toHaveProperty("disabled", true);
      fireEvent.keyDown(select, { key: "Escape" });
      expect(checkbox("1권").checked).toBe(true);
      fireEvent.click(within(picker).getByRole("button", { name: "취소" }));
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "누적 작품 작업" }),
      );
      expect(input).toHaveProperty("value", query);
      expect(input).toHaveProperty("disabled", false);
      expect(document.querySelectorAll(".chapter-select")).toHaveLength(1);
      expect(screen.getByText(query)).toBeTruthy();
    }
    expect(deleteChapters).not.toHaveBeenCalled();
  });

  it("does not offer chapter deletion for an empty work", () => {
    render(<LibraryEditHarness count={0} />);
    fireEvent.click(screen.getByRole("button", { name: "작품 열기" }));
    expect(screen.getByRole("dialog", { name: "작품 이름 변경" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "화 골라서 삭제…" })).toBe(
      null,
    );
  });

  it("selects a Shift range and reports the selection size", async () => {
    render(<Harness />);
    const dialog = await openDialog();
    expect(
      within(dialog).getByText("전체 5개 중 0개 선택 · 0페이지"),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "선택한 화 0개 삭제" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(checkbox("2권"));
    fireEvent.click(checkbox("4권"), { shiftKey: true });
    expect(
      ["1권", "2권", "3권", "4권", "5권"].map(
        (title) => checkbox(title).checked,
      ),
    ).toEqual([false, true, true, true, false]);
    expect(
      within(dialog).getByText("전체 5개 중 3개 선택 · 30페이지"),
    ).toBeTruthy();
    fireEvent.click(checkbox("3권"), { shiftKey: true });
    expect(checkbox("2권").checked).toBe(false);
    expect(checkbox("3권").checked).toBe(false);
    expect(checkbox("4권").checked).toBe(true);
  });

  it("never calls the gateway when the confirmation is cancelled", async () => {
    render(<Harness />);
    await openDialog();
    fireEvent.click(checkbox("1권"));
    fireEvent.click(screen.getByRole("button", { name: "선택한 화 1개 삭제" }));
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "화 1개 삭제" }),
      ).getByRole("button", { name: "취소" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "화 1개 삭제" })).toBe(null),
    );
    expect(deleteChapters).not.toHaveBeenCalled();
    expect(checkbox("1권").checked).toBe(true);
  });

  it("deletes the selection, clears an open deleted chapter, and closes", async () => {
    deleteChapters.mockImplementation(
      async (request: DeleteChaptersRequest) => ({
        library: makeLibrary(5, request.chapterIds),
        deletedChapterIds: request.chapterIds,
        failures: [],
      }),
    );
    render(
      <Harness
        currentChapter={{
          id: chapterId(1),
          workId: WORK,
          title: "1권",
          sourceKind: "images",
          status: "completed",
          pageOrder: [],
          pages: [],
          createdAt: TS,
          updatedAt: TS,
        }}
      />,
    );
    const dialog = await openDialog();
    expect(within(dialog).getByText("열려 있음")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "전체 선택" }));
    fireEvent.click(checkbox("5권"));
    fireEvent.click(screen.getByRole("button", { name: "선택한 화 4개 삭제" }));
    const confirm = await screen.findByRole("dialog", { name: "화 4개 삭제" });
    expect(within(confirm).getByText("1권, 2권, 3권 외 1개")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "선택한 화의 데이터와 기본 폴더에 생성된 파일을 삭제합니다. 작품과 용어/기억은 그대로 남습니다.",
      ),
    ).toBeTruthy();
    expect(
      within(confirm).getByRole("checkbox", {
        name: "직접 지정한 폴더에 생성된 파일도 삭제",
      }),
    ).toHaveProperty("checked", false);
    fireEvent.click(
      within(confirm).getByRole("button", { name: "화 4개 삭제" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "화 선택" })).toBe(null),
    );
    expect(saveNow).toHaveBeenCalledOnce();
    expect(deleteChapters).toHaveBeenCalledWith({
      workId: WORK,
      chapterIds: [1, 2, 3, 4].map(chapterId),
      removeCustomOutputs: false,
    });
    expect(clearCurrentChapter).toHaveBeenCalledOnce();
    expect(pushStatus).toHaveBeenCalledWith(
      "화 4개를 삭제했습니다. 작품과 용어/기억은 그대로 남습니다.",
    );
  });

  it("keeps the dialog open with only failed chapters selected after a partial failure", async () => {
    deleteChapters.mockImplementation(async () => ({
      library: makeLibrary(5, [chapterId(1)]),
      deletedChapterIds: [chapterId(1)],
      failures: [
        { chapterId: chapterId(2), title: "2권", message: "C:/secret/path" },
      ],
    }));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(<Harness />);
    const dialog = await openDialog();
    fireEvent.click(checkbox("1권"));
    fireEvent.click(checkbox("2권"));
    fireEvent.click(screen.getByRole("button", { name: "선택한 화 2개 삭제" }));
    fireEvent.click(await screen.findByRole("button", { name: "화 2개 삭제" }));
    expect(
      await within(dialog).findByText("화 1개 삭제 · 1개 삭제 실패"),
    ).toBeTruthy();
    expect(screen.queryByText("C:/secret/path")).toBe(null);
    expect(within(dialog).getByText("삭제 실패")).toBeTruthy();
    expect(
      within(dialog).getByText("실패한 화만 선택했습니다. 다시 시도해 주세요."),
    ).toBeTruthy();
    expect(pushStatus).toHaveBeenCalledWith("화 1개 삭제 · 1개 삭제 실패");
    expect(screen.queryByRole("checkbox", { name: "1권 선택" })).toBe(null);
    expect(checkbox("2권").checked).toBe(true);
    expect(
      within(dialog).getByText("전체 4개 중 1개 선택 · 10페이지"),
    ).toBeTruthy();
    consoleError.mockRestore();
  });

  it("reloads the library and explains when the whole request fails", async () => {
    deleteChapters.mockRejectedValue(new Error("selection changed"));
    getLibrary.mockResolvedValue(makeLibrary(5, [chapterId(5)]));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(<Harness />);
    const dialog = await openDialog();
    fireEvent.click(checkbox("5권"));
    fireEvent.click(screen.getByRole("button", { name: "선택한 화 1개 삭제" }));
    fireEvent.click(await screen.findByRole("button", { name: "화 1개 삭제" }));
    expect(
      await within(dialog).findByText("선택한 화를 삭제하지 못했습니다"),
    ).toBeTruthy();
    expect(getLibrary).toHaveBeenCalledOnce();
    expect(pushStatus).toHaveBeenCalledWith("선택한 화를 삭제하지 못했습니다.");
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: "5권 선택" })).toBe(null),
    );
    consoleError.mockRestore();
  });
});

function LibraryEditHarness({ count = 5 }: { count?: number }) {
  const [library, setLibrary] = React.useState(() => makeLibrary(count));
  const currentChapterRef = React.useRef<ChapterSnapshot | null>(null);
  const actions = useLibraryRenameActions({
    askConfirm: async () => false,
    applyChapter: vi.fn(),
    clearCurrentChapter,
    clearDirtyTracking: vi.fn(),
    currentChapter: null,
    currentChapterRef,
    dirty: false,
    library,
    pushStatus,
    resetSaveBaseline: vi.fn(),
    saveNow,
    setCurrentChapter: vi.fn(),
    setLibrary,
    setSelectedBlockId: vi.fn(),
    setSelectedPageId: vi.fn(),
  });
  return (
    <>
      <button onClick={() => actions.renameWork(WORK)}>작품 열기</button>
      <button onClick={() => actions.renameChapter(chapterId(1))}>
        화 열기
      </button>
      <LibraryTree
        collapsed={false}
        otherPanelCollapsed={false}
        library={library}
        currentChapterId={null}
        jobActive={false}
        onOpenChapter={() => {}}
        onRenameWork={actions.renameWork}
        onRenameChapter={actions.renameChapter}
        onReorderChapter={() => {}}
        onToggleOtherPanel={() => {}}
        contextActions={{
          selection: actions.chapterBulkDelete,
          openContext,
          deleteTarget: (target) => void actions.deleteRenameTarget(target),
        }}
      />
      <LibraryEditModals
        onCancelRename={() => actions.setRenameTarget(null)}
        onSubmitRename={(title, moveResultFolders) =>
          void actions.submitRename(title, moveResultFolders)
        }
        renameBusy={actions.renameBusy}
        renameTarget={actions.renameTarget}
      />
    </>
  );
}
