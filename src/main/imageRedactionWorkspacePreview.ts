import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  redactionPreviewRequestSchema,
  type RedactionPreviewRequest,
} from "../shared/imageRedactionWorkspace";
import { getRedactionWorkspacePage } from "./imageRedactionWorkspaceSessions";
import { tryReadOpaqueImagePng } from "./runtimeSupport/nativeImagePng";
import { tryWriteGrayPreview } from "./runtimeSupport/rasterPng";
import { loadPageImageSnapshot } from "./inpainting/imageIO";
import type { ImageDecodeFallback } from "./regionCrop";

import {
  assertRedactionPreviewRegion,
  redactionPreviewVariantKey,
} from "../shared/imageRedactionPreview";

type SourceRead = { users: number; image?: Promise<Electron.NativeImage> };
type Preview = {
  url: string;
  owners: Set<AbortSignal>;
  idle?: NodeJS.Timeout;
};
const sessions = new WeakMap<AbortSignal, Map<string, SourceRead>>();
const previews = new Map<string, Preview>();
const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const RELEASE_DELAY_MS = 5_000;
let previewBytes = 0;

function releaseSession(signal: AbortSignal) {
  sessions.delete(signal);
  // A quick reopen can reuse the URL after checking the source again.
  // At most 64 entries can be idle. Evicting or reclaiming one stops its timer.
  for (const [key, entry] of previews) {
    if (entry.owners.delete(signal) && !entry.owners.size) {
      entry.idle = setTimeout(() => releasePreview(key), RELEASE_DELAY_MS);
      entry.idle.unref();
    }
  }
}

function releasePreview(key: string) {
  const cached = previews.get(key);
  if (!cached) return;
  clearTimeout(cached.idle);
  previews.delete(key);
  previewBytes -= cached.url.length;
}

function previewReads(signal: AbortSignal) {
  const current = sessions.get(signal);
  if (current) return current;
  const reads = new Map<string, SourceRead>();
  sessions.set(signal, reads);
  signal.addEventListener("abort", () => releaseSession(signal), {
    once: true,
  });
  return reads;
}

export async function getRedactionWorkspacePreview(
  input: RedactionPreviewRequest,
  decodeImage: ImageDecodeFallback,
): Promise<string> {
  const request = redactionPreviewRequestSchema.parse(input);
  const { page, signal } = getRedactionWorkspacePage(
    request.sessionId,
    request.pageId,
  );
  signal.throwIfAborted();
  assertRedactionPreviewRegion(request.region, page);
  // Neighbour thumbnails and a native crop may start together. Each still
  // checks its own file bytes before it can use an image or a cached URL.
  const reads = previewReads(signal);
  const source = `${page.imagePath}\0${page.fingerprint}\0${page.width}x${page.height}`;
  const read: SourceRead = reads.get(source) ?? { users: 0 };
  read.users++;
  reads.set(source, read);
  try {
    const bytes = await readFile(page.imagePath);
    signal.throwIfAborted();
    if (createHash("sha256").update(bytes).digest("hex") !== page.fingerprint)
      throw new Error(
        "원본 이미지가 변경되었습니다. 해당 페이지를 다시 준비해 주세요.",
      );
    const variant = redactionPreviewVariantKey(request.maxEdge, request.region);
    const key = `${source}\0${variant}`;
    const cached = previews.get(key);
    if (cached) {
      previews.delete(key);
      previews.set(key, cached);
      clearTimeout(cached.idle);
      delete cached.idle;
      cached.owners.add(signal);
      return cached.url;
    }
    read.image ??= loadPageImageSnapshot(
      page.imagePath,
      bytes,
      (path) => decodeImage(path, signal),
      signal,
    ).catch((error: unknown) => {
      delete read.image;
      throw error;
    });
    const image = await read.image;
    signal.throwIfAborted();
    const size = image.getSize();
    if (size.width !== page.width || size.height !== page.height)
      throw new Error("원본 이미지 크기가 변경되었습니다.");
    const url = renderPreview(image, request);
    getRedactionWorkspacePage(request.sessionId, request.pageId);
    cachePreview(key, url, signal);
    return url;
  } finally {
    if (--read.users === 0) reads.delete(source);
  }
}

function cachePreview(key: string, url: string, signal: AbortSignal): void {
  if (url.length > MAX_PREVIEW_BYTES) return;
  const owners = previews.get(key)?.owners ?? new Set<AbortSignal>();
  releasePreview(key);
  owners.add(signal);
  while (previews.size >= 64 || previewBytes + url.length > MAX_PREVIEW_BYTES) {
    const first = previews.keys().next().value;
    if (first === undefined) break;
    releasePreview(first);
  }
  previews.set(key, { url, owners });
  previewBytes += url.length;
}

/** Native crop requests retain one output pixel per original source pixel. */
function renderPreview(
  image: Electron.NativeImage,
  request: RedactionPreviewRequest,
): string {
  if (request.region) {
    const crop = image.crop(request.region);
    const size = crop.getSize();
    if (
      size.width !== request.region.width ||
      size.height !== request.region.height
    )
      throw new Error("The native preview crop has an unexpected size");
    return previewUrl(crop);
  }
  const size = image.getSize();
  const scale = Math.min(
    1,
    request.maxEdge / Math.max(size.width, size.height),
  );
  return previewUrl(
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
          quality: "good",
        })
      : image,
  );
}

function previewUrl(image: Electron.NativeImage) {
  const pixels = tryReadOpaqueImagePng(image, "gray");
  const gray = pixels && tryWriteGrayPreview(pixels);
  return gray
    ? `data:image/png;base64,${gray.toString("base64")}`
    : image.toDataURL();
}
