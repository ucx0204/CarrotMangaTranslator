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
  LibraryWorkSummary,
  MangaPage,
} from "../src/shared/libraryTypes";

const gatewayMocks = {
  getPageImageDataUrl: vi.fn<(imagePath: string) => Promise<string>>(),
  openChapter: vi.fn(),
};

import { PageThumb } from "../src/renderer/src/components/ChapterPickerTiles";
import type { ObservePageThumbnail } from "../src/renderer/src/components/pageThumbnails";
import { WorkPagePicker } from "../src/renderer/src/components/WorkPagePicker";

const WORK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const DEFERRED_CHAPTER_ID = "33333333-3333-4333-8333-333333333333";
const TS = "2026-01-01T00:00:00.000Z";

class MockIntersectionObserver implements IntersectionObserver {
  readonly scrollMargin = "0px";
  readonly root: Element | Document | null;
  readonly rootMargin: string;
  readonly thresholds: readonly number[];
  readonly targets = new Set<Element>();

  constructor(
    private readonly callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    this.thresholds = Array.isArray(options.threshold)
      ? options.threshold
      : [options.threshold ?? 0];
    observerInstances.push(this);
  }

  disconnect(): void {
    this.targets.clear();
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  intersect(...targets: Element[]): void {
    this.visibility(true, ...targets);
  }

  visibility(visible: boolean, ...targets: Element[]): void {
    const entries = targets.map((target) => ({
      time: 0,
      target,
      rootBounds: null,
      boundingClientRect: target.getBoundingClientRect(),
      intersectionRect: target.getBoundingClientRect(),
      isIntersecting: visible,
      intersectionRatio: visible ? 1 : 0,
    }));
    this.callback(entries, this);
  }
}

const observerInstances: MockIntersectionObserver[] = [];

function makePage(
  index: number,
  imagePath = `C:/pages/${index}.png`,
): MangaPage {
  return {
    id: `page-${index}`,
    name: `${index}.png`,
    imagePath,
    dataUrl: "",
    width: 100,
    height: 150,
    blocks: [],
    analysisStatus: "idle",
    createdAt: TS,
    updatedAt: TS,
  };
}

function makeChapter(pages: MangaPage[]): ChapterSnapshot {
  return {
    id: CHAPTER_ID,
    workId: WORK_ID,
    title: "1화",
    sourceKind: "zip",
    status: "idle",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: TS,
    updatedAt: TS,
  };
}

function makeWork(pageCount: number): LibraryWorkSummary {
  return {
    id: WORK_ID,
    title: "대형 ZIP",
    chapterOrder: [CHAPTER_ID],
    chapters: [
      {
        id: CHAPTER_ID,
        workId: WORK_ID,
        title: "1화",
        status: "idle",
        pageCount,
        createdAt: TS,
        updatedAt: TS,
      },
    ],
    createdAt: TS,
    updatedAt: TS,
  };
}

function pickerElement(
  pages: MangaPage[],
  onTogglePage = vi.fn(),
  work = makeWork(pages.length),
  showThumbnails?: boolean,
): React.JSX.Element {
  return (
    <WorkPagePicker
      showThumbnails={showThumbnails}
      work={work}
      currentChapter={makeChapter(pages)}
      header={<h2>페이지 선택</h2>}
      getChapterTriState={() => "none"}
      getSelectedPageIds={() => new Set()}
      getChapterSummary={(_chapter, loadedPages) =>
        `${loadedPages?.length ?? pages.length}p`
      }
      renderSelectionSummary={() => null}
      onToggleChapter={vi.fn()}
      onTogglePage={onTogglePage}
      onTogglePageRange={vi.fn()}
    />
  );
}

const revealImmediately: ObservePageThumbnail = (_element, onVisible) => {
  onVisible();
  return () => undefined;
};

beforeEach(() => {
  observerInstances.length = 0;
  window.mangaApi = createTestMangaGatewayStub(gatewayMocks);
  gatewayMocks.getPageImageDataUrl.mockImplementation((imagePath) =>
    Promise.resolve(`mgt-image://library/${encodeURIComponent(imagePath)}`),
  );
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
});

afterEach(() => {
  cleanup();
  window.mangaApi = createTestMangaGatewayStub();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("large WorkPagePicker thumbnails", () => {
  it("uses the latest click handler without rendering every unmodified tile again", () => {
    const pages = Array.from({ length: 6 }, (_, i) => makePage(i + 1));
    const readName = vi.fn(() => "5.png");
    Object.defineProperty(pages[4], "name", { get: readName });
    const old = vi.fn(),
      next = vi.fn();
    const view = render(pickerElement(pages, old));
    expect(readName).toHaveBeenCalled();
    readName.mockClear();
    view.rerender(pickerElement(pages, next));
    expect(readName).not.toHaveBeenCalled();
    const input = screen
      .getByText("3.png")
      .closest("label")
      ?.querySelector("input");
    if (!input) throw Error("Missing page");
    fireEvent.click(input);
    expect(next).toHaveBeenCalledWith(CHAPTER_ID, pages[2].id, pages);
    expect(old).not.toHaveBeenCalled();
  });

  it("shares size and density watches only near visible pages, reusing a URL when a tile scrolls back", async () => {
    const tracked = new Set<Element>();
    const observed = vi.fn((el: Element) => tracked.add(el));
    const media = new EventTarget();
    const matchMedia = vi.fn(() => media);
    const disconnect = vi.fn(() => tracked.clear());
    vi.stubGlobal("matchMedia", matchMedia);
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = observed;
        unobserve = (target: Element) => tracked.delete(target);
        disconnect = disconnect;
      },
    );
    const pages = Array.from({ length: 12 }, (_, i) => makePage(i + 1));
    const view = render(pickerElement(pages));
    const observer = observerInstances[0];
    const frames = view.container.querySelectorAll(".translate-page-thumb-img");
    vi.spyOn(frames[0], "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 202, 300),
    );
    expect(matchMedia).not.toHaveBeenCalled();
    expect(observed).not.toHaveBeenCalled();
    await act(async () => observer.intersect(frames[0], frames[3]));
    expect(matchMedia).toHaveBeenCalledOnce();
    expect(tracked).toEqual(new Set([frames[0], frames[3]]));
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenNthCalledWith(
      1,
      pages[0].imagePath,
      320,
    );
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    expect(frames[0].querySelector("img")).toBeTruthy();
    await act(async () => observer.visibility(false, frames[0]));
    expect(tracked).toEqual(new Set([frames[3]]));
    expect(frames[0].querySelector("img")).toBeNull();
    await act(async () => observer.intersect(frames[0]));
    expect(frames[0].querySelector("img")).toBeTruthy();
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    await act(async () => observer.visibility(false, frames[0]));
    await act(async () => {
      vi.stubGlobal("devicePixelRatio", 2);
      media.dispatchEvent(new Event("change"));
    });
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(3);
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenLastCalledWith(
      pages[3].imagePath,
      256,
    );
    await act(async () => observer.intersect(frames[0]));
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenLastCalledWith(
      pages[0].imagePath,
      640,
    );
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(tracked.size).toBe(0);
  });

  it("never mounts image loaders for high-resolution pages in list mode, including inline images and expanded chapters", async () => {
    const pages = Array.from({ length: 80 }, (_, index) => ({
      ...makePage(index + 1),
      width: 4000,
      height: 6000,
    }));
    pages[0].dataUrl = "data:image/png;base64,cGFnZQ==";
    const work = makeWork(pages.length);
    work.chapterOrder.push(DEFERRED_CHAPTER_ID);
    work.chapters.push({
      ...work.chapters[0],
      id: DEFERRED_CHAPTER_ID,
      title: "2화",
      pageCount: 1,
    });
    gatewayMocks.openChapter.mockResolvedValueOnce({
      ...makeChapter([makePage(81)]),
      id: DEFERRED_CHAPTER_ID,
    });
    const toggle = vi.fn();
    const { container, rerender } = render(
      pickerElement(pages, toggle, work, false),
    );
    fireEvent.click(screen.getByRole("button", { name: /2화/ }));
    expect(await screen.findByText("81.png")).toBeTruthy();
    expect(observerInstances).toHaveLength(0);
    expect(container.querySelector("img, [data-image-state]")).toBeNull();
    expect(gatewayMocks.getPageImageDataUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("80.png"));
    expect(toggle).toHaveBeenCalledWith(CHAPTER_ID, "page-80", pages);
    rerender(pickerElement(pages, toggle, work, true));
    expect(observerInstances).toHaveLength(1);
    expect(container.querySelectorAll("[data-image-state]")).toHaveLength(81);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      pages[0].dataUrl,
    );
    rerender(pickerElement(pages, toggle, work, false));
    expect(observerInstances[0].targets.size).toBe(0);
    expect(container.querySelector("img, [data-image-state]")).toBeNull();
    expect(gatewayMocks.getPageImageDataUrl).not.toHaveBeenCalled();
  });

  it("observes the scrolling dialog when the chapter expands to its full height", async () => {
    const pages = Array.from({ length: 36 }, (_, i) => makePage(i + 1));
    const { container } = render(
      <div style={{ overflowY: "scroll" }}>
        <div style={{ overflowY: "auto" }}>
          <div>{pickerElement(pages)}</div>
        </div>
      </div>,
    );
    const frames = container.querySelectorAll(".translate-page-thumb-img");
    const observer = observerInstances[0];
    expect(observer.root).toBe(container.firstElementChild?.firstElementChild);
    expect(observer.rootMargin).toBe("96px 0px");
    await act(async () => observer.intersect(frames[0], frames[1]));
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    await act(async () => observer.intersect(frames[1], frames[35]));
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(3);
  });

  it("uses one list-rooted observer and only requests intersecting pages out of 2,000", async () => {
    const pages = Array.from({ length: 2_000 }, (_, index) =>
      makePage(index + 1),
    );
    const onTogglePage = vi.fn();
    const { container } = render(pickerElement(pages, onTogglePage));

    expect(observerInstances).toHaveLength(1);
    const observer = observerInstances[0];
    const pickerList = container.querySelector(".translate-picker-list");
    const frames = container.querySelectorAll(".translate-page-thumb-img");
    expect(observer.root).toBe(pickerList);
    expect(observer.rootMargin).toBe("96px 0px");
    expect(observer.thresholds).toEqual([0]);
    expect(observer.targets.size).toBe(2_000);
    expect(frames).toHaveLength(2_000);
    expect(gatewayMocks.getPageImageDataUrl).not.toHaveBeenCalled();

    await act(async () => {
      observer.intersect(frames[0], frames[1_999]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    });
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenNthCalledWith(
      1,
      pages[0].imagePath,
      128,
    );
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenNthCalledWith(
      2,
      pages[1_999].imagePath,
      128,
    );

    act(() => observer.intersect(frames[0], frames[1_999]));
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);

    const lastPageLabel = screen.getByText("2000.png").closest("label");
    const lastPageCheckbox = lastPageLabel?.querySelector("input");
    if (!lastPageCheckbox) {
      throw new Error("last page checkbox was not rendered");
    }
    fireEvent.click(lastPageCheckbox);
    expect(onTogglePage).toHaveBeenCalledWith(CHAPTER_ID, "page-2000", pages);
  });

  it("falls back to immediate URL requests without IntersectionObserver", async () => {
    vi.unstubAllGlobals();
    const pages = [makePage(1), makePage(2)];
    render(pickerElement(pages));

    await waitFor(() => {
      expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    });
  });

  it("ignores a late chapter failure after the picker unmounts", async () => {
    let rejectRequest: ((error: Error) => void) | undefined;
    const request = new Promise<ChapterSnapshot>((_resolve, reject) => {
      rejectRequest = reject;
    });
    gatewayMocks.openChapter.mockReturnValueOnce(request);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const work = makeWork(1);
    work.chapterOrder.push(DEFERRED_CHAPTER_ID);
    work.chapters.push({
      ...work.chapters[0],
      id: DEFERRED_CHAPTER_ID,
      title: "2화",
    });
    const view = render(pickerElement([makePage(1)], vi.fn(), work));

    fireEvent.click(screen.getByRole("button", { name: /2화/ }));
    expect(gatewayMocks.openChapter).toHaveBeenCalledWith(
      DEFERRED_CHAPTER_ID,
      WORK_ID,
    );
    view.unmount();
    const lateFailure = new Error("late chapter failure");
    const observedRejection = expect(request).rejects.toBe(lateFailure);
    await act(async () => {
      rejectRequest?.(lateFailure);
      await observedRejection;
    });

    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe("PageThumb image states", () => {
  it("moves through idle, loading and loaded states", async () => {
    let reveal: (() => void) | undefined;
    const observe: ObservePageThumbnail = (_element, onVisible) => {
      reveal = onVisible;
      return () => undefined;
    };
    const { container } = render(
      <PageThumb
        page={makePage(1)}
        index={0}
        checked={false}
        observeThumbnail={observe}
        onToggle={vi.fn()}
      />,
    );
    const frame = container.querySelector(".translate-page-thumb-img");
    expect(frame?.getAttribute("data-image-state")).toBe("idle");

    act(() => reveal?.());
    expect(frame?.getAttribute("data-image-state")).toBe("loading");
    const image = await screen.findByAltText("1.png");
    fireEvent.load(image);
    expect(frame?.getAttribute("data-image-state")).toBe("loaded");
  });

  it("reissues once after an img error, then shows the localized failure tile", async () => {
    let issue = 0;
    gatewayMocks.getPageImageDataUrl.mockImplementation(() =>
      Promise.resolve(`mgt-image://library/retry-${++issue}`),
    );
    const page = makePage(1);
    const { container } = render(
      <PageThumb
        page={page}
        index={0}
        checked={false}
        observeThumbnail={revealImmediately}
        onToggle={vi.fn()}
      />,
    );

    const firstImage = await screen.findByAltText("1.png");
    expect(firstImage.getAttribute("src")).toContain("retry-1");
    fireEvent.error(firstImage);

    await waitFor(() => {
      expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
    });
    const secondImage = await screen.findByAltText("1.png");
    expect(secondImage.getAttribute("src")).toContain("retry-2");
    fireEvent.error(secondImage);

    expect(screen.getByRole("img", { name: "미리보기 실패" })).toBeTruthy();
    expect(
      container
        .querySelector(".translate-page-thumb-img")
        ?.getAttribute("data-image-state"),
    ).toBe("error");
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(2);
  });

  it("shows failure without retrying when URL issuance rejects", async () => {
    const error = new Error("IPC failed");
    gatewayMocks.getPageImageDataUrl.mockRejectedValue(error);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    render(
      <PageThumb
        page={makePage(1)}
        index={0}
        checked={false}
        observeThumbnail={revealImmediately}
        onToggle={vi.fn()}
      />,
    );

    expect(
      await screen.findByRole("img", { name: "미리보기 실패" }),
    ).toBeTruthy();
    expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(error);
  });

  it("ignores a late URL from the previous image path", async () => {
    let resolveOld: ((url: string) => void) | undefined;
    gatewayMocks.getPageImageDataUrl
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce("mgt-image://library/new");
    const firstPage = makePage(1, "C:/pages/old.png");
    const nextPage = { ...firstPage, imagePath: "C:/pages/new.png" };
    const { rerender } = render(
      <PageThumb
        page={firstPage}
        index={0}
        checked={false}
        observeThumbnail={revealImmediately}
        onToggle={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(gatewayMocks.getPageImageDataUrl).toHaveBeenCalledWith(
        firstPage.imagePath,
        128,
      );
    });

    rerender(
      <PageThumb
        page={nextPage}
        index={0}
        checked={false}
        observeThumbnail={revealImmediately}
        onToggle={vi.fn()}
      />,
    );
    const newImage = await screen.findByAltText("1.png");
    expect(newImage.getAttribute("src")).toBe("mgt-image://library/new");

    await act(async () => {
      resolveOld?.("mgt-image://library/old");
      await Promise.resolve();
    });
    expect(screen.getByAltText("1.png").getAttribute("src")).toBe(
      "mgt-image://library/new",
    );
  });
});
