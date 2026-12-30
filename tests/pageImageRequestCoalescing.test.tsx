/** @vitest-environment jsdom */

import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobState } from "../src/shared/jobTypes";
import type { ChapterSnapshot, MangaPage } from "../src/shared/libraryTypes";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { useAppSessionDerivedState } from "../src/renderer/src/app/session/useAppSessionDerivedState";
import {
  clearPageImageRequestCache,
  createPageImageRequestCoordinator,
  preloadPageImage,
} from "../src/renderer/src/hooks/pageImageDataUrlCache";
import { usePageImageDataUrls } from "../src/renderer/src/hooks/usePageImageDataUrls";

beforeEach(() => {
  vi.stubGlobal("Image", ImmediateDecodingImage);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("page image request coalescing", () => {
  it.each(["url", "recovery"])(
    "ignores a stale selected page failure during %s after switching pages",
    async (phase) => {
      const old = deferred<string>(),
        recovery = deferred<boolean>();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const recoverUnavailableImage = vi.fn(() => recovery.promise);
      installImageGateway(async (path) =>
        path === "old.png" ? old.promise : path,
      );
      const view = renderHook(
        ({ page }) =>
          usePageImageDataUrls({
            chapterId: "c",
            selectedPage: page,
            selectedPageImagePath: page.imagePath,
            recoverUnavailableImage,
          }),
        { initialProps: { page: makePage("p1", "old.png") } },
      );
      await act(async () => {
        await Promise.resolve();
      });
      if (phase === "recovery") {
        await act(async () => old.reject(new Error("obsolete")));
        expect(recoverUnavailableImage).toHaveBeenCalledExactlyOnceWith(
          "p1",
          "old.png",
        );
      }
      view.rerender({ page: makePage("p2", "next.png") });
      await waitFor(() =>
        expect(view.result.current.selectedPageImageDataUrl).toBe("next.png"),
      );
      await act(async () => {
        if (phase === "url") old.reject(new Error("obsolete"));
        else recovery.resolve(false);
      });
      expect(error).not.toHaveBeenCalled();
      if (phase === "url")
        expect(recoverUnavailableImage).not.toHaveBeenCalled();
      expect(view.result.current.selectedPageImageDataUrl).toBe("next.png");
    },
  );

  it.each(["handled", "failed", "unmounted"])(
    "reports a missing neighboring image only after a current unsuccessful recovery (%s)",
    async (mode) => {
      const recovery = deferred<boolean>(),
        failure = new Error("old neighboring image");
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      const recoverUnavailableImage = vi.fn(() => recovery.promise);
      installImageGateway(async () => {
        throw failure;
      });
      const view = renderHook(() =>
        usePageImageDataUrls({
          chapterId: "chapter",
          selectedPage: null,
          selectedPageImagePath: null,
          neighborTargets: [{ pageId: "nearby", imagePath: "gone.png" }],
          recoverUnavailableImage,
        }),
      );
      await waitFor(() =>
        expect(recoverUnavailableImage).toHaveBeenCalledExactlyOnceWith(
          "nearby",
          "gone.png",
        ),
      );
      if (mode === "unmounted") view.unmount();
      await act(async () => {
        if (mode === "failed") recovery.reject(new Error("recovery failed"));
        else recovery.resolve(mode === "handled");
      });
      if (mode === "failed")
        expect(warning).toHaveBeenCalledWith(
          "이웃 페이지 미리 불러오기 실패",
          failure,
        );
      else expect(warning).not.toHaveBeenCalled();
    },
  );
  it("does not start stale full-size decodes when a quick page switch beats the URL response", async () => {
    const stale = deferred<string>();
    const attempts: string[] = [];
    class RecordingImage extends ImmediateDecodingImage {
      override async decode() {
        attempts.push(this.src);
      }
    }
    vi.stubGlobal("Image", RecordingImage);
    installImageGateway(async (path) =>
      path.startsWith("previous") ? stale.promise : path,
    );
    const view = renderHook(
      ({ page }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.id + "-edited",
        }),
      { initialProps: { page: makePage("previous", "previous.png") } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    view.rerender({ page: makePage("active", "active.png") });
    await waitFor(() =>
      expect(view.result.current.selectedPageOriginalImageDataUrl).toBe(
        "active.png",
      ),
    );
    await act(async () => {
      stale.resolve("obsolete");
      await stale.promise;
    });
    expect(attempts.sort()).toEqual(["active-edited", "active.png"]);
    expect(view.result.current.selectedPageImageDataUrl).toBe("active-edited");
  });

  it("stops abandoned decodes but keeps both versions of a prefetched page when selected", async () => {
    const waiting = deferred<void>();
    const attempts: { url: string; image: ImmediateDecodingImage }[] = [];
    class HeldImage extends ImmediateDecodingImage {
      override decode() {
        attempts.push({ url: this.src, image: this });
        return waiting.promise;
      }
    }
    vi.stubGlobal("Image", HeldImage);
    installImageGateway(async (path) => path);
    const target = (id: string) => ({
      pageId: id,
      imagePath: id + "-edited",
      originalImagePath: id + "-raw",
    });
    const view = renderHook(
      ({ id, near }: { id: string; near: string[] }) =>
        usePageImageDataUrls({
          chapterId: "chapter",
          selectedPage: makePage(id, id + "-raw"),
          selectedPageImagePath: id + "-edited",
          neighborTargets: near.map(target),
        }),
      { initialProps: { id: "b", near: ["c", "a"] } },
    );
    await waitFor(() => expect(attempts).toHaveLength(6));
    view.rerender({ id: "c", near: ["d", "b"] });
    await waitFor(() => expect(attempts).toHaveLength(8));
    for (const { url, image } of attempts) {
      if (url.startsWith("a-")) expect(image.src).toMatch(/^data:image\/gif;/);
      else expect(image.src).toBe(url);
    }
    await act(async () => waiting.resolve());
    expect(view.result.current.selectedPageImageDataUrl).toBe("c-edited");
    expect(view.result.current.selectedPageOriginalImageDataUrl).toBe("c-raw");
    expect(attempts.filter((a) => a.url.startsWith("c-"))).toHaveLength(2);
    // A cancelled image cannot be treated as decoded on a later visit.
    view.rerender({ id: "a", near: [] });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("a-edited"),
    );
    expect(attempts).toHaveLength(10);
  });

  it("keeps a shared URL under an alias and releases load handlers without image.decode", async () => {
    const images: LoadOnlyImage[] = [];
    class LoadOnlyImage {
      src = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        images.push(this);
      }
    }
    vi.stubGlobal("Image", LoadOnlyImage);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    installImageGateway(async (path) =>
      path === "broken" ? path : "canonical",
    );
    const neighborTargets = [{ pageId: "b", imagePath: "alias" }];
    const view = renderHook(
      ({ id, path }) =>
        usePageImageDataUrls({
          chapterId: "c",
          selectedPage: makePage(id, path),
          selectedPageImagePath: null,
          neighborTargets: id === "a" ? neighborTargets : undefined,
        }),
      { initialProps: { id: "a", path: "file" } },
    );
    await waitFor(() => expect(images).toHaveLength(1));
    view.rerender({ id: "b", path: "alias" });
    expect(images[0].src).toBe("canonical");
    await act(async () => images[0].onload?.());
    expect(view.result.current.selectedPageImageDataUrlPageId).toBe("b");
    view.rerender({ id: "c", path: "broken" });
    await waitFor(() => expect(images).toHaveLength(2));
    await act(async () => images[1].onerror?.());
    expect(error).toHaveBeenCalledTimes(1);
    expect(view.result.current.selectedPageImageDataUrl).toBe("canonical");
    expect(view.result.current.selectedPageImageDataUrlPageId).toBeNull();
    for (const image of images) {
      expect(image.onload).toBeNull();
      expect(image.onerror).toBeNull();
    }
  });

  it("reuses an original while switching the same page between raw and retouched artwork", async () => {
    const gateway = vi.fn(async (path: string) => path);
    installImageGateway(gateway);
    const page = makePage("p", "scan");
    const renders: { path: string; ready: string | null; shown: string }[] = [];
    const view = renderHook(
      ({ path }) => {
        const state = usePageImageDataUrls({
          chapterId: "c",
          selectedPage: page,
          selectedPageImagePath: path,
        });
        renders.push({
          path,
          ready: state.selectedPageImageDataUrlPageId,
          shown: state.selectedPageImageDataUrl,
        });
        return state;
      },
      { initialProps: { path: "edited" } },
    );
    await waitFor(() =>
      expect(view.result.current.selectedPageOriginalImageDataUrl).toBe("scan"),
    );
    for (const path of ["scan", "edited", "scan", "edited"]) {
      await act(async () => view.rerender({ path }));
      expect(view.result.current.selectedPageImageDataUrl).toBe(path);
    }
    expect(
      renders.some(({ path, ready, shown }) => ready === "p" && shown !== path),
    ).toBe(false);
    expect(gateway).toHaveBeenCalledTimes(2);
  });

  it("keeps the selected pair warmer than a neighbor that was already decoded", async () => {
    const paths: string[] = [];
    class CountedImage extends ImmediateDecodingImage {
      override async decode() {
        paths.push(this.src);
      }
    }
    vi.stubGlobal("Image", CountedImage);
    installImageGateway(async (path) => path);
    const target = (id: number) => ({
      pageId: String(id),
      imagePath: id + "-edited",
      originalImagePath: id + "-raw",
    });
    const view = renderHook(
      ({ id }: { id: number }) =>
        usePageImageDataUrls({
          chapterId: "c",
          selectedPage: makePage(String(id), id + "-raw"),
          selectedPageImagePath: id + "-edited",
          neighborTargets: [target(id + 1), ...(id ? [target(id - 1)] : [])],
        }),
      { initialProps: { id: 0 } },
    );
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("0-edited"),
    );
    for (const id of [1, 2, 3, 4]) {
      await act(async () => view.rerender({ id }));
      expect(view.result.current.selectedPageOriginalImageDataUrl).toBe(
        id + "-raw",
      );
      expect(view.result.current.selectedPageImageDataUrl).toBe(id + "-edited");
    }
    expect(paths).toHaveLength(12);
    expect(new Set(paths).size).toBe(12);
  });

  it("stops presenting an overwritten path as ready on the very first refresh render", async () => {
    let revision = 0;
    installImageGateway(async (path) => path + "-" + ++revision);
    const page = makePage("p", "same");
    const renders: { ready: string | null; shown: string; loading: boolean }[] =
      [];
    const view = renderHook(() => {
      const state = usePageImageDataUrls({
        chapterId: "c",
        selectedPage: page,
        selectedPageImagePath: null,
      });
      renders.push({
        ready: state.selectedPageImageDataUrlPageId,
        shown: state.selectedPageImageDataUrl,
        loading: state.selectedPageImageLoading,
      });
      return state;
    });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("same-1"),
    );
    renders.length = 0;
    await act(async () => view.result.current.clearPageImageCache());
    expect(renders[0]).toEqual({ ready: null, shown: "same-1", loading: true });
    expect(view.result.current.selectedPageImageDataUrl).toBe("same-2");
    expect(view.result.current.selectedPageImageDataUrlPageId).toBe("p");
  });

  it("requests a fresh URL after a broken file revision fails to decode", async () => {
    let revision = 0;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    class VersionedImage extends ImmediateDecodingImage {
      override async decode() {
        if (this.src === "p-v1") throw new Error("expired");
      }
    }
    vi.stubGlobal("Image", VersionedImage);
    installImageGateway(async (path) =>
      path === "p" ? "p-v" + ++revision : path,
    );
    const view = renderHook(
      ({ page }) =>
        usePageImageDataUrls({
          chapterId: "c",
          selectedPage: page,
          selectedPageImagePath: null,
        }),
      { initialProps: { page: makePage("p", "p") } },
    );
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    view.rerender({ page: makePage("q", "q") });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("q"),
    );
    view.rerender({ page: makePage("p", "p") });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("p-v2"),
    );
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("releases pending decodes when the editor clears the cache or unmounts", async () => {
    const pending = deferred<void>();
    const images: ImmediateDecodingImage[] = [];
    class DelayedImage extends ImmediateDecodingImage {
      override decode() {
        images.push(this);
        return pending.promise;
      }
    }
    vi.stubGlobal("Image", DelayedImage);
    installImageGateway(async (path) => path);
    const page = makePage("p", "scan");
    const view = renderHook(() =>
      usePageImageDataUrls({
        chapterId: "chapter-1",
        selectedPage: page,
        selectedPageImagePath: null,
      }),
    );
    await waitFor(() => expect(images).toHaveLength(1));
    expect(images[0].src).toBe("scan");
    act(() => view.result.current.clearPageImageCache());
    expect(images[0].src).toMatch(/^data:image\/gif;base64,R0lGODlhAQAB/);
    await waitFor(() => expect(images).toHaveLength(2));
    expect(images[1].src).toBe("scan");
    view.unmount();
    expect(images[1].src).toBe(images[0].src);
    pending.resolve();
    await pending.promise;
  });

  it("reuses decoded edited and raw images with one state update after a prefetched navigation", async () => {
    const a = makePage("a", "a.png");
    const b = makePage("b", "b.png");
    const gateway = vi.fn(async (path: string) => path);
    installImageGateway(gateway);
    const neighborTargets = [
      {
        pageId: b.id,
        imagePath: "b-edited.png",
        originalImagePath: b.imagePath,
      },
    ];
    let renders = 0;
    const view = renderHook(
      ({ page }) => {
        renders++;
        return usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.id + "-edited.png",
          neighborTargets,
        });
      },
      { initialProps: { page: a } },
    );
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe("a-edited.png"),
    );
    expect(gateway).toHaveBeenCalledTimes(4);
    renders = 0;
    await act(async () => {
      view.rerender({ page: b });
    });
    expect(view.result.current.selectedPageImageDataUrl).toBe("b-edited.png");
    expect(view.result.current.selectedPageOriginalImageDataUrl).toBe("b.png");
    expect(view.result.current.selectedPageOriginalImageLoading).toBe(false);
    expect(gateway).toHaveBeenCalledTimes(4);
    expect(renders).toBeLessThanOrEqual(2);
  });

  it("retains chapter counts during progress and updates them after page content changes", () => {
    installImageGateway(vi.fn(async () => "image-url"));
    const imageRef = React.createRef<HTMLImageElement>();
    const initialChapter = makeChapter();
    const view = renderHook(
      ({ chapter, progress }) =>
        useAppSessionDerivedState({
          currentChapter: chapter,
          imageRef,
          inpaintingTool: "none",
          jobFlowActive: false,
          jobState: { ...IDLE_JOB, progressCurrent: progress },
          patternMaskStrokesByPage: {},
          peekOriginal: false,
          regionSelection: null,
          selectedBlockId: null,
          selectedBlockIds: [],
          selectedPageId: "page-2",
        }),
      { initialProps: { chapter: initialChapter, progress: 0 } },
    );
    const counts = view.result.current.blockCounts;
    view.rerender({ chapter: initialChapter, progress: 100 });
    expect(view.result.current.blockCounts).toBe(counts);
    view.rerender({
      chapter: {
        ...initialChapter,
        pages: initialChapter.pages.map((page) => ({
          ...page,
          inpaintedImagePath: "clean.png",
        })),
      },
      progress: 100,
    });
    expect(view.result.current.inpaintedPageCount).toBe(
      initialChapter.pages.length,
    );
    expect(view.result.current.blockCounts.pendingTotal).toBe(0);
    expect(view.result.current.blockCounts).not.toBe(counts);
  });
  it("deduplicates selected, original, and neighbor requests for one path", async () => {
    const imageRequest = deferred<string>();
    const getPageImageDataUrl = vi.fn(() => imageRequest.promise);
    installImageGateway(getPageImageDataUrl);
    const selectedPage = makePage("page-1", "shared.png");
    const { result, rerender } = renderHook(
      ({ neighbors }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          neighborTargets: neighbors,
          selectedPage,
          selectedPageImagePath: selectedPage.imagePath,
        }),
      {
        initialProps: {
          neighbors: [{ pageId: "page-2", imagePath: "shared.png" }],
        },
      },
    );

    await waitFor(() => expect(getPageImageDataUrl).toHaveBeenCalledTimes(1));
    rerender({
      neighbors: [{ pageId: "page-2", imagePath: "shared.png" }],
    });
    rerender({
      neighbors: [{ pageId: "page-2", imagePath: "shared.png" }],
    });
    expect(getPageImageDataUrl).toHaveBeenCalledTimes(1);

    await act(async () => {
      imageRequest.resolve("mgt-image://library/shared");
      await imageRequest.promise;
    });
    await waitFor(() =>
      expect(result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/shared",
      ),
    );
  });

  it("keeps the current same-page frame until an invalidated replacement finishes decoding", async () => {
    const replacementRequest = deferred<string>();
    const replacementDecode = deferred<void>();
    const decodedSources: string[] = [];
    class ControlledDecodingImage {
      decoding = "auto";
      src = "";

      async decode(): Promise<void> {
        decodedSources.push(this.src);
        if (this.src === "mgt-image://library/page-1-retouched.png") {
          await replacementDecode.promise;
        }
      }

      removeAttribute(): void {
        this.src = "";
      }
    }
    vi.stubGlobal("Image", ControlledDecodingImage);
    const getPageImageDataUrl = vi.fn((path: string) =>
      path === "page-1-retouched.png"
        ? replacementRequest.promise
        : Promise.resolve(`mgt-image://library/${path}`),
    );
    installImageGateway(getPageImageDataUrl);
    const originalPage = makePage("page-1", "page-1.png");
    const initialPage = {
      ...originalPage,
      inpaintedImagePath: "page-1-inpainted.png",
    };
    const view = renderHook(
      ({ page }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.inpaintedImagePath ?? page.imagePath,
        }),
      { initialProps: { page: initialPage } },
    );

    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-1-inpainted.png",
      ),
    );
    act(() => view.result.current.clearPageImageCache());
    expect(view.result.current.selectedPageImageDataUrl).toBe(
      "mgt-image://library/page-1-inpainted.png",
    );

    view.rerender({
      page: {
        ...initialPage,
        inpaintedImagePath: "page-1-retouched.png",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    });
    await waitFor(() =>
      expect(getPageImageDataUrl).toHaveBeenCalledWith("page-1-retouched.png"),
    );
    await act(async () => {
      replacementRequest.resolve("mgt-image://library/page-1-retouched.png");
      await replacementRequest.promise;
    });
    await waitFor(() =>
      expect(decodedSources).toContain(
        "mgt-image://library/page-1-retouched.png",
      ),
    );
    expect(view.result.current.selectedPageImageDataUrl).toBe(
      "mgt-image://library/page-1-inpainted.png",
    );

    await act(async () => {
      replacementDecode.resolve();
      await replacementDecode.promise;
    });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-1-retouched.png",
      ),
    );
  });

  it("keeps the previous decoded frame visible until the next page is ready", async () => {
    const secondPageRequest = deferred<string>();
    const getPageImageDataUrl = vi.fn((path: string) =>
      path === "page-2.png"
        ? secondPageRequest.promise
        : Promise.resolve(`mgt-image://library/${path}`),
    );
    installImageGateway(getPageImageDataUrl);
    const snapshots: Array<{
      dataUrl: string;
      loading: boolean;
      pageId: string;
      readyPageId: string | null;
    }> = [];
    const view = renderHook(
      ({ page }) => {
        const image = usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.imagePath,
        });
        snapshots.push({
          dataUrl: image.selectedPageImageDataUrl,
          loading: image.selectedPageImageLoading,
          pageId: page.id,
          readyPageId: image.selectedPageImageDataUrlPageId,
        });
        return image;
      },
      { initialProps: { page: makePage("page-1", "page-1.png") } },
    );
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-1.png",
      ),
    );

    snapshots.length = 0;
    view.rerender({ page: makePage("page-2", "page-2.png") });

    const intermediatePageTwoRender = snapshots.find(
      (snapshot) => snapshot.pageId === "page-2",
    );
    expect(intermediatePageTwoRender).toEqual({
      dataUrl: "mgt-image://library/page-1.png",
      loading: true,
      pageId: "page-2",
      readyPageId: null,
    });

    await act(async () => {
      secondPageRequest.resolve("mgt-image://library/page-2.png");
      await secondPageRequest.promise;
    });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-2.png",
      ),
    );
    expect(view.result.current.selectedPageImageDataUrlPageId).toBe("page-2");
    expect(view.result.current.selectedPageImageLoading).toBe(false);
  });

  it("preserves the previous frame and stops loading when the next page fails", async () => {
    const secondPageRequest = deferred<string>();
    const error = new Error("page image failed");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    installImageGateway(
      vi.fn((path: string) =>
        path === "page-2.png"
          ? secondPageRequest.promise
          : Promise.resolve(`mgt-image://library/${path}`),
      ),
    );
    const view = renderHook(
      ({ page }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.imagePath,
        }),
      { initialProps: { page: makePage("page-1", "page-1.png") } },
    );
    await waitFor(() =>
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-1.png",
      ),
    );

    view.rerender({ page: makePage("page-2", "page-2.png") });
    expect(view.result.current.selectedPageImageDataUrl).toBe(
      "mgt-image://library/page-1.png",
    );
    expect(view.result.current.selectedPageImageLoading).toBe(true);

    await act(async () => {
      secondPageRequest.reject(error);
      await expect(secondPageRequest.promise).rejects.toBe(error);
    });
    await waitFor(() =>
      expect(view.result.current.selectedPageImageLoading).toBe(false),
    );
    expect(view.result.current.selectedPageImageDataUrl).toBe(
      "mgt-image://library/page-1.png",
    );
    expect(view.result.current.selectedPageImageDataUrlPageId).toBeNull();
    expect(consoleError).toHaveBeenCalledWith(error);
  });

  it("uses a decoded prefetched frame on the first render after switching pages", async () => {
    const decodedSources: string[] = [];
    class RecordingImage extends ImmediateDecodingImage {
      override async decode(): Promise<void> {
        decodedSources.push(this.src);
      }
    }
    vi.stubGlobal("Image", RecordingImage);
    installImageGateway(
      vi.fn(async (path: string) => `mgt-image://library/${path}`),
    );
    const snapshots: Array<{ dataUrl: string; pageId: string }> = [];
    const view = renderHook(
      ({ neighbors, page }) => {
        const image = usePageImageDataUrls({
          chapterId: "chapter-1",
          neighborTargets: neighbors,
          selectedPage: page,
          selectedPageImagePath: page.imagePath,
        });
        snapshots.push({
          dataUrl: image.selectedPageImageDataUrl,
          pageId: page.id,
        });
        return image;
      },
      {
        initialProps: {
          neighbors: [{ pageId: "page-2", imagePath: "page-2.png" }],
          page: makePage("page-1", "page-1.png"),
        },
      },
    );
    await waitFor(() => {
      expect(view.result.current.selectedPageImageDataUrl).toBe(
        "mgt-image://library/page-1.png",
      );
      expect(decodedSources).toContain("mgt-image://library/page-2.png");
    });
    await act(async () => {
      await Promise.resolve();
    });

    snapshots.length = 0;
    view.rerender({
      neighbors: [{ pageId: "page-1", imagePath: "page-1.png" }],
      page: makePage("page-2", "page-2.png"),
    });

    expect(snapshots[0]).toEqual({
      dataUrl: "mgt-image://library/page-2.png",
      pageId: "page-2",
    });
    expect(
      snapshots.every(
        (snapshot) =>
          snapshot.pageId !== "page-2" ||
          snapshot.dataUrl === "mgt-image://library/page-2.png",
      ),
    ).toBe(true);
  });

  it("keeps structurally unchanged neighbor targets referentially stable", async () => {
    installImageGateway(
      vi.fn(async (path: string) => `mgt-image://library/${path}`),
    );
    const imageRef = React.createRef<HTMLImageElement>();
    const initialChapter = makeChapter();
    const { result, rerender } = renderHook(
      ({ chapter }) =>
        useAppSessionDerivedState({
          currentChapter: chapter,
          imageRef,
          inpaintingTool: "none",
          jobFlowActive: false,
          jobState: IDLE_JOB,
          patternMaskStrokesByPage: {},
          peekOriginal: false,
          regionSelection: null,
          selectedBlockId: null,
          selectedBlockIds: [],
          selectedPageId: "page-2",
        }),
      { initialProps: { chapter: initialChapter } },
    );
    const firstTargets = result.current.neighborTargets;

    rerender({
      chapter: {
        ...initialChapter,
        pages: initialChapter.pages.map((page) =>
          page.id === "page-2"
            ? { ...page, updatedAt: "2026-01-02T00:00:00.000Z" }
            : page,
        ),
      },
    });
    expect(result.current.neighborTargets).toBe(firstTargets);

    rerender({
      chapter: {
        ...initialChapter,
        pages: initialChapter.pages.map((page) =>
          page.id === "page-3"
            ? { ...page, inpaintedImagePath: "page-3-clean.png" }
            : page,
        ),
      },
    });
    expect(result.current.neighborTargets).not.toBe(firstTargets);
    expect(result.current.neighborTargets[0]?.imagePath).toBe(
      "page-3-clean.png",
    );
  });

  it("decodes both edited and original neighbor frames before navigation", async () => {
    const decodedSources: string[] = [];
    class DecodingImage {
      decoding = "auto";
      src = "";

      async decode(): Promise<void> {
        decodedSources.push(this.src);
      }

      removeAttribute(): void {
        this.src = "";
      }
    }
    vi.stubGlobal("Image", DecodingImage);
    installImageGateway(
      vi.fn(async (path: string) => `mgt-image://library/${path}`),
    );
    const selectedPage = makePage("page-1", "page-1.png");

    renderHook(() =>
      usePageImageDataUrls({
        chapterId: "chapter-1",
        neighborTargets: [
          {
            pageId: "page-2",
            imagePath: "page-2-clean.png",
            originalImagePath: "page-2.png",
          },
        ],
        selectedPage,
        selectedPageImagePath: selectedPage.imagePath,
      }),
    );

    await waitFor(() => {
      expect(decodedSources).toContain("mgt-image://library/page-2-clean.png");
      expect(decodedSources).toContain("mgt-image://library/page-2.png");
    });
  });

  it("ignores a replaced neighbor request failure but reports a current failure", async () => {
    const oldImage = deferred<string>();
    const currentImage = deferred<string>();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    installImageGateway((path) =>
      path === "old.png" ? oldImage.promise : currentImage.promise,
    );
    const view = renderHook(
      ({ imagePath }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: null,
          selectedPageImagePath: null,
          neighborTargets: [{ pageId: "neighbor", imagePath }],
        }),
      { initialProps: { imagePath: "old.png" } },
    );
    view.rerender({ imagePath: "current.png" });
    await act(async () => {
      oldImage.reject(new Error("replaced artifact"));
    });
    expect(warning).not.toHaveBeenCalled();
    const error = new Error("current artifact missing");
    await act(async () => {
      currentImage.reject(error);
    });
    expect(warning).toHaveBeenCalledWith(
      "이웃 페이지 미리 불러오기 실패",
      error,
    );
  });

  it.each(["replaced", "missing", "read-failed"])(
    "recovers a %s selected artifact through the current chapter owner",
    async (mode) => {
      const failure = new Error("old image was removed");
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      installImageGateway(async (path) => {
        if (path === "old.png") throw failure;
        return `mgt-image://library/${path}`;
      });
      const recovered = vi.fn();
      const view = renderHook(() => {
        const [page, setPage] = React.useState({
          ...makePage("page-1", "source.png"),
          inpaintedImagePath: "old.png",
        });
        const recoverUnavailableImage = React.useCallback(
          async (pageId: string, imagePath: string) => {
            recovered(pageId, imagePath);
            if (mode === "read-failed") throw new Error("chapter read failed");
            if (mode === "missing") return false;
            setPage((current) => ({
              ...current,
              inpaintedImagePath: "new.png",
            }));
            return true;
          },
          [],
        );
        return usePageImageDataUrls({
          chapterId: "chapter-1",
          selectedPage: page,
          selectedPageImagePath: page.inpaintedImagePath,
          recoverUnavailableImage,
        });
      });
      await waitFor(() =>
        expect(view.result.current.selectedPageImageLoading).toBe(false),
      );
      expect(recovered).toHaveBeenCalledWith("page-1", "old.png");
      if (mode === "replaced") {
        expect(view.result.current.selectedPageImageDataUrl).toBe(
          "mgt-image://library/new.png",
        );
        expect(errorLog).not.toHaveBeenCalled();
      } else expect(errorLog).toHaveBeenCalledWith(failure);
    },
  );

  it("evicts decoded neighbors without changing their sources or leaving broken images", async () => {
    const instances: DecodingImage[] = [];
    class DecodingImage {
      decoding = "auto";
      src = "";

      constructor() {
        instances.push(this);
      }

      async decode(): Promise<void> {
        return undefined;
      }

      removeAttribute(): void {
        this.src = "";
      }
    }
    vi.stubGlobal("Image", DecodingImage);
    installImageGateway(
      vi.fn(async (path: string) => `mgt-image://library/${path}`),
    );
    const selectedPage = makePage("page-1", "page-1.png");
    const view = renderHook(
      ({ index }) =>
        usePageImageDataUrls({
          chapterId: "chapter-1",
          neighborTargets: [
            { pageId: `neighbor-${index}`, imagePath: `neighbor-${index}.png` },
          ],
          selectedPage,
          selectedPageImagePath: selectedPage.imagePath,
        }),
      { initialProps: { index: 0 } },
    );

    for (let index = 0; index < 6; index += 1) {
      view.rerender({ index });
      await waitFor(() => expect(instances).toHaveLength(index + 2));
    }
    const original = instances.map((image) => image.src);
    expect(original.every((source) => source.startsWith("mgt-image:"))).toBe(
      true,
    );
    for (const index of [4, 3, 2]) {
      await act(async () => view.rerender({ index }));
      expect(instances).toHaveLength(7);
    }
    view.rerender({ index: 1 });
    await waitFor(() => expect(instances).toHaveLength(8));
    expect(instances[7].src).toBe("mgt-image://library/neighbor-1.png");
    view.unmount();
    expect(instances.slice(0, 7).map((image) => image.src)).toEqual(original);
  });
  it("owns at most four decoded images and drops every reference at chapter close", async () => {
    const owner = createPageImageRequestCoordinator();
    const cache = new Map<string, string>();
    for (const path of ["a", "b", "c", "d", "a", "e", "f"]) {
      cache.set(path, path);
      await preloadPageImage(owner, path, () => true);
      expect(owner.preloadedByUrl.size).toBeLessThanOrEqual(4);
    }
    expect([...owner.preloadedByUrl.keys()]).toEqual(["d", "a", "e", "f"]);
    clearPageImageRequestCache(cache, owner);
    expect(cache.size).toBe(0);
    expect(owner.preloadedByUrl.size).toBe(0);
    expect(owner.inFlightByPath.size).toBe(0);
    expect(owner.preloadInFlightByUrl.size).toBe(0);
  });
});

