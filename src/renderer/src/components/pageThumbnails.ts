import React from "react";
import { observeThumbnailResolution } from "../hooks/useThumbnailResolution";
import type { MangaPage } from "../../../shared/libraryTypes";
import { libraryGateway } from "../api/libraryGateway";

/** Registers a thumbnail frame; the returned function unregisters it. */
export type ObservePageThumbnail = (
  element: Element,
  onVisible: () => void,
  onHidden?: () => void,
) => () => void;

type Observation = { show: () => void; hide?: () => void; visible: boolean };

type PageThumbnailStatus = "idle" | "loading" | "loaded" | "error";

export type PageThumbnailState = {
  imagePath: string;
  status: PageThumbnailStatus;
  url?: string;
};

const DEFAULT_ROOT_MARGIN = "300px 0px";

/** Scrolls a marked current-page tile into view once after its row is rendered. */
export function useScrollToCurrentPage(
  pickerListRef: React.RefObject<HTMLElement | null>,
  currentPageId: string | null | undefined,
  renderRevision: unknown,
  selector = '[aria-current="page"]',
): void {
  const scrolledRef = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!currentPageId || scrolledRef.current) return;
    const page = pickerListRef.current?.querySelector<HTMLElement>(selector);
    if (!page || typeof page.scrollIntoView !== "function") return;
    const reveal = () => {
      page.scrollIntoView({ block: "center", inline: "nearest" });
      scrolledRef.current = true;
    };
    if (typeof ResizeObserver === "undefined" || page.getClientRects().length) {
      reveal();
      return;
    }
    // The workflow picker starts collapsed on narrow screens. Scrolling a
    // display:none row has no effect, so wait for it to have a layout box.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry.contentRect.height) return;
      observer.disconnect();
      reveal();
    });
    observer.observe(page);
    return () => observer.disconnect();
  }, [currentPageId, pickerListRef, renderRevision, selector]);
}

// A picker may grow to the full chapter height inside a scrolling dialog.
// Observing that full-height list makes even its last page look visible.
function thumbnailScrollRoot(list: HTMLElement): HTMLElement {
  for (let node: HTMLElement | null = list; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return list;
}

/**
 * One IntersectionObserver for a whole scrolling list, instead of one per row.
 * A row can opt into visibility changes or receive one notification only.
 */
export function usePageThumbnailObserver(
  rootRef: React.RefObject<HTMLElement | null>,
  {
    rootMargin = DEFAULT_ROOT_MARGIN,
    enabled = true,
  }: { rootMargin?: string; enabled?: boolean } = {},
): ObservePageThumbnail {
  const callbacksRef = React.useRef<Map<Element, Observation>>(new Map());
  const observerRef = React.useRef<IntersectionObserver | null>(null);

  const observeThumbnail = React.useCallback<ObservePageThumbnail>(
    (element, onVisible, onHidden) => {
      if (typeof IntersectionObserver === "undefined") {
        onVisible();
        return () => undefined;
      }

      const entry = { show: onVisible, hide: onHidden, visible: false };
      callbacksRef.current.set(element, entry);
      observerRef.current?.observe(element);
      return () => {
        if (callbacksRef.current.get(element) !== entry) {
          return;
        }
        callbacksRef.current.delete(element);
        observerRef.current?.unobserve(element);
      };
    },
    [],
  );

  React.useEffect(() => {
    if (!enabled || typeof IntersectionObserver === "undefined") {
      return;
    }
    const root = rootRef.current;
    if (!root) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const callback = callbacksRef.current.get(entry.target);
          if (!callback || callback.visible === entry.isIntersecting) continue;
          callback.visible = entry.isIntersecting;
          if (!entry.isIntersecting) {
            callback.hide?.();
            continue;
          }
          if (!callback.hide) {
            callbacksRef.current.delete(entry.target);
            observer.unobserve(entry.target);
          }
          callback.show();
        }
      },
      { root: thumbnailScrollRoot(root), rootMargin, threshold: 0 },
    );
    observerRef.current = observer;
    for (const element of callbacksRef.current.keys()) {
      observer.observe(element);
    }

    return () => {
      observer.disconnect();
      if (observerRef.current === observer) {
        observerRef.current = null;
      }
    };
  }, [enabled, rootMargin, rootRef]);

  return observeThumbnail;
}

/**
 * The single page-thumbnail loader. Waits for the row to come into view, fetches
 * the data URL once, and retries a single time when the decoded image fails, so
 * one transient decode error does not leave a permanent placeholder.
 */
