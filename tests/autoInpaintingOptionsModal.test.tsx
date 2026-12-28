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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import type {
  ChapterSnapshot,
  LibraryIndex,
  MangaPage,
} from "../src/shared/libraryTypes";

const openChapter = vi.fn<(chapterId: string) => Promise<ChapterSnapshot>>();
const metadata = vi.fn<typeof window.mangaApi.getChapterPageMetadata>();

const requestPreview = vi.fn(() => Promise.resolve("mgt-image://token"));

beforeEach(() => {
  metadata.mockResolvedValue(
    ["p3", "p4"].map((id) => ({
      ...makePage(id),
      autoErase: "ready" as const,
    })),
  );
  window.mangaApi = createTestMangaGatewayStub({
    getChapterPageMetadata: metadata,
    getPageImageDataUrl: requestPreview,
    openChapter: (chapterId: string) => openChapter(chapterId),
  });
});

import { AutoInpaintingOptionsModal } from "../src/renderer/src/components/AutoInpaintingOptionsModal";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

const WORK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_CHAPTER_ID = "33333333-3333-4333-8333-333333333333";
const TS = "2026-01-01T00:00:00.000Z";

function makePage(id: string): MangaPage {
  return {
    id,
    name: `${id}.png`,
    imagePath: `C:/${id}.png`,
    dataUrl: "",
    width: 100,
    height: 150,
    blocks: [makeBlock()],
    analysisStatus: "completed",
    createdAt: TS,
    updatedAt: TS,
  };
}

function makeChapter(
  id = CHAPTER_ID,
  pages = [makePage("p1"), makePage("p2")],
): ChapterSnapshot {
  return {
    id,
    workId: WORK_ID,
    title: id === CHAPTER_ID ? "1화" : "2화",
    sourceKind: "images",
    status: "completed",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: TS,
    updatedAt: TS,
  };
}

function makeLibrary(currentPageCount = 2): LibraryIndex {
  return {
    workOrder: [WORK_ID],
    works: [
      {
        id: WORK_ID,
        title: "테스트 작품",
        chapterOrder: [CHAPTER_ID, SECOND_CHAPTER_ID],
        createdAt: TS,
        updatedAt: TS,
        chapters: [
          {
            id: CHAPTER_ID,
            workId: WORK_ID,
            title: "1화",
            status: "completed",
            createdAt: TS,
            updatedAt: TS,
            pageCount: currentPageCount,
          },
          {
            id: SECOND_CHAPTER_ID,
            workId: WORK_ID,
            title: "2화",
            status: "completed",
            createdAt: TS,
            updatedAt: TS,
            pageCount: 2,
          },
        ],
      },
    ],
  };
}

