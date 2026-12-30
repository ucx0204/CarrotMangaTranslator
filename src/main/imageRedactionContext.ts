import { assertSupportedRedactionSize } from "../shared/imageRedactionLimits";
import { normalizedRegionToPixelRect } from "../shared/region";
import type { MangaPage } from "../shared/libraryTypes";
import type { BBox } from "../shared/textTypes";
import { readImageRedactionState } from "./imageRedactionStore";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { constants, deflateSync, inflateSync } from "node:zlib";
import { nativeImage } from "electron";
import type {
  ImageRedactionPage,
  ImageRedactionStroke,
} from "../shared/imageRedaction";
import type { PixelRect } from "../shared/region";
import { getAppPaths } from "./appPaths";
import { loadPageImageSnapshot } from "./inpainting/imageIO";
import { decodeImageThroughRuntime } from "./simplePageRuntime";
import {
  flattenImageRedaction,
  projectImageRedactionCrop,
  rasterizeImageRedaction,
} from "./imageRedactionPixels";

import { fingerprintImageFile } from "./imageFingerprint";

/** Only an approved empty page or a completed crop with no overlap is clear. */
type RedactionMask =
  | { strokes: ImageRedactionStroke[] }
  | "clear"
  | Uint8Array
  | { compressed: Buffer };

type Source = {
  width: number;
  height: number;
  mask: RedactionMask;
  fingerprint: string;
  copy?: Promise<string>;
  signal?: AbortSignal;
};
type Approval = {
  sources: Map<string, Source>;
  copies: Promise<string>[];
  closed: boolean;
  signal?: AbortSignal;
};
const contexts = new AsyncLocalStorage<Approval>();

function activeApproval() {
  const approval = contexts.getStore();
  if (approval?.closed)
    throw new Error("이미지 확인이 종료되었습니다. 작업을 다시 시작해 주세요.");
  approval?.signal?.throwIfAborted();
  return approval;
}

// Retain this public transmission-context entry point for existing callers.
export function imageFingerprint(path: string): Promise<string> {
  return fingerprintImageFile(path);
}
export async function withApprovedImageRedactions<T>(
  pages: readonly ImageRedactionPage[],
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const sources = new Map<string, Source>(
    pages.map((page) => [
      resolve(page.imagePath),
      {
        width: page.width,
        height: page.height,
        fingerprint: page.fingerprint,
        mask: { strokes: page.strokes },
        signal,
      },
    ]),
  );
  const approval: Approval = { sources, copies: [], closed: false, signal };
  try {
    return await contexts.run(approval, run);
  } finally {
    // Async continuations inherit the store even after run resolves. Revoke
    // approval first. Retain only copy promises, including replaced paths.
    approval.closed = true;
    sources.clear();
    const results = await Promise.allSettled(approval.copies);
    approval.copies.length = 0;
    for (const result of results) {
      // A failed write already rejects prepareExternalImageFile.
      if (result.status === "fulfilled")
        await rm(result.value, { force: true }).catch((error: unknown) =>
          console.error("Redacted image cleanup failed", error),
        );
    }
  }
}
function sourceMask(source: Source): Uint8Array | null {
  let state = source.mask;
  if (state === "clear") return null;
  if ("strokes" in state) {
    if (!Array.isArray(state.strokes))
      throw new Error("가리기 내역을 확인할 수 없습니다.");
    if (state.strokes.length === 0) {
      assertSupportedRedactionSize(source);
      source.mask = "clear";
      return null;
    }
    state = rasterizeImageRedaction(source.width, source.height, state.strokes);
    source.mask = state;
  }
  const length = source.width * source.height;
  const mask =
    "compressed" in state
      ? inflateSync(state.compressed, { maxOutputLength: length })
      : state;
  if (!(mask instanceof Uint8Array) || mask.length !== length)
    throw new Error("가리기 이미지 크기가 다릅니다.");
  return mask;
}

// A review can retain two new crops per SFX until the entire job finishes.
// Keep large masks in a checksummed stream, never a reference to the parent.
function retainCropMask(mask: Uint8Array | null): RedactionMask {
  if (mask === null) return "clear";
  if (mask.length < 64 * 1024) return mask;
  const packed = deflateSync(mask, { level: 1, strategy: constants.Z_RLE });
  return packed.length * 2 < mask.length
    ? { compressed: Buffer.from(packed) }
    : mask;
}

