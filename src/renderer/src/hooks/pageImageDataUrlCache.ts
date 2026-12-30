import { libraryGateway as mangaGateway } from "../api/libraryGateway";

const PAGE_IMAGE_CACHE_LIMIT = 6;
const PAGE_IMAGE_PRELOAD_LIMIT = 4;
// Clearing src on a detached Image leaves Chromium's broken-image fallback
// tree alive. Replace only active requests, with a local one-pixel GIF.
const CANCELLED_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

type PendingDecode = {
  image: HTMLImageElement;
  ready: Promise<void>;
  paths: Set<string>;
};

export type PageImageRequestCoordinator = {
  epoch: number;
  inFlightByPath: Map<string, Promise<string>>;
  preloadInFlightByUrl: Map<string, PendingDecode>;
  preloadedByUrl: Map<string, HTMLImageElement>;
};

export function createPageImageRequestCoordinator(): PageImageRequestCoordinator {
  return {
    epoch: 0,
    inFlightByPath: new Map(),
    preloadInFlightByUrl: new Map(),
    preloadedByUrl: new Map(),
  };
}

export function clearPageImageRequestCache(
  cache: Map<string, string>,
  coordinator: PageImageRequestCoordinator,
): void {
  cache.clear();
  coordinator.epoch += 1;
  coordinator.inFlightByPath.clear();
  for (const { image } of coordinator.preloadInFlightByUrl.values())
    image.src = CANCELLED_IMAGE;
  coordinator.preloadInFlightByUrl.clear();
  coordinator.preloadedByUrl.clear();
}

/** The same page can be displayed as an original and as the edited frame.
 * A clear invalidates even a file overwritten in place, without blanking it. */
export function pageImageCacheKey(
  coordinator: PageImageRequestCoordinator,
  pageId: string,
  imagePath: string,
): string {
  return `${coordinator.epoch}:${pageId}:${imagePath}`;
}

/** Keep a request when a prefetched page becomes the selection, or the
 * previous selection becomes a neighbor. Only orphaned decodes are stopped. */
export function cancelUnusedPageDecodes(
  coordinator: PageImageRequestCoordinator,
  keep: ReadonlySet<string>,
): void {
  for (const [url, pending] of coordinator.preloadInFlightByUrl) {
    if ([...pending.paths].some((path) => keep.has(path))) continue;
    coordinator.preloadInFlightByUrl.delete(url);
    pending.image.src = CANCELLED_IMAGE;
  }
}

/** A URL on its own isn't enough to skip loading. Keep the decoded frame
 * recent in both caches as it moves from neighbor to the active page. */
export function getDecodedPageImage(
  cache: Map<string, string>,
  coordinator: PageImageRequestCoordinator,
  cacheKey: string,
) {
  const url = cache.get(cacheKey);
  if (!url) return;
  const image = coordinator.preloadedByUrl.get(url);
  if (!image) return;
  setCachedImageDataUrl(cache, cacheKey, url);
  setPreloadedPageImage(coordinator.preloadedByUrl, url, image);
  return url;
}

export function getCachedPageImageDataUrl(
  cache: Map<string, string>,
  coordinator: PageImageRequestCoordinator,
  cacheKey: string,
  imagePath: string,
  current: () => boolean,
): Promise<string> {
  const cached = cache.get(cacheKey);
  if (cached) {
    setCachedImageDataUrl(cache, cacheKey, cached);
    return Promise.resolve(cached);
  }
  const epoch = coordinator.epoch;
  const request =
    coordinator.inFlightByPath.get(imagePath) ??
    createTrackedPageImageRequest(coordinator, imagePath);
  return request.then((dataUrl) => {
    if (coordinator.epoch === epoch && current()) {
      setCachedImageDataUrl(cache, cacheKey, dataUrl);
    }
    return dataUrl;
  });
}

