import * as React from "react";

/** Request enough source pixels for the current CSS size and display scale. */
export function useThumbnailResolution(
  frameRef?: React.RefObject<HTMLElement | null>,
  original = false,
  fallbackEdge = 128,
): number | undefined {
  const [edge, setEdge] = React.useState(() => physicalEdge(fallbackEdge));
  React.useEffect(() => {
    if (original) return;
    return observeThumbnailResolution(frameRef?.current, setEdge, fallbackEdge);
  }, [frameRef, original, fallbackEdge]);
  return original ? undefined : edge;
}

type Measure = (size?: ResizeObserverSize) => void;
let shared: ReturnType<typeof createResolutionObserver> | undefined;

/** Register only visible frames. One size observer and one density listener
 * serve the entire document, and both are released with the last frame. */
export function observeThumbnailResolution(
  frame: HTMLElement | null | undefined,
  report: (edge: number | undefined) => void,
  fallbackEdge = 128,
) {
  let pixels: number | null | undefined = null;
  const measure: Measure = (size) => {
    const bounds = size ? undefined : frame?.getBoundingClientRect();
    const cssEdge = size
      ? Math.max(size.inlineSize, size.blockSize)
      : Math.max(bounds?.width ?? 0, bounds?.height ?? 0);
    const edge = physicalEdge(cssEdge || fallbackEdge);
    if (pixels !== edge) {
      pixels = edge;
      report(edge);
    }
  };
  measure();
  shared ??= createResolutionObserver();
  return shared(frame, measure);
}

function createResolutionObserver() {
  const frames = new Map<Element, Set<Measure>>();
  const listeners = new Set<Measure>();
  const refresh = () => {
    for (const measure of listeners) measure();
  };
  const resize =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          if (!entries) return refresh();
          for (const entry of entries) {
            const subscribers = frames.get(entry.target);
            if (subscribers)
              for (const update of subscribers)
                update(entry.borderBoxSize?.[0]);
          }
        })
      : undefined;
  const fallback = !resize || typeof window.matchMedia !== "function";
  if (fallback) window.addEventListener("resize", refresh);
  const stopResolutionWatch = watchDevicePixelRatio(refresh);
  return (frame: HTMLElement | null | undefined, measure: Measure) => {
    listeners.add(measure);
    if (frame && resize) {
      if (!frames.has(frame)) {
        frames.set(frame, new Set());
        resize.observe(frame, { box: "border-box" });
      }
      frames.get(frame)?.add(measure);
    }
    return () => {
      if (!listeners.delete(measure)) return;
      if (
        frame &&
        frames.get(frame)?.delete(measure) &&
        !frames.get(frame)?.size
      ) {
        frames.delete(frame);
        if (listeners.size) resize?.unobserve(frame);
      }
      if (listeners.size) return;
      resize?.disconnect();
      if (fallback) window.removeEventListener("resize", refresh);
      stopResolutionWatch();
      shared = undefined;
    };
  };
}

function watchDevicePixelRatio(measure: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  let query: MediaQueryList;
  const watch = () => {
    if (query) {
      query.removeEventListener("change", watch);
      measure();
    }
    query = window.matchMedia(
      `(resolution: ${window.devicePixelRatio || 1}dppx)`,
    );
    query.addEventListener("change", watch);
  };
  watch();
  return () => query.removeEventListener("change", watch);
}

function physicalEdge(cssEdge: number): number | undefined {
  const pixels = Math.max(
    64,
    Math.ceil((cssEdge * (window.devicePixelRatio || 1)) / 64) * 64,
  );
  // Oversized/zoomed previews retain original detail instead of hitting a cap.
  return pixels <= 2048 ? pixels : undefined;
}
