/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppSidebar } from "../src/renderer/src/components/AppSidebar";
import { writeWorkspacePreference } from "../src/renderer/src/lib/workspacePreferences";
import type {
  ChapterSnapshot,
  LibraryIndex,
  MangaPage,
} from "../src/shared/libraryTypes";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("sidebar list panel switching", () => {
  it("lets each header hide and restore the opposite panel", () => {
    const { container } = render(
      <AppSidebar
        currentChapter={CHAPTER}
        selectedPageId={null}
        library={LIBRARY}
        jobActive={false}
        settingsBusy={false}
        settingsOpen={false}
        onOpenTranslationSource={vi.fn()}
        onOpenBatchImport={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenLibraryFolder={vi.fn()}
        onOpenShareExport={vi.fn()}
        onOpenShareImport={vi.fn()}
        onOpenChapter={vi.fn()}
        onRenameWork={vi.fn()}
        onRenameChapter={vi.fn()}
        onReorderChapter={vi.fn()}
        onSelectPage={vi.fn()}
        onRetranslatePage={vi.fn()}
        onRemovePage={vi.fn()}
        onReorderPage={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "텍스트 일괄 편집" }),
    ).toBeNull();

    const libraryPanel = container.querySelector(".library-panel");
    const pagePanel = container.querySelector(".page-list");
    expect(libraryPanel?.getAttribute("data-collapsed")).toBe("false");
    expect(pagePanel?.getAttribute("data-collapsed")).toBe("false");

    const search = screen.getByRole("textbox", { name: "보관함 검색" });
    fireEvent.change(search, { target: { value: "테스트" } });

    fireEvent.click(screen.getByRole("button", { name: "페이지 접기" }));
    expect(libraryPanel?.getAttribute("data-collapsed")).toBe("false");
    expect(pagePanel?.getAttribute("data-collapsed")).toBe("true");
    expect(pagePanel?.classList.contains("collapsed")).toBe(true);
    expect(
      pagePanel?.querySelector<HTMLElement>(".page-list-content")?.hidden,
    ).toBe(true);
    expect(screen.getByRole("heading", { name: "페이지" })).not.toBeNull();
    expect(container.querySelector(".library-scroll")).not.toBeNull();
    expect(container.querySelector(".page-list-scroll")).not.toBeNull();
    const restorePages = screen.getByRole("button", { name: "페이지 펼치기" });
    expect(restorePages.getAttribute("aria-expanded")).toBe("false");
    expect(
      restorePages
        .querySelector("svg")
        ?.classList.contains("sidebar-section-collapse-chevron-up"),
    ).toBe(true);

    fireEvent.click(restorePages);
    expect(pagePanel?.getAttribute("data-collapsed")).toBe("false");
    expect((search as HTMLInputElement).value).toBe("테스트");

    fireEvent.click(screen.getByRole("button", { name: "보관함 접기" }));
    expect(libraryPanel?.getAttribute("data-collapsed")).toBe("true");
    expect(pagePanel?.getAttribute("data-collapsed")).toBe("false");
    expect(libraryPanel?.classList.contains("collapsed")).toBe(true);
    expect(
      libraryPanel?.querySelector<HTMLElement>(".library-panel-content")
        ?.hidden,
    ).toBe(true);
    expect(screen.getByRole("heading", { name: "보관함" })).not.toBeNull();
    const restoreLibrary = screen.getByRole("button", {
      name: "보관함 펼치기",
    });
    expect(restoreLibrary.getAttribute("aria-expanded")).toBe("false");
    expect(
      restoreLibrary
        .querySelector("svg")
        ?.classList.contains("sidebar-section-collapse-chevron-up"),
    ).toBe(false);

    fireEvent.click(restoreLibrary);
    expect(libraryPanel?.getAttribute("data-collapsed")).toBe("false");
    expect(
      (screen.getByRole("textbox", { name: "보관함 검색" }) as HTMLInputElement)
        .value,
    ).toBe("테스트");
  });

  it("blocks conflicting work while keeping navigation and utility actions available", () => {
    const onOpenChapter = vi.fn();
    const onSelectPage = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenLibraryFolder = vi.fn();
    render(
      <AppSidebar
        currentChapter={CHAPTER}
        selectedPageId={null}
        library={LIBRARY}
        jobActive
        libraryMutationBlocked
        settingsBusy={false}
        settingsOpen={false}
        onOpenTranslationSource={vi.fn()}
        onOpenBatchImport={vi.fn()}
        onOpenSettings={onOpenSettings}
        onOpenLibraryFolder={onOpenLibraryFolder}
        onOpenShareExport={vi.fn()}
        onOpenShareImport={vi.fn()}
        onOpenChapter={onOpenChapter}
        onRenameWork={vi.fn()}
        onRenameChapter={vi.fn()}
        onReorderChapter={vi.fn()}
        onSelectPage={onSelectPage}
        onRetranslatePage={vi.fn()}
        onRemovePage={vi.fn()}
        onReorderPage={vi.fn()}
      />,
    );

    expect(
      ["원본 추가", "테스트 작품 작업"].every(
        (name) =>
          (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "설정" }));
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(
      ["작업 내보내기", "작업 가져오기"].every(
        (name) =>
          (screen.getByRole("menuitem", { name }) as HTMLButtonElement)
            .disabled,
      ),
    ).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "보관함 폴더" }));
    fireEvent.click(screen.getByText("1화"));
    fireEvent.click(screen.getByText("001.png"));

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onOpenLibraryFolder).toHaveBeenCalledOnce();
    expect(onOpenChapter).toHaveBeenCalledWith("chapter-1");
    expect(onSelectPage).toHaveBeenCalledWith("page-1");
  });

  it("allows library edits but not new long work during read-only source preparation", () => {
    render(
      <AppSidebar
        currentChapter={CHAPTER}
        selectedPageId={null}
        library={LIBRARY}
        jobActive
        libraryMutationBlocked={false}
        settingsBusy={false}
        settingsOpen={false}
        onOpenTranslationSource={vi.fn()}
        onOpenBatchImport={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenLibraryFolder={vi.fn()}
        onOpenShareExport={vi.fn()}
        onOpenShareImport={vi.fn()}
        onOpenChapter={vi.fn()}
        onRenameWork={vi.fn()}
        onRenameChapter={vi.fn()}
        onReorderChapter={vi.fn()}
        onSelectPage={vi.fn()}
        onRetranslatePage={vi.fn()}
        onRemovePage={vi.fn()}
        onReorderPage={vi.fn()}
      />,
    );

    expect(
      (
        screen.getByRole("button", {
          name: "원본 추가",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "테스트 작품 작업",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "1화 순서 이동",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("restores the saved split only when both lists have content", () => {
    writeWorkspacePreference("sidebarLibrarySplit", 0.2);
    const props = sidebarProps();
    const view = render(<AppSidebar {...props} currentChapter={null} />);
    const split = () => view.container.querySelector(".has-custom-split");
    expect(split()).toBeNull();
    view.rerender(<AppSidebar {...props} />);
    expect(split()).toBeTruthy();
    view.rerender(
      <AppSidebar
        {...props}
        currentChapter={{ ...CHAPTER, pages: [], pageOrder: [] }}
      />,
    );
    expect(split()).toBeNull();
    view.rerender(<AppSidebar {...props} />);
    expect(split()).toBeTruthy();
  });

  function sidebarProps() {
    return {
      currentChapter: CHAPTER,
      selectedPageId: null,
      library: LIBRARY,
      jobActive: false,
      settingsBusy: false,
      settingsOpen: false,
      onOpenTranslationSource: vi.fn(),
      onOpenBatchImport: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenLibraryFolder: vi.fn(),
      onOpenShareExport: vi.fn(),
      onOpenShareImport: vi.fn(),
      onOpenChapter: vi.fn(),
      onRenameWork: vi.fn(),
      onRenameChapter: vi.fn(),
      onReorderChapter: vi.fn(),
      onSelectPage: vi.fn(),
      onRetranslatePage: vi.fn(),
      onRemovePage: vi.fn(),
      onReorderPage: vi.fn(),
    };
  }

  function sidebarContext() {
    return {
      openContext: vi.fn(),
      deleteTarget: vi.fn(),
      selection: {
        work: null,
        selectedIds: [],
        busy: false,
        outcome: null,
        open: vi.fn(),
        close: vi.fn(),
        toggle: vi.fn(),
        setAll: vi.fn(),
        submit: vi.fn(async () => undefined),
      },
      results: {
        statuses: new Map([
          [
            CHAPTER.id,
            {
              chapterId: CHAPTER.id,
              connectionId: "linked",
              state: "idle" as const,
              failedCount: 0,
              pendingCount: 0,
              organization: {
                state: "idle" as const,
                preservedRootPaths: ["previous"],
              },
            },
          ],
        ]),
        isOrganizing: vi.fn(() => false),
        viewResults: vi.fn(async () => undefined),
        openPreviousFolder: vi.fn(async () => undefined),
        organize: vi.fn(async () => undefined),
      },
    };
  }

  it("skips library work during page handoffs and invokes the latest menu actions", () => {
    const props = sidebarProps();
    const first = sidebarContext();
    const view = render(<AppSidebar {...props} contextActions={first} />);
    // Work and chapter menus both read this predicate during render.
    expect(first.results.isOrganizing).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "테스트 작품 작업" }));
    first.results.isOrganizing.mockClear();
    const replacement = sidebarContext();
    const next = {
      ...replacement,
      selection: {
        ...replacement.selection,
        selectedIds: first.selection.selectedIds,
      },
      results: {
        ...replacement.results,
        statuses: first.results.statuses,
        isOrganizing: first.results.isOrganizing,
      },
    };
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={next}
        lockedPageIds={new Set(["page-2"])}
        pageStructureBlocked
      />,
    );
    expect(first.results.isOrganizing).not.toHaveBeenCalled();
    expect(screen.getByText("작업 중 · 편집 잠김")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "화 선택" }));
    expect(next.selection.open).toHaveBeenCalledExactlyOnceWith("work-1");
    function chooseAction(trigger: string, name: string) {
      fireEvent.click(screen.getByRole("button", { name: trigger }));
      fireEvent.click(screen.getByRole("menuitem", { name }));
    }
    chooseAction("테스트 작품 작업", "용어/기억");
    expect(next.openContext).toHaveBeenCalledExactlyOnceWith(CHAPTER.workId);
    chooseAction("1화 작업", "결과물 보기");
    expect(next.results.viewResults).toHaveBeenCalledExactlyOnceWith(
      CHAPTER.id,
    );
    chooseAction("1화 작업", "이전 폴더 열기");
    expect(next.results.openPreviousFolder).toHaveBeenCalledExactlyOnceWith(
      CHAPTER.id,
    );
    chooseAction("1화 작업", "제목에 맞춰 폴더 이름 변경");
    expect(next.results.organize).toHaveBeenCalledExactlyOnceWith({
      workId: CHAPTER.workId,
      chapterId: CHAPTER.id,
    });
    chooseAction("1화 작업", "화 삭제");
    expect(next.deleteTarget).toHaveBeenCalledExactlyOnceWith({
      kind: "chapter",
      id: CHAPTER.id,
      title: CHAPTER.title,
    });
    view.rerender(<AppSidebar {...props} contextActions={next} />);
    expect(screen.queryByText("작업 중 · 편집 잠김")).toBeNull();
    expect(first.results.isOrganizing).not.toHaveBeenCalled();
    expect(first.openContext).not.toHaveBeenCalled();
    expect(first.selection.open).not.toHaveBeenCalled();
    expect(first.results.viewResults).not.toHaveBeenCalled();
    expect(first.results.openPreviousFolder).not.toHaveBeenCalled();
    expect(first.results.organize).not.toHaveBeenCalled();
    expect(first.deleteTarget).not.toHaveBeenCalled();
  });

  it("refreshes library rows when organization, result or selection data changes", () => {
    const props = sidebarProps();
    const actions = sidebarContext();
    const view = render(<AppSidebar {...props} contextActions={actions} />);
    const moving = { ...actions.results, isOrganizing: () => true };
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{ ...actions, results: moving }}
      />,
    );
    expect(screen.getByText("폴더 옮기는 중…")).toBeTruthy();
    const unlinked = { ...moving, statuses: new Map() };
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{ ...actions, results: unlinked }}
      />,
    );
    expect(screen.queryByText("폴더 옮기는 중…")).toBeNull();

    const selection = { ...actions.selection, work: LIBRARY.works[0] };
    const selecting = { ...actions, results: unlinked, selection };
    view.rerender(<AppSidebar {...props} contextActions={selecting} />);
    expect(
      screen.getByRole("button", { name: "선택한 화 0개 삭제" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "1화 선택" }), {
      shiftKey: true,
    });
    expect(selection.toggle).toHaveBeenCalledExactlyOnceWith(
      CHAPTER.id,
      true,
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
    expect(selection.setAll).toHaveBeenCalledExactlyOnceWith(true);
    const checked = { ...selection, selectedIds: [CHAPTER.id] };
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{ ...selecting, selection: checked }}
      />,
    );
    const submit = vi.fn(async () => undefined);
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{ ...selecting, selection: { ...checked, submit } }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "선택한 화 1개 삭제" }));
    expect(submit).toHaveBeenCalledOnce();
    expect(actions.selection.submit).not.toHaveBeenCalled();
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{ ...selecting, selection: { ...checked, busy: true } }}
      />,
    );
    expect(
      screen
        .getByRole("checkbox", { name: "1화 선택" })
        .hasAttribute("disabled"),
    ).toBe(true);
    view.rerender(
      <AppSidebar
        {...props}
        contextActions={{
          ...selecting,
          selection: { ...checked, outcome: { kind: "failed" } },
        }}
      />,
    );
    expect(screen.getByText("선택한 화를 삭제하지 못했습니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(selection.close).toHaveBeenCalledOnce();
    view.rerender(<AppSidebar {...props} />);
    expect(screen.queryByRole("checkbox", { name: "1화 선택" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1화 작업" }));
    expect(
      screen
        .getByRole("menuitem", { name: "화 삭제" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("remembers which list panel was hidden across remounts", () => {
    const props = sidebarProps();
    const first = render(<AppSidebar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "페이지 접기" }));
    first.unmount();

    const { container } = render(<AppSidebar {...props} />);
    expect(
      container.querySelector(".page-list")?.getAttribute("data-collapsed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "페이지 펼치기" }));
    cleanup();

    const restored = render(<AppSidebar {...props} />);
    expect(
      restored.container
        .querySelector(".page-list")
        ?.getAttribute("data-collapsed"),
    ).toBe("false");
  });

  it("offers chat from the toolbar only while no chapter or chat is open", () => {
    const onOpenChat = vi.fn();
    const props = {
      currentChapter: null,
      selectedPageId: null,
      library: LIBRARY,
      jobActive: false,
      settingsBusy: true,
      settingsOpen: false,
      onOpenTranslationSource: vi.fn(),
      onOpenBatchImport: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenChat,
      onOpenLibraryFolder: vi.fn(),
      onOpenShareExport: vi.fn(),
      onOpenShareImport: vi.fn(),
      onOpenChapter: vi.fn(),
      onRenameWork: vi.fn(),
      onRenameChapter: vi.fn(),
      onReorderChapter: vi.fn(),
      onSelectPage: vi.fn(),
      onRetranslatePage: vi.fn(),
      onRemovePage: vi.fn(),
      onReorderPage: vi.fn(),
    };
    const view = render(<AppSidebar {...props} />);
    expect(
      (screen.getByRole("button", { name: "설정" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "채팅" }));
    expect(onOpenChat).toHaveBeenCalledOnce();
    view.rerender(<AppSidebar {...props} chatOpen />);
    expect(screen.queryByRole("button", { name: "채팅" })).toBeNull();
    view.rerender(<AppSidebar {...props} currentChapter={CHAPTER} />);
    expect(screen.queryByRole("button", { name: "채팅" })).toBeNull();
  });
});

const TS = "2026-08-10T00:00:00.000Z";

function makePage(number: number): MangaPage {
  return {
    id: `page-${number}`,
    name: `${String(number).padStart(3, "0")}.png`,
    imagePath: `C:/qa/${number}.png`,
    dataUrl:
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
    width: 1,
    height: 1,
    blocks: [],
    analysisStatus: "completed",
    createdAt: TS,
    updatedAt: TS,
  };
}

const CHAPTER: ChapterSnapshot = {
  id: "chapter-1",
  workId: "work-1",
  title: "1화",
  sourceKind: "images",
  status: "completed",
  pages: [makePage(1), makePage(2)],
  pageOrder: ["page-1", "page-2"],
  createdAt: TS,
  updatedAt: TS,
};

const LIBRARY: LibraryIndex = {
  workOrder: ["work-1"],
  works: [
    {
      id: "work-1",
      title: "테스트 작품",
      chapterOrder: [CHAPTER.id],
      chapters: [
        {
          id: CHAPTER.id,
          workId: "work-1",
          title: CHAPTER.title,
          status: "completed",
          pageCount: CHAPTER.pages.length,
          createdAt: TS,
          updatedAt: TS,
        },
      ],
      createdAt: TS,
      updatedAt: TS,
    },
  ],
};