const IDLE_JOB: JobState = {
  id: "idle",
  kind: "gemma-analysis",
  progressText: "",
  status: "idle",
};

function installImageGateway(
  getPageImageDataUrl: (path: string) => Promise<string>,
): void {
  Object.defineProperty(window, "mangaApi", {
    configurable: true,
    value: createTestMangaGatewayStub({ getPageImageDataUrl }),
  });
}

function makeChapter(): ChapterSnapshot {
  const pages = [
    makePage("page-1", "page-1.png"),
    makePage("page-2", "page-2.png"),
    makePage("page-3", "page-3.png"),
  ];
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    id: "chapter-1",
    pageOrder: pages.map((page) => page.id),
    pages,
    sourceKind: "images",
    status: "idle",
    title: "chapter",
    updatedAt: "2026-01-01T00:00:00.000Z",
    workId: "work-1",
  };
}

function makePage(id: string, imagePath: string): MangaPage {
  return {
    analysisStatus: "completed",
    blocks: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    dataUrl: "",
    height: 1600,
    id,
    imagePath,
    name: `${id}.png`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    width: 1200,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T) => void;
} {
  let rejectPromise: ((reason?: unknown) => void) | undefined;
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    rejectPromise = reject;
    resolvePromise = resolve;
  });
  return {
    promise,
    reject(reason) {
      if (!rejectPromise)
        throw new Error("Deferred promise was not initialized.");
      rejectPromise(reason);
    },
    resolve(value) {
      if (!resolvePromise)
        throw new Error("Deferred promise was not initialized.");
      resolvePromise(value);
    },
  };
}

class ImmediateDecodingImage {
  decoding = "auto";
  src = "";

  async decode(): Promise<void> {
    return undefined;
  }

  removeAttribute(): void {
    this.src = "";
  }
}