async function renderModal(
  initialScope: React.ComponentProps<
    typeof AutoInpaintingOptionsModal
  >["initialScope"] = "select",
  currentChapter = makeChapter(),
  showThumbnails?: boolean,
) {
  const onStart = vi.fn();
  const onClose = vi.fn();
  render(
    <AutoInpaintingOptionsModal
      showThumbnails={showThumbnails}
      chapter={currentChapter}
      currentPageId="p2"
      initialScope={initialScope}
      library={makeLibrary(currentChapter.pages.length)}
      onStart={onStart}
      onClose={onClose}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return { onStart, onClose };
}

afterEach(() => {
  cleanup();
  window.mangaApi = createTestMangaGatewayStub();
  vi.clearAllMocks();
});

describe("AutoInpaintingOptionsModal", () => {
  it("offers file selection without previews for erasure", async () => {
    await renderModal("select", makeChapter(), false);
    expect(
      screen.getByText("p2.png").closest("label")?.getAttribute("aria-current"),
    ).toBe("page");
    expect(requestPreview).not.toHaveBeenCalled();
  });

  it.each(["current", "all", "select"] as const)(
    "prevents an empty %s erase after cancelling a region translation",
    async (scope) => {
      const page = { ...makePage("p2"), blocks: [] };
      const { onStart, onClose } = await renderModal(
        scope,
        makeChapter(CHAPTER_ID, [page]),
      );
      expect(screen.getByText(/자동으로 지울 글자가 없습니다/)).toBeTruthy();
      const submit = screen.getByRole("button", { name: "자동 지우기 시작" });
      expect(submit).toHaveProperty("disabled", true);
      fireEvent.click(submit);
      expect(onStart).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("lets the user pick an eligible page after seeing an all-excluded selection", async () => {
    const chapter = makeChapter();
    chapter.pages[1].blocks[0].inpaintExcluded = true;
    const { onStart } = await renderModal("select", chapter);
    expect(screen.getByText(/모든 글자가 자동 지우기에서 제외/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /p1\.png/ }));
    expect(screen.queryByText(/자동 지우기에서 제외/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("allows an empty page to settle a pending workflow receipt", async () => {
    const chapter = makeChapter();
    chapter.pages[1].blocks = [];
    chapter.pages[1].translationCompletion = {
      workflow: "bubble-layout",
      status: "pending",
    };
    const { onStart } = await renderModal("current", chapter);
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("retains only pages with a matching pending receipt when other pages are blank", async () => {
    const chapter = makeChapter();
    chapter.pages.forEach((page) => {
      page.blocks = [];
    });
    chapter.pages[0].translationCompletion = {
      workflow: "erase-original",
      status: "pending",
    };
    const { onStart } = await renderModal("all", chapter);
    expect(screen.getByText(/이전 작업을 마치려면/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "page-set", pageIds: ["p1"] }],
      expect.anything(),
    );
  });

  it("checks unopened chapters using only page summaries and omits chapters with nothing to erase", async () => {
    metadata.mockResolvedValue([
      { ...makePage("p3"), autoErase: "empty" },
      { ...makePage("p4"), autoErase: "excluded" },
    ]);
    const { onStart } = await renderModal();
    expect(metadata).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
    const start = screen.getByRole("button", { name: "자동 지우기 시작" });
    expect(start).toHaveProperty("disabled", true);
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    expect(metadata).toHaveBeenCalledExactlyOnceWith(
      WORK_ID,
      SECOND_CHAPTER_ID,
    );
    expect(openChapter).not.toHaveBeenCalled();
    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "all" }],
      expect.anything(),
    );
  });

  it("does not submit stale chapter checks, and recovers when the user selects a different range", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      metadata.mockRejectedValueOnce(new Error("read failed"));
      const { onStart } = await renderModal();
      fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
      expect(
        await screen.findByText(/페이지를 확인하지 못했습니다/),
      ).toBeTruthy();
      const start = screen.getByRole("button", { name: "자동 지우기 시작" });
      fireEvent.click(start);
      expect(onStart).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
      fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
      await waitFor(() => expect(start).toHaveProperty("disabled", false));
      fireEvent.click(start);
      expect(onStart).toHaveBeenCalledOnce();
    } finally {
      report.mockRestore();
    }
  });

  it("defaults to the current page and submits all/page-set selections", async () => {
    const { onStart, onClose } = await renderModal();

    expect(
      screen.getByRole("dialog", { name: "원문을 지울 페이지 선택" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));

    expect(onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "page-set", pageIds: ["p2"] }],
      {
        bubbleLayout: {
          enabled: true,
          policy: "balanced",
        },
      },
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("uses fixed current/all scopes and can disable bubble postprocess", async () => {
    const current = await renderModal("current");
    expect(screen.getByText("현재 페이지의 원문만 지웁니다.")).toBeTruthy();
    const bubbleToggle = screen.getByRole("switch", {
      name: /원문을 지운 뒤 말풍선에 맞춤/,
    });
    expect(bubbleToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(bubbleToggle);
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(current.onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "page-set", pageIds: ["p2"] }],
      {
        bubbleLayout: {
          enabled: false,
          policy: "balanced",
        },
      },
    );

    cleanup();
    const all = await renderModal("all");
    expect(
      screen.getByText("이 화의 2페이지 모두에서 원문을 지웁니다."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "전체 선택" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(all.onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "all" }],
      {
        bubbleLayout: {
          enabled: true,
          policy: "balanced",
        },
      },
    );
  });

  it("supports whole-work and clear quick actions", async () => {
    const { onStart } = await renderModal();

    fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "자동 지우기 시작" }),
      ).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledWith(
      [
        { chapterId: CHAPTER_ID, mode: "all" },
        { chapterId: SECOND_CHAPTER_ID, mode: "all" },
      ],
      {
        bubbleLayout: {
          enabled: true,
          policy: "balanced",
        },
      },
    );

    cleanup();
    await renderModal();
    fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
    expect(
      screen.getByRole("button", { name: "자동 지우기 시작" }),
    ).toHaveProperty("disabled", true);
  });

  it("uses the shared Shift range and submits the resulting binary page set", async () => {
    const { onStart } = await renderModal(
      "select",
      makeChapter(CHAPTER_ID, ["p1", "p2", "p3", "p4"].map(makePage)),
    );
    const page = (id: string) =>
      screen.getByRole("checkbox", { name: new RegExp(`${id}\\.png`) });
    expect(page("p2").closest("label")?.getAttribute("aria-current")).toBe(
      "page",
    );

    fireEvent.click(page("p1"));
    fireEvent.click(page("p4"), { shiftKey: true });
    for (const id of ["p1", "p2", "p3", "p4"]) {
      expect(page(id).getAttribute("aria-checked")).toBe("true");
    }
    fireEvent.click(page("p4"));
    fireEvent.click(page("p2"), { shiftKey: true });
    fireEvent.click(page("p3"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledWith(
      [{ chapterId: CHAPTER_ID, mode: "page-set", pageIds: ["p1", "p3"] }],
      expect.anything(),
    );
  });

  it("does not extend a Shift range into another chapter", async () => {
    openChapter.mockResolvedValue(
      makeChapter(SECOND_CHAPTER_ID, [makePage("p3"), makePage("p4")]),
    );
    const { onStart } = await renderModal();
    fireEvent.click(screen.getByRole("checkbox", { name: /p1\.png/ }));
    fireEvent.click(screen.getByRole("button", { name: /2화/ }));
    const fourth = await screen.findByRole("checkbox", { name: /p4\.png/ });
    fireEvent.click(fourth, { shiftKey: true });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "자동 지우기 시작" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      screen
        .getByRole("checkbox", { name: /p3\.png/ })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "자동 지우기 시작" }));
    expect(onStart).toHaveBeenCalledWith(
      [
        { chapterId: CHAPTER_ID, mode: "all" },
        { chapterId: SECOND_CHAPTER_ID, mode: "page-set", pageIds: ["p4"] },
      ],
      expect.anything(),
    );
  });

  it("loads pages for another chapter only when expanded", async () => {
    openChapter.mockResolvedValue(
      makeChapter(SECOND_CHAPTER_ID, [makePage("p3"), makePage("p4")]),
    );
    await renderModal();

    expect(openChapter).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /2화/ }));

    await waitFor(() =>
      expect(openChapter).toHaveBeenCalledWith(SECOND_CHAPTER_ID),
    );
    expect(await screen.findByText("p3.png")).toBeTruthy();
  });
});
