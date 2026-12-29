/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  usePageThumbnail,
  useScrollToCurrentPage,
} from "../src/renderer/src/components/pageThumbnails";
import {
  observeThumbnailResolution,
  useThumbnailResolution,
} from "../src/renderer/src/hooks/useThumbnailResolution";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares live border sizes across subscribers without reviving detached frames", () => {
  type Change = {
    target: HTMLElement;
    borderBoxSize?: Array<{ inlineSize: number; blockSize: number }>;
  };
  const observe = vi.fn(),
    disconnect = vi.fn(),
    unobserve = vi.fn();
  let notify!: (entries: Change[]) => void;
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
      constructor(callback: typeof notify) {
        notify = callback;
      }
    },
  );
  const frame = document.createElement("div"),
    other = document.createElement("div");
  const first = vi.fn(),
    second = vi.fn(),
    last = vi.fn();
  const detach = observeThumbnailResolution(frame, first);
  const stop = observeThumbnailResolution(frame, second);
  const finish = observeThumbnailResolution(other, last);
  try {
    expect(observe).toHaveBeenCalledTimes(2);
    const entry = {
      target: frame,
      borderBoxSize: [{ inlineSize: 95, blockSize: 170 }],
    };
    notify([entry, entry]);
    expect(first.mock.calls).toEqual([[128], [192]]);
    expect(second.mock.calls).toEqual(first.mock.calls);
    expect(last).toHaveBeenCalledExactlyOnceWith(128);
    detach();
    detach();
    expect(unobserve).not.toHaveBeenCalled();
    notify([{ target: frame }]);
    expect(second).toHaveBeenLastCalledWith(128);
    expect(first).toHaveBeenCalledTimes(2);
    stop();
    expect(unobserve).toHaveBeenCalledExactlyOnceWith(frame);
    notify([entry]);
    expect(second).toHaveBeenCalledTimes(3);
    expect(disconnect).not.toHaveBeenCalled();
  } finally {
    detach();
    stop();
    finish();
  }
  expect(disconnect).toHaveBeenCalledOnce();
});

it("waits until a collapsed page list opens before scrolling to the current page once", () => {
  const list = document.createElement("div");
  const row = document.createElement("label");
  row.setAttribute("aria-current", "page");
  row.scrollIntoView = vi.fn();
  list.append(row);
  const observe = vi.fn();
  const disconnect = vi.fn();
  let notify: (height: number) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect = disconnect;
      constructor(
        callback: (entries: { contentRect: { height: number } }[]) => void,
      ) {
        notify = (height) => callback([{ contentRect: { height } }]);
      }
    },
  );
  const root = { current: list };
  const { rerender } = renderHook(
    (revision) => useScrollToCurrentPage(root, "page-4", revision),
    { initialProps: 1 },
  );
  expect(observe).toHaveBeenCalledWith(row);
  notify(0);
  expect(row.scrollIntoView).not.toHaveBeenCalled();
  notify(36);
  expect(disconnect).toHaveBeenCalled();
  rerender(2);
  expect(observe).toHaveBeenCalledOnce();
  expect(row.scrollIntoView).toHaveBeenCalledExactlyOnceWith({
    block: "center",
    inline: "nearest",
  });
});

it("requests physical thumbnail pixels and leaves original previews unbounded", async () => {
  vi.stubGlobal("devicePixelRatio", 2);
  const getPageImageDataUrl = vi.fn(async () => "image");
  window.mangaApi = createTestMangaGatewayStub({ getPageImageDataUrl });
  const observe = (_element: Element, show: () => void) => {
    show();
    return () => {};
  };
  const page = { imagePath: "source.png", dataUrl: "" };
  // A real mounted frame is necessary: visibility gates the request.
  const Frame = ({ original = false }: { original?: boolean }) => {
    const { frameRef } = usePageThumbnail<HTMLDivElement>(page, observe, {
      original,
    });
    return <div ref={frameRef} />;
  };
  const { render } = await import("@testing-library/react");
  const view = render(<Frame />);
  await waitFor(() =>
    expect(getPageImageDataUrl).toHaveBeenCalledWith("source.png", 256),
  );
  view.rerender(<Frame original />);
  await waitFor(() =>
    expect(getPageImageDataUrl).toHaveBeenCalledWith("source.png"),
  );
});

it("uses the original above the derivative size ceiling to avoid blur", () => {
  vi.stubGlobal("devicePixelRatio", 4);
  const { result } = renderHook(() =>
    useThumbnailResolution(undefined, false, 600),
  );
  expect(result.current).toBeUndefined();
});

it("releases the size listener when switching to original images", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("matchMedia", undefined);
  const { result, rerender } = renderHook(
    (original) => useThumbnailResolution(undefined, original),
    { initialProps: false },
  );
  expect(result.current).toBe(128);
  rerender(true);
  expect(result.current).toBeUndefined();
  vi.stubGlobal("devicePixelRatio", 2);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(result.current).toBeUndefined();
  rerender(false);
  expect(result.current).toBe(256);
});

it("tracks size changes on window resize when matchMedia is unavailable", () => {
  vi.stubGlobal("matchMedia", undefined);
  vi.stubGlobal("ResizeObserver", undefined);
  vi.stubGlobal("devicePixelRatio", undefined);
  const frame = document.createElement("div");
  const bounds = vi.spyOn(frame, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(0, 0, 90, 100));
  const ref = { current: frame };
  const { result, unmount } = renderHook(() => useThumbnailResolution(ref));
  expect(result.current).toBe(128);
  bounds.mockReturnValue(new DOMRect(0, 0, 200, 120));
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(result.current).toBe(256);
  unmount();
  bounds.mockClear();
  window.dispatchEvent(new Event("resize"));
  expect(bounds).not.toHaveBeenCalled();
});

it("uses the observed frame and a 1x media query when display density is missing", () => {
  const target = new EventTarget();
  const matchMedia = vi.fn(() => target);
  const observe = vi.fn();
  const disconnect = vi.fn();
  let notify = () => {};
  vi.stubGlobal("matchMedia", matchMedia);
  vi.stubGlobal("devicePixelRatio", undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect = disconnect;
      constructor(callback: () => void) {
        notify = callback;
      }
    },
  );
  const frame = document.createElement("div");
  const bounds = vi.spyOn(frame, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(0, 0, 90, 100));
  const ref = { current: frame };
  const { result, unmount } = renderHook(() => useThumbnailResolution(ref));
  expect(observe).toHaveBeenCalledWith(frame, { box: "border-box" });
  expect(matchMedia).toHaveBeenCalledWith("(resolution: 1dppx)");
  expect(result.current).toBe(128);
  bounds.mockReturnValue(new DOMRect(0, 0, 90, 300));
  act(() => notify());
  expect(result.current).toBe(320);
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("updates pixels when display density changes without a window resize", () => {
  const target = new EventTarget();
  const matchMedia = vi.fn(() => target);
  vi.stubGlobal("matchMedia", matchMedia);
  vi.stubGlobal("devicePixelRatio", 1);
  const { result, unmount } = renderHook(() =>
    useThumbnailResolution(undefined, false, 100),
  );
  expect(result.current).toBe(128);
  act(() => {
    vi.stubGlobal("devicePixelRatio", 2);
    target.dispatchEvent(new Event("change"));
  });
  expect(result.current).toBe(256);
  unmount();
  const count = matchMedia.mock.calls.length;
  target.dispatchEvent(new Event("change"));
  expect(matchMedia).toHaveBeenCalledTimes(count);
});
