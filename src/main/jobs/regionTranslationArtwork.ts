import { DEFAULT_INPAINTING_MODEL } from "../../shared/inpaintingSettingsTypes";
import {
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { MangaPage } from "../../shared/libraryTypes";
import type { RegionAnalysisRequest } from "../../shared/analysisTypes";
import type { PixelRect } from "../../shared/region";
import {
  loadImageForRegionCrop,
  mapRegionBlocksToPageBlocks,
  type ImageDecodeFallback,
} from "../regionCrop";
import { inpaintPatternPage } from "../inpainting";
import {
  acquireInpaintingEngine,
  erasureRuntimeProgress,
  type ErasureProgressReporter,
} from "../inpainting/inpaintingEnginePool";
import { getAppPaths } from "../appPaths";
import { getAppSettings } from "../settingsStore";
import { createProductionBubbleLayoutRunner } from "../bubbleLayout/bubbleLayoutFacade";
import {
  bubbleLayoutJobOptions,
  runBubbleLayoutMaskPrepass,
} from "./bubbleLayoutJob";
import { applyInpaintingLayoutStates } from "../inpainting/inpaintingLayoutState";
import { withRegionSoundFrames } from "./regionSoundPage";

type RegionArtworkInput = {
  source: MangaPage;
  crop: MangaPage;
  analyzed: MangaPage;
  rect: PixelRect;
  request: RegionAnalysisRequest;
  directory: string;
  decode: ImageDecodeFallback;
  signal: AbortSignal;
  onGpuWait?: ErasureProgressReporter;
  cleanCropPath?: string;
  protectedMask?: Uint8Array;
};

const productionDependencies = {
  getAppPaths,
  getAppSettings,
  acquireInpaintingEngine,
  createBubbleLayoutRunner: createProductionBubbleLayoutRunner,
};

export function regionArtworkRect(
  analyzed: MangaPage,
  source: MangaPage,
  crop: PixelRect,
): PixelRect {
  return analyzed.imagePath === source.imagePath
    ? { x: 0, y: 0, w: source.width, h: source.height }
    : crop;
}

export async function prepareRegionArtwork(
  input: RegionArtworkInput,
  dependencies = productionDependencies,
): Promise<string | undefined> {
  if (!input.request.eraseOriginal) return undefined;
  input.signal.throwIfAborted();
  const rect = regionArtworkRect(input.analyzed, input.source, input.rect);
  if (rect !== input.rect) input = { ...input, crop: input.analyzed, rect };
  const erased = input.request.codexTypesetting
    ? input.analyzed
    : await eraseRegionWithConfiguredEngine(
        await prepareRegionInpaintingContext(input),
        input.decode,
        input.signal,
        dependencies,
        input.onGpuWait,
        regionProtection(input),
      );
  if (!erased.inpaintedImagePath) {
    if (!erased.blocks.length) return undefined;
    throw new Error("선택 영역의 원문을 지우지 못했습니다.");
  }
  const original = PNG.sync.read(
    (
      await loadImageForRegionCrop(
        input.crop.imagePath,
        input.decode,
        input.signal,
      )
    ).toPNG(),
  );
  const erasedImage = await loadImageForRegionCrop(
    erased.inpaintedImagePath,
    input.decode,
    input.signal,
  );
  const patch = PNG.sync.read(
    (input.request.codexTypesetting
      ? erasedImage
      : erasedImage.crop({
          x: input.rect.x,
          y: input.rect.y,
          width: input.rect.w,
          height: input.rect.h,
        })
    ).toPNG(),
  );
  const current = await loadImageForRegionCrop(
    input.source.inpaintedImagePath ?? input.source.imagePath,
    input.decode,
    input.signal,
  );
  const background = PNG.sync.read(current.toPNG());
  mergeRegionArtwork(
    background,
    original,
    patch,
    input.rect,
    input.protectedMask,
  );
  input.signal.throwIfAborted();
  if (input.cleanCropPath)
    await writeFile(input.cleanCropPath, PNG.sync.write(patch), {
      signal: input.signal,
    });
  const path = join(
    input.directory,
    `region-background-${input.source.id}-${randomUUID()}.png`,
  );
  await writeFile(path, PNG.sync.write(background), { signal: input.signal });
  return path;
}

function regionProtection({ protectedMask, source, rect }: RegionArtworkInput) {
  if (!protectedMask) return;
  const mask = new Uint8Array(source.width * source.height);
  // Preserve the review mask's coverage values in page coordinates.
  for (let y = 0; y < rect.h; y++)
    mask.set(
      protectedMask.subarray(y * rect.w, (y + 1) * rect.w),
      (rect.y + y) * source.width + rect.x,
    );
  return mask;
}

async function prepareRegionInpaintingContext(
  input: RegionArtworkInput,
): Promise<MangaPage> {
  // A cached eraser can finish without ever reporting a download or GPU wait.
  if (input.request.textReviewSessionId) input.onGpuWait?.(undefined);
  // OCR uses the tight selection. Local inpainting needs the surrounding page
  // so its existing context windows are not clipped to that tiny OCR image.
  const original = await loadImageForRegionCrop(
    input.source.imagePath,
    input.decode,
    input.signal,
  );
  const size = original.getSize();
  if (size.width !== input.source.width || size.height !== input.source.height)
    throw new Error("원본 페이지와 인페인팅 문맥의 크기가 다릅니다.");
  const directory = join(input.directory, "region-context");
  await mkdir(directory, { recursive: true });
  const imagePath = join(directory, `source-${randomUUID()}.png`);
  await writeFile(imagePath, original.toPNG(), { signal: input.signal });
  const page = {
    ...input.crop,
    ...size,
    imagePath,
    inpaintedImagePath: undefined,
    inpaintMaskPath: undefined,
    maskProvenance: undefined,
    blocks: mapRegionBlocksToPageBlocks(
      input.analyzed.blocks,
      input.source,
      input.rect,
    ),
  };
  return input.request.ideogramLettering ? withRegionSoundFrames(page) : page;
}

function assertRegionPatchFits(
  background: PNG,
  original: PNG,
  patch: PNG,
  rect: PixelRect,
): void {
  if (
    original.width !== patch.width ||
    original.height !== patch.height ||
    patch.width !== rect.w ||
    patch.height !== rect.h
  )
    throw new Error("원문 제거 이미지의 크기가 선택 영역과 다릅니다.");
  if (
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.w > background.width ||
    rect.y + rect.h > background.height
  )
    throw new Error("선택 영역이 페이지 밖입니다.");
}

export function mergeRegionArtwork(
  background: PNG,
  original: PNG,
  patch: PNG,
  rect: PixelRect,
  protectedMask?: Uint8Array,
): void {
  assertRegionPatchFits(background, original, patch, rect);
  for (let y = 0; y < rect.h; y++) {
    for (let x = 0; x < rect.w; x++) {
      if (protectedMask?.[y * rect.w + x]) continue;
      const source = (y * rect.w + x) * 4;
      if (
        original.data
          .subarray(source, source + 4)
          .equals(patch.data.subarray(source, source + 4))
      )
        continue;
      const target = ((y + rect.y) * background.width + x + rect.x) * 4;
      patch.data.copy(background.data, target, source, source + 4);
    }
  }
}

async function eraseRegionWithConfiguredEngine(
  page: MangaPage,
  decodeFallback: ImageDecodeFallback,
  signal: AbortSignal,
  dependencies: typeof productionDependencies,
  onGpuWait?: ErasureProgressReporter,
  protectedMask?: Uint8Array,
) {
  const appPaths = dependencies.getAppPaths();
  const settings = await dependencies.getAppSettings(appPaths);
  const inpainting = settings.inpainting ?? {};
  const model = inpainting.model ?? DEFAULT_INPAINTING_MODEL;
  const onProgress = erasureRuntimeProgress(model, signal, onGpuWait);
  const runner = usesRegionInpainting(model)
    ? dependencies.createBubbleLayoutRunner({
        onAssetProgress: onProgress,
        ...(usesTypographyInpainting(model) && { prepareQwenContext: true }),
        ...bubbleLayoutJobOptions(settings, appPaths.dataRoot, decodeFallback),
      })
    : undefined;
  let lease:
    | Awaited<ReturnType<typeof dependencies.acquireInpaintingEngine>>
    | undefined;
  try {
    await runner?.preparePages?.([page], signal);
    lease = await dependencies.acquireInpaintingEngine({
      appPaths,
      model,
      fluxBackend: inpainting.fluxBackend,
      fluxMode: inpainting.fluxMode,
      ideogramQ4LowMemory: inpainting.ideogramQ4LowMemory,
      koharuBackend: inpainting.koharuBackend,
      computeGpuIndex: settings.hardware?.computeGpuIndex,
      allowUnsafeLowMemoryFlux: inpainting.allowUnsafeLowMemoryFlux ?? false,
      signal,
      onProgress,
    });
    return await erasePreparedRegion(
      page,
      decodeFallback,
      signal,
      lease,
      runner,
      protectedMask,
    );
  } finally {
    try {
      await lease?.release();
    } finally {
      await runner?.dispose?.();
    }
  }
}

function assertRegionBlocksErased(
  page: MangaPage,
  erasedIds: readonly string[] | undefined,
): void {
  const erased = new Set(erasedIds);
  if (page.blocks.some((block) => !erased.has(block.id)))
    throw new Error("일부 원문을 지우지 못했습니다.");
}

async function erasePreparedRegion(
  page: MangaPage,
  decodeFallback: ImageDecodeFallback,
  signal: AbortSignal,
  lease: Awaited<ReturnType<typeof acquireInpaintingEngine>>,
  runner: ReturnType<typeof createProductionBubbleLayoutRunner> | undefined,
  protectedMask?: Uint8Array,
) {
  const blockIds = page.blocks.map((block) => block.id);
  const prepared =
    usesRegionInpainting(lease.engine.model) && runner
      ? await runBubbleLayoutMaskPrepass({
          model: lease.engine.model,
          page,
          blockIds,
          signal,
          config: { policy: "balanced", overwriteManual: false },
          runner,
        })
      : undefined;
  const {
    page: maskPage = page,
    restoreLayout,
    ...maskOptions
  } = prepared ?? {};
  const result = await inpaintPatternPage(maskPage, {
    ...maskOptions,
    ...(protectedMask && { protectedMask }),
    blockIds,
    signal,
    decodeFallback,
    inpaintingEngine: lease.engine,
    preserveExistingInpainting: true,
  });
  assertRegionBlocksErased(page, result.erasedBlockIds);
  return restoreLayout
    ? applyInpaintingLayoutStates(result.page, restoreLayout)
    : result.page;
}
