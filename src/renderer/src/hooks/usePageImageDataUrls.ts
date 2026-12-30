import React from "react";
import type { MangaPage } from "../../../shared/libraryTypes";
import {
  cancelUnusedPageDecodes,
  clearPageImageRequestCache,
  createPageImageRequestCoordinator,
  getCachedPageImageDataUrl,
  getDecodedPageImage,
  pageImageCacheKey,
  preloadPageImage,
  type PageImageRequestCoordinator,
} from "./pageImageDataUrlCache";
import {
  createReadyPageImageFrame,
  EMPTY_PAGE_IMAGE_FRAME,
  isPageImageFrameLoading,
  markPageImageFrameFailed,
  markPageImageFramePending,
  resolveRenderablePageImages,
  type PageImageFrame,
} from "./pageImageFrame";

type NeighborPageImageTarget = {
  pageId: string;
  imagePath: string;
  originalImagePath?: string;
};

type NeighborPageImageRequest = {
  cacheKey: string;
  imagePath: string;
};

const EMPTY_NEIGHBOR_TARGETS: NeighborPageImageTarget[] = [];

type UsePageImageDataUrlsOptions = {
  recoverUnavailableImage?: (
    pageId: string,
    imagePath: string,
  ) => Promise<boolean>;
  chapterId: string | null;
  selectedPage: MangaPage | null;
  selectedPageImagePath: string | null;
  /** Adjacent pages to prefetch so flipping swaps from cache without a blank frame. */
  neighborTargets?: NeighborPageImageTarget[];
};

type UsePageImageDataUrlsResult = {
  selectedPageImageDataUrl: string;
  selectedPageImageDataUrlPageId: string | null;
  selectedPageImageLoading: boolean;
  selectedPageOriginalImageDataUrl: string;
  selectedPageOriginalImageDataUrlPageId: string | null;
  selectedPageOriginalImageLoading: boolean;
  clearPageImageCache: () => void;
};

type PageCache = {
  chapterId: string | null;
  cache: Map<string, string>;
  coordinator: PageImageRequestCoordinator;
};

type FrameRequest = PageCache & {
  cacheRevision: number;
  pageId: string | null;
  imagePath: string | null;
  recoverUnavailableImage?: UsePageImageDataUrlsOptions["recoverUnavailableImage"];
};

export function usePageImageDataUrls({
  chapterId,
  selectedPage,
  selectedPageImagePath,
  neighborTargets = EMPTY_NEIGHBOR_TARGETS,
  recoverUnavailableImage,
}: UsePageImageDataUrlsOptions): UsePageImageDataUrlsResult {
  const [cacheRevision, setCacheRevision] = React.useState(0);
  const [cache] = React.useState(() => new Map<string, string>());
  const [coordinator] = React.useState(createPageImageRequestCoordinator);
  const pageId = selectedPage?.id ?? null;
  const originalImagePath = selectedPage?.imagePath ?? null;
  const selectedImagePath = selectedPageImagePath ?? originalImagePath;
  const sharedSource = originalImagePath === selectedImagePath;
  const clearPageImageCache = React.useCallback(() => {
    clearPageImageRequestCache(cache, coordinator);
    setCacheRevision((revision) => revision + 1);
  }, [cache, coordinator]);

  React.useEffect(
    () => () => clearPageImageRequestCache(cache, coordinator),
    [chapterId, cache, coordinator],
  );

  const owner = { chapterId, cache, coordinator };
  const currentSelected = useDecodedPageFrame({
    ...owner,
    cacheRevision,
    pageId,
    imagePath: originalImagePath ? selectedImagePath : null,
    recoverUnavailableImage,
  });
  // The untouched page already is the original. Keeping one frame avoids
  // issuing a second request and restarting it on every selected-frame change.
  const currentOriginal = useDecodedPageFrame({
    ...owner,
    cacheRevision,
    pageId,
    imagePath: sharedSource ? null : originalImagePath,
  });
  useNeighborPagePrefetch(owner, neighborTargets, recoverUnavailableImage);

  React.useEffect(() => {
    if (!coordinator.preloadInFlightByUrl.size) return;
    const keep = new Set<string>();
    if (originalImagePath) keep.add(originalImagePath);
    if (selectedImagePath) keep.add(selectedImagePath);
    for (const target of neighborTargets) {
      keep.add(target.imagePath);
      if (target.originalImagePath) keep.add(target.originalImagePath);
    }
    cancelUnusedPageDecodes(coordinator, keep);
  }, [coordinator, originalImagePath, selectedImagePath, neighborTargets]);
  const { original, selected } = resolveRenderablePageImages({
    coordinator,
    currentOriginal: sharedSource ? currentSelected : currentOriginal,
    currentSelected,
    originalImagePath,
    pageId,
    pageImageCache: cache,
    selectedImagePath,
  });
  return {
    selectedPageImageDataUrl: selected.dataUrl,
    selectedPageImageDataUrlPageId: selected.readyPageId,
    selectedPageImageLoading: isPageImageFrameLoading(selected, pageId),
    selectedPageOriginalImageDataUrl: original.dataUrl,
    selectedPageOriginalImageDataUrlPageId: original.readyPageId,
    selectedPageOriginalImageLoading: isPageImageFrameLoading(original, pageId),
    clearPageImageCache,
  };
}

