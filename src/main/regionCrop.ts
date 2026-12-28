import { nativeImage } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { BBox, TranslationBlock } from "../shared/textTypes";
import type { MangaPage } from "../shared/libraryTypes";
import {
  isUsableRegionBbox,
  mapCropNormalizedBboxToPageBbox,
  normalizedRegionToPixelRect,
  type PixelRect,
} from "../shared/region";
import { logInfo, logWarn } from "./logger";
import { throwIfAborted } from "./pipeline/failure";
import { orientStripImage } from "./stripOrientation";

export type ImageDecodeFallback = (
  filePath: string,
  signal?: AbortSignal,
) => Promise<Buffer | null>;

export async function createRegionCropPage(
  page: MangaPage,
  bbox: BBox,
  jobId: string,
  runDir: string,
  decodeFallback: ImageDecodeFallback,
  signal?: AbortSignal,
): Promise<{
  cropPage: MangaPage;
  cropRect: PixelRect;
}> {
  assertNotAborted(signal);
  if (!isUsableRegionBbox(bbox)) {
    throw new Error("번역할 영역이 너무 작습니다.");
  }

  const source = await loadImageForRegionCrop(
    page.imagePath,
    decodeFallback,
    signal,
  );
  assertNotAborted(signal);

  const cropRect = normalizedRegionToPixelRect(
    bbox,
    { width: page.width, height: page.height },
    8,
  );
  const crop = source.crop({
    x: cropRect.x,
    y: cropRect.y,
    width: cropRect.w,
    height: cropRect.h,
  });
  if (crop.isEmpty()) {
    throw new Error("선택 영역 이미지를 만들지 못했습니다.");
  }

  assertNotAborted(signal);
  const png = crop.toPNG();
  assertNotAborted(signal);

  const cropDir = join(runDir, "region-crops");
  assertNotAborted(signal);
  await mkdir(cropDir, { recursive: true });
  assertNotAborted(signal);
  const cropPath = join(cropDir, `${page.id}-${jobId}.png`);
  try {
    assertNotAborted(signal);
    await writeFile(cropPath, png, { signal });
    assertNotAborted(signal);
  } catch (error) {
    await rm(cropPath, { force: true }).catch((cleanupError) => {
      logWarn("Failed to remove incomplete region crop", {
        cropPath,
        cleanupError,
      });
    });
    throw error;
  }

  return {
    cropRect,
    cropPage: {
      ...page,
      id: `${page.id}-region-${jobId}`,
      name: `${page.name} 선택 영역`,
      imagePath: cropPath,
      dataUrl: "",
      inpaintedImagePath: undefined,
      inpaintMaskPath: undefined,
      maskProvenance: undefined,
      translationCompletion: undefined,
      translationCheckpoint: undefined,
      blockOrder: [],
      soundEffectReview: undefined,
      width: cropRect.w,
      height: cropRect.h,
      blocks: [],
      analysisStatus: "idle",
      lastError: undefined,
    },
  };
}

export function mapRegionBlocksToPageBlocks(
  blocks: TranslationBlock[],
  page: MangaPage,
  cropRect: PixelRect,
): TranslationBlock[] {
  const pageSize = { width: page.width, height: page.height };
  return blocks.map((block) => {
    const id = `${page.id}-region-block-${randomUUID()}`;
    return {
      ...block,
      id,
      bbox: mapCropNormalizedBboxToPageBbox(cropRect, pageSize, block.bbox),
      renderBbox: block.renderBbox
        ? mapCropNormalizedBboxToPageBbox(
            cropRect,
            pageSize,
            block.renderBbox,
            true,
          )
        : undefined,
      ...(block.generatedLettering
        ? {
            generatedLettering: {
              ...block.generatedLettering,
              maskStrokes: block.generatedLettering.maskStrokes?.map(
                (stroke) =>
                  stroke.space === "asset"
                    ? stroke
                    : {
                        ...stroke,
                        radiusX: (stroke.radiusX * cropRect.w) / page.width,
                        radiusY: (stroke.radiusY * cropRect.h) / page.height,
                        points: stroke.points.map((point) => ({
                          x:
                            (cropRect.x * 1000 + point.x * cropRect.w) /
                            page.width,
                          y:
                            (cropRect.y * 1000 + point.y * cropRect.h) /
                            page.height,
                        })),
                      },
              ),
              occlusionPolygons:
                block.generatedLettering.occlusionPolygons?.map((polygon) =>
                  polygon.map((point) => ({
                    x:
                      ((cropRect.x + (point.x * cropRect.w) / 1000) /
                        page.width) *
                      1000,
                    y:
                      ((cropRect.y + (point.y * cropRect.h) / 1000) /
                        page.height) *
                      1000,
                  })),
                ),
            },
          }
        : {}),
      bboxSpace: "normalized_1000",
      renderBboxSpace: block.renderBbox ? "normalized_1000" : undefined,
    };
  });
}

export async function loadImageForRegionCrop(
  imagePath: string,
  decodeFallback: ImageDecodeFallback,
  signal?: AbortSignal,
): Promise<Electron.NativeImage> {
  assertNotAborted(signal);
  if (extname(imagePath).toLowerCase() === ".webp") {
    const pngBuffer = await decodeFallback(imagePath, signal);
    assertNotAborted(signal);
    if (pngBuffer) {
      const converted = nativeImage.createFromBuffer(pngBuffer);
      if (!converted.isEmpty()) {
        logInfo("Region crop decoded webp through png conversion", {
          imagePath,
        });
        return converted;
      }
    }
    throw new Error("WEBP 이미지를 PNG로 변환하지 못했습니다.");
  }

  const direct = nativeImage.createFromPath(imagePath);
  assertNotAborted(signal);
  if (!direct.isEmpty()) {
    return orientStripImage(direct, imagePath, nativeImage, undefined, signal);
  }

  const bytes = await readFile(imagePath).catch((error: unknown) => {
    throw new Error("선택한 페이지 이미지를 읽지 못했습니다.", {
      cause: error,
    });
  });
  assertNotAborted(signal);
  const decoded = nativeImage.createFromBuffer(bytes);
  if (!decoded.isEmpty())
    return orientStripImage(decoded, imagePath, nativeImage, bytes, signal);
  throw new Error("선택한 페이지 이미지를 읽지 못했습니다.");
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal) {
    throwIfAborted(signal);
  }
}