export function preloadPageImage(
  coordinator: PageImageRequestCoordinator,
  dataUrl: string,
  current: () => boolean,
  imagePath = dataUrl,
): Promise<void> {
  const preloaded = coordinator.preloadedByUrl.get(dataUrl);
  if (preloaded) {
    coordinator.preloadedByUrl.delete(dataUrl);
    coordinator.preloadedByUrl.set(dataUrl, preloaded);
    return Promise.resolve();
  }
  if (typeof Image === "undefined") {
    return Promise.resolve();
  }

  const epoch = coordinator.epoch;
  const request =
    coordinator.preloadInFlightByUrl.get(dataUrl) ??
    createTrackedPageImagePreload(coordinator, dataUrl);
  request.paths.add(imagePath);
  return request.ready.then(() => {
    if (coordinator.epoch !== epoch || !current()) return;
    setPreloadedPageImage(coordinator.preloadedByUrl, dataUrl, request.image);
  });
}

function createTrackedPageImageRequest(
  coordinator: PageImageRequestCoordinator,
  imagePath: string,
): Promise<string> {
  const request = Promise.resolve().then(() =>
    mangaGateway.getPageImageDataUrl(imagePath),
  );
  coordinator.inFlightByPath.set(imagePath, request);
  void request.then(
    () => clearTrackedPageImageRequest(coordinator, imagePath, request),
    () => clearTrackedPageImageRequest(coordinator, imagePath, request),
  );
  return request;
}

function clearTrackedPageImageRequest(
  coordinator: PageImageRequestCoordinator,
  imagePath: string,
  request: Promise<string>,
): void {
  if (coordinator.inFlightByPath.get(imagePath) === request) {
    coordinator.inFlightByPath.delete(imagePath);
  }
}

function createTrackedPageImagePreload(
  coordinator: PageImageRequestCoordinator,
  dataUrl: string,
): PendingDecode {
  const image = new Image();
  image.decoding = "async";
  const request = {
    image,
    ready: decodePageImage(image, dataUrl),
    paths: new Set<string>(),
  };
  coordinator.preloadInFlightByUrl.set(dataUrl, request);
  void request.ready.then(
    () => clearTrackedPageImagePreload(coordinator, dataUrl, request),
    () => clearTrackedPageImagePreload(coordinator, dataUrl, request),
  );
  return request;
}

function decodePageImage(
  image: HTMLImageElement,
  dataUrl: string,
): Promise<void> {
  if (typeof image.decode === "function") {
    image.src = dataUrl;
    return image.decode();
  }
  return new Promise((resolve, reject) => {
    image.onload = () => {
      image.onload = null;
      image.onerror = null;
      resolve();
    };
    image.onerror = () => {
      image.onload = null;
      image.onerror = null;
      reject(new Error("Neighbor page image failed to preload."));
    };
    image.src = dataUrl;
  });
}

function clearTrackedPageImagePreload(
  coordinator: PageImageRequestCoordinator,
  dataUrl: string,
  request: PendingDecode,
): void {
  if (coordinator.preloadInFlightByUrl.get(dataUrl) === request) {
    coordinator.preloadInFlightByUrl.delete(dataUrl);
  }
}

function setPreloadedPageImage(
  preloadedByUrl: Map<string, HTMLImageElement>,
  dataUrl: string,
  image: HTMLImageElement,
): void {
  preloadedByUrl.delete(dataUrl);
  preloadedByUrl.set(dataUrl, image);
  while (preloadedByUrl.size > PAGE_IMAGE_PRELOAD_LIMIT) {
    const oldestUrl = preloadedByUrl.keys().next().value;
    if (!oldestUrl) {
      return;
    }
    preloadedByUrl.delete(oldestUrl);
  }
}

function setCachedImageDataUrl(
  cache: Map<string, string>,
  key: string,
  dataUrl: string,
): void {
  cache.delete(key);
  cache.set(key, dataUrl);
  while (cache.size > PAGE_IMAGE_CACHE_LIMIT) {
    const oldestPageId = cache.keys().next().value;
    if (!oldestPageId) {
      return;
    }
    cache.delete(oldestPageId);
  }
}