function useDecodedPageFrame({
  cache,
  coordinator,
  chapterId,
  cacheRevision,
  pageId,
  imagePath,
  recoverUnavailableImage,
}: FrameRequest): PageImageFrame {
  const [frame, setFrame] = React.useState<PageImageFrame>(
    EMPTY_PAGE_IMAGE_FRAME,
  );
  React.useEffect(() => {
    if (!pageId || !imagePath) {
      setFrame(EMPTY_PAGE_IMAGE_FRAME);
      return;
    }
    const cacheKey = pageImageCacheKey(coordinator, pageId, imagePath);
    const ready = getDecodedPageImage(cache, coordinator, cacheKey);
    if (ready) {
      setFrame((current) =>
        current.readyPageId === pageId &&
        current.renderedCacheKey === cacheKey &&
        current.dataUrl === ready
          ? current
          : createReadyPageImageFrame(pageId, ready, cacheKey),
      );
      return;
    }
    setFrame((current) => markPageImageFramePending(current, pageId));
    const epoch = coordinator.epoch;
    let cancelled = false;
    const current = () => !cancelled && coordinator.epoch === epoch;
    void loadDecodedPageImage(cache, coordinator, cacheKey, imagePath, current)
      .then((url) => {
        if (current() && url !== undefined)
          setFrame(createReadyPageImageFrame(pageId, url, cacheKey));
      })
      .catch(async (error) => {
        if (!current()) return;
        if (
          recoverUnavailableImage &&
          (await recoverUnavailableImage(pageId, imagePath).catch(() => false))
        )
          return;
        if (!current()) return;
        setFrame((previous) => markPageImageFrameFailed(previous, pageId));
        console.error(error);
      });
    return () => {
      cancelled = true;
    };
  }, [
    cache,
    coordinator,
    chapterId,
    cacheRevision,
    pageId,
    imagePath,
    recoverUnavailableImage,
  ]);
  return frame;
}

async function loadDecodedPageImage(
  cache: Map<string, string>,
  coordinator: PageImageRequestCoordinator,
  cacheKey: string,
  imagePath: string,
  current: () => boolean,
  prefetch = false,
) {
  const dataUrl = await getCachedPageImageDataUrl(
    cache,
    coordinator,
    cacheKey,
    imagePath,
    current,
  );
  // A late URL from an abandoned page must not start a full-size decode or
  // displace the next page's decoded frame.
  if (!current()) return;
  // Leave the selected pair ahead of an already-warm neighbor in the four-frame cache.
  if (prefetch && coordinator.preloadedByUrl.has(dataUrl)) return dataUrl;
  try {
    await preloadPageImage(coordinator, dataUrl, current, imagePath);
    return dataUrl;
  } catch (error) {
    // A failed file revision must not poison later visits to the same path.
    if (current() && cache.get(cacheKey) === dataUrl) cache.delete(cacheKey);
    throw error;
  }
}

function useNeighborPagePrefetch(
  { cache, coordinator, chapterId }: PageCache,
  neighborTargets: NeighborPageImageTarget[],
  recoverUnavailableImage?: UsePageImageDataUrlsOptions["recoverUnavailableImage"],
): void {
  React.useEffect(() => {
    let cancelled = false;
    const epoch = coordinator.epoch;
    const current = () => !cancelled && coordinator.epoch === epoch;
    for (const target of neighborTargets) {
      for (const request of createNeighborPageImageRequests(
        coordinator,
        target,
      )) {
        void loadDecodedPageImage(
          cache,
          coordinator,
          request.cacheKey,
          request.imagePath,
          current,
          true,
        ).catch(async (error) => {
          if (!current()) return;
          if (
            recoverUnavailableImage &&
            (await recoverUnavailableImage(
              target.pageId,
              request.imagePath,
            ).catch(() => false))
          )
            return;
          if (current()) console.warn("이웃 페이지 미리 불러오기 실패", error);
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [chapterId, neighborTargets, cache, coordinator, recoverUnavailableImage]);
}

function createNeighborPageImageRequests(
  coordinator: PageImageRequestCoordinator,
  target: NeighborPageImageTarget,
): NeighborPageImageRequest[] {
  const requests = [
    {
      cacheKey: pageImageCacheKey(coordinator, target.pageId, target.imagePath),
      imagePath: target.imagePath,
    },
  ];
  if (
    target.originalImagePath &&
    target.originalImagePath !== target.imagePath
  ) {
    requests.push({
      cacheKey: pageImageCacheKey(
        coordinator,
        target.pageId,
        target.originalImagePath,
      ),
      imagePath: target.originalImagePath,
    });
  }
  return requests;
}