export async function registerImageRedactionCrop(
  path: string,
  parentPath: string,
  rect: PixelRect,
  size = { width: rect.w, height: rect.h },
): Promise<void> {
  const approval = activeApproval();
  if (!approval) return;
  const parent = requireSource(parentPath);
  const mask = projectImageRedactionCrop(
    sourceMask(parent),
    parent,
    rect,
    size,
  );
  const child: Source = {
    width: size.width,
    height: size.height,
    mask: retainCropMask(mask),
    fingerprint: await imageFingerprint(path),
    signal: parent.signal,
  };
  assertCurrentSource(parentPath, parent);
  approval.sources.set(resolve(path), child);
}
function requireSource(path: string): Source {
  const source = activeApproval()?.sources.get(resolve(path));
  if (!source)
    throw new Error(
      "전송 전에 확인하지 않은 이미지입니다. 작업을 다시 시작해 주세요.",
    );
  return source;
}
function assertCurrentSource(path: string, source: Source) {
  if (requireSource(path) !== source)
    throw new Error("확인한 원본 이미지가 변경되었습니다.");
}
function verifiedSource(
  path: string | undefined,
  width: number,
  height: number,
): Source | undefined {
  if (!activeApproval()) return undefined;
  const source = requireSource(path ?? "");
  if (source.width !== width || source.height !== height)
    throw new Error("가리기 영역의 이미지 크기가 변경되었습니다.");
  return source;
}

export function externalImageMask(
  path: string | undefined,
  width: number,
  height: number,
): Uint8Array | undefined {
  const source = verifiedSource(path, width, height);
  if (!source) return undefined;
  // A caller can edit or transfer its own working mask without changing approval.
  const mask = sourceMask(source);
  return mask === null ? new Uint8Array(width * height) : Uint8Array.from(mask);
}
export async function readApprovedImageSourceSnapshot(
  path: string | undefined,
): Promise<Buffer | undefined> {
  if (!activeApproval()) return undefined;
  const file = path ?? "";
  return readVerifiedSnapshot(file, requireSource(file));
}
async function readVerifiedSnapshot(
  path: string,
  source: Source,
): Promise<Buffer> {
  const bytes = await readFile(path);
  assertCurrentSource(path, source);
  if (createHash("sha256").update(bytes).digest("hex") !== source.fingerprint)
    throw new Error("확인한 원본 이미지가 변경되었습니다.");
  return bytes;
}
export async function prepareExternalImageFile(
  path: string,
  root?: string,
): Promise<string> {
  await requireImageRedactionReview(root);
  const approval = activeApproval();
  if (!approval) return path;
  const source = requireSource(path);
  const bytes = await readVerifiedSnapshot(path, source);
  assertCurrentSource(path, source);
  if (!source.copy) {
    source.copy = writeRedactedCopy(path, bytes, source, root);
    approval.copies.push(source.copy);
  }
  const result = await source.copy;
  assertCurrentSource(path, source);
  return result;
}
async function writeRedactedCopy(
  path: string,
  bytes: Buffer,
  source: Source,
  root = getAppPaths().dataRoot,
): Promise<string> {
  const original = await loadPageImageSnapshot(
    path,
    bytes,
    (filePath) =>
      decodeImageThroughRuntime(
        getAppPaths().runtimeDir,
        filePath,
        source.signal,
      ),
    source.signal,
  );
  source.signal?.throwIfAborted();
  const size = original.getSize();
  if (size.width !== source.width || size.height !== source.height)
    throw new Error("가리기 이미지 크기가 변경되었습니다.");
  const pixels = original.toBitmap();
  if (pixels.length !== source.width * source.height * 4)
    throw new Error("가리기 이미지 크기가 다릅니다.");
  const mask = sourceMask(source);
  const image = nativeImage.createFromBitmap(
    mask === null ? pixels : flattenImageRedaction(pixels, mask),
    size,
  );
  const directory = join(root, "external-image-copies");
  await mkdir(directory, { recursive: true });
  const output = join(directory, `${randomUUID()}.png`);
  await writeFile(output, image.toPNG());
  return output;
}

export async function requireImageRedactionReview(
  root?: string,
): Promise<void> {
  if (!activeApproval() && (await readImageRedactionState(root)).enabled)
    throw new Error("외부 이미지 전송 전에 가릴 페이지를 확인해 주세요.");
}
export function externalImageRegionIsHidden(
  page: Pick<MangaPage, "imagePath" | "width" | "height">,
  bbox: BBox,
): boolean {
  const source = verifiedSource(page.imagePath, page.width, page.height);
  if (!source) return false;
  const mask = sourceMask(source);
  if (mask === null) return false;
  const rect = normalizedRegionToPixelRect(bbox, page);
  return maskIntersects(mask, page.width, rect);
}
function maskIntersects(
  mask: Uint8Array,
  width: number,
  rect: PixelRect,
): boolean {
  for (let y = rect.y; y < rect.y + rect.h; y++)
    for (let x = rect.x; x < rect.x + rect.w; x++)
      if (mask[y * width + x]) return true;
  return false;
}