export function usePageThumbnail<Element extends HTMLElement>(
  page: Pick<MangaPage, "imagePath" | "dataUrl">,
  observeThumbnail: ObservePageThumbnail,
  { original = false }: { original?: boolean } = {},
): {
  frameRef: React.RefObject<Element | null>;
  state: PageThumbnailState;
  markLoaded: (url: string) => void;
  markErrored: (url: string) => void;
} {
  const frameRef = React.useRef<Element>(null);
  const edge = useVisibleThumbnailEdge(
    frameRef,
    observeThumbnail,
    original || !!page.dataUrl,
  );
  const load = useThumbnailLoad(page, edge !== null, edge ?? undefined);
  return { frameRef, ...load };
}

/** null means outside the preview margin, undefined requests original pixels.
 * Measure before the first fetch so a wide tile never fetches two sizes. */
function useVisibleThumbnailEdge(
  frameRef: React.RefObject<HTMLElement | null>,
  observeThumbnail: ObservePageThumbnail,
  original: boolean,
) {
  const [edge, setEdge] = React.useState<number | null | undefined>(null);
  React.useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    let stop: (() => void) | undefined;
    const show = () => {
      if (original) setEdge(undefined);
      else stop ??= observeThumbnailResolution(element, setEdge);
    };
    const hide = () => {
      stop?.();
      stop = undefined;
      setEdge(null);
    };
    const unobserve = observeThumbnail(element, show, hide);
    return () => {
      stop?.();
      unobserve();
    };
  }, [frameRef, observeThumbnail, original]);
  return edge;
}

function useThumbnailLoad(
  page: Pick<MangaPage, "imagePath" | "dataUrl">,
  shouldLoad: boolean,
  thumbnailMaxEdge?: number,
): {
  state: PageThumbnailState;
  markLoaded: (url: string) => void;
  markErrored: (url: string) => void;
} {
  const { imagePath } = page;
  const failureCountRef = React.useRef(0);
  const ready = React.useRef<{ imagePath: string; edge?: number } | null>(null);
  const [requestRevision, setRequestRevision] = React.useState(0);
  const [state, setState] = React.useState<PageThumbnailState>(() =>
    initialState(page),
  );

  React.useEffect(() => {
    failureCountRef.current = 0;
  }, [imagePath]);

  React.useEffect(() => {
    if (!shouldLoad || page.dataUrl) return;
    // Drop the offscreen img and its decoded pixels, but reuse an issued URL
    // for the same file and physical size when the frame scrolls back.
    if (
      ready.current?.imagePath === imagePath &&
      ready.current.edge === thumbnailMaxEdge
    )
      return;
    ready.current = null;
    let cancelled = false;
    setState((current) => ({
      imagePath,
      status: "loading",
      ...(current.imagePath === imagePath ? { url: current.url } : {}),
    }));
    const request = requestThumbnail(imagePath, thumbnailMaxEdge);
    if (!request) {
      setState({ imagePath, status: "error" });
      return;
    }
    void request
      .then((url) => {
        if (cancelled) return;
        ready.current = { imagePath, edge: thumbnailMaxEdge };
        setState({ imagePath, status: "loading", url });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error(error);
        setState({ imagePath, status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [imagePath, page.dataUrl, requestRevision, shouldLoad, thumbnailMaxEdge]);

  const currentState =
    state.imagePath === imagePath && (shouldLoad || page.dataUrl)
      ? state
      : initialState(page);

  const markLoaded = (url: string): void => {
    setState((current) =>
      current.imagePath === imagePath &&
      current.url === url &&
      current.status !== "loaded"
        ? { ...current, status: "loaded" }
        : current,
    );
  };
  const markErrored = (url: string): void => {
    if (currentState.url !== url) return;
    if (failureCountRef.current === 0) {
      failureCountRef.current = 1;
      ready.current = null;
      setState({ imagePath, status: "loading" });
      setRequestRevision((revision) => revision + 1);
      return;
    }
    setState({ imagePath, status: "error" });
  };
  return { state: currentState, markLoaded, markErrored };
}

/**
 * The preload bridge can be absent (detached panel windows, tests), and that
 * throws synchronously rather than rejecting. Treat it as a load failure so the
 * row shows a placeholder instead of tearing down the list.
 */
function requestThumbnail(
  imagePath: string,
  thumbnailMaxEdge?: number,
): Promise<string> | null {
  try {
    return thumbnailMaxEdge === undefined
      ? libraryGateway.getPageImageDataUrl(imagePath)
      : libraryGateway.getPageImageDataUrl(imagePath, thumbnailMaxEdge);
  } catch (_expectedMissingBridge) {
    return null;
  }
}

/** Pages that already carry an inline data URL skip the fetch entirely. */
function initialState(
  page: Pick<MangaPage, "imagePath" | "dataUrl">,
): PageThumbnailState {
  return page.dataUrl
    ? { imagePath: page.imagePath, status: "loading", url: page.dataUrl }
    : { imagePath: page.imagePath, status: "idle" };
}
