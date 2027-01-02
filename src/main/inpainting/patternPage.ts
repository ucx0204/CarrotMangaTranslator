import { takeEraseSource } from "./erasePageSource";
import {
  editPendingReadings,
  finishPatternChanges,
} from "./patternPageChanges";
import {
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import { readFile } from "node:fs/promises";
import type { MangaPage } from "../../shared/libraryTypes";
import { removeArtifactAfterFailure } from "../artifactCleanup";
import { restoreHiddenPixels } from "../imageRedactionPixels";
import { loadPageImage, writeInpaintedPage } from "./imageIO";
import {
  resolveEligiblePatternBlocks,
  shouldUseOriginalPatternImage,
} from "./patternBlockEligibility";
import * as runner from "./patternEngineRunner";
import type { PatternMaskContext } from "./patternPageMask";
import { preparePatternPageMask, takePatternBitmap } from "./patternMaskWorker";
import { pasteMeasuredPaper } from "./patternMaskContext";
import {
  attachRequiredPatternSourceDiagnostics,
  cleanupStrictDiagnosticOutput,
} from "./patternPageSourceDiagnostics";
import type {
  PatternWorkingBitmap,
  ImageDecodeFallback,
  PatternPageInpaintingResult,
  PatternPageInpaintingOptions,
} from "./inpaintingTypes";
import {
  createPatternBitmapBaseline,
  type PatternBitmapBaseline,
} from "./sourceGlyphEvidenceReceipt";
import {
  persistActualInpaintMask,
  loadMaskArtifact,
  buildMaskFromBitmapDifference,
} from "./inpaintMaskArtifact";

export async function inpaintPatternPage(
  page: MangaPage,
  options: PatternPageInpaintingOptions = {},
): Promise<PatternPageInpaintingResult> {
  const patternBlockIds = resolvePatternBlockIds(page, options);
  if (patternBlockIds.length === 0) return { page, blocksErased: 0 };
  const working = await loadPatternWorkingBitmap(page, options);
  return editPendingReadings(
    page,
    patternBlockIds,
    options,
    working,
    (ids, edit) => editPatternBitmap(page, ids, edit, working),
  );
}

async function editPatternBitmap(
  page: MangaPage,
  patternBlockIds: string[],
  options: PatternPageInpaintingOptions,
  working: PatternWorkingBitmap,
): Promise<PatternPageInpaintingResult> {
  const size = { width: working.width, height: working.height };
  assertProtectionDimensions(page, size, options.protectedMask);
  // Mask planning only reads the scan. Reuse its private copy for editing.
  const maskContext = await planPageMasks(page, working.bitmap, size, options);
  if (maskContext.blocksErased === 0) return { page, blocksErased: 0 };
  const bitmap = takePatternBitmap(maskContext, working.bitmap);
  await runner.runPatternInpaintingEngine({
    ...options,
    ...size,
    sourceImagePath: page.imagePath,
    inputImagePath: working.assetPath,
    toneReference: { source: working.bitmap, page },
    bitmap,
    engine: options.inpaintingEngine,
    maskContext,
  });
  const edit = { page, options, working, runner, loadMaskArtifact };
  await pasteMeasuredPaper(maskContext, bitmap, size.width, {
    ...edit,
    loadPageImage,
  });
  restoreHiddenPixels(working.bitmap, bitmap, options.protectedMask);
  const changes = finishPatternChanges({
    assetPath: working.assetPath,
    page,
    options,
    source: working.bitmap,
    bitmap,
    maskContext,
    ...size,
  });
  const declined = declinedReplacement(page, options, patternBlockIds, changes);
  if (declined) return declined;
  const diagnostics = {
    afterBitmap: bitmap,
    maskContext,
    options,
    page,
    patternBlockIds,
    working,
  };
  if (changes.erasedBlockIds.length === 0) {
    const unchangedResult: PatternPageInpaintingResult = {
      page,
      blocksErased: 0,
      blocksIncomplete: changes.incompleteBlockIds.length,
      ...changes,
    };
    if (options.sourceEvidenceMode !== "required") return unchangedResult;
    return attachRequiredSourceDiagnostics(unchangedResult, diagnostics);
  }
  if (options.protectedMask || options.inpaintingEngine?.model === "codex")
    maskContext.pageMask = buildMaskFromBitmapDifference(
      working.bitmap,
      bitmap,
      size.width,
      size.height,
    );
  const { completedResult, output } = await persistPatternResult({
    bitmap,
    changes,
    maskContext,
    options,
    page,
    size,
  });
  if (options.sourceEvidenceMode !== "required") return completedResult;
  return attachRequiredSourceDiagnostics(completedResult, {
    ...diagnostics,
    output,
  });
}

// A target with no usable mask can be absent from both result lists.
export function confirmedPatternTargets(
  targets: readonly string[],
  result: Pick<
    PatternPageInpaintingResult,
    "erasedBlockIds" | "incompleteBlockIds"
  >,
) {
  const erased = new Set(result.erasedBlockIds);
  for (const id of result.incompleteBlockIds ?? []) erased.delete(id);
  return { erased, missing: targets.filter((id) => !erased.has(id)) };
}

function declinedReplacement(
  page: MangaPage,
  options: PatternPageInpaintingOptions,
  blockIds: string[],
  changes: ReturnType<typeof finishPatternChanges>,
): PatternPageInpaintingResult | undefined {
  if (!options.requireCompleteOutput) return;
  const { missing } = confirmedPatternTargets(
    options.blockIds ?? blockIds,
    changes,
  );
  if (missing.length)
    return {
      page,
      blocksErased: 0,
      blocksIncomplete: missing.length,
      incompleteBlockIds: missing,
    };
}

function assertProtectionDimensions(
  page: MangaPage,
  size: { width: number; height: number },
  mask?: Uint8Array,
) {
  if (!mask) return;
  if (
    size.width !== page.width ||
    size.height !== page.height ||
    mask.length !== size.width * size.height
  )
    throw new Error("제외 영역의 크기가 현재 페이지와 다릅니다.");
}

async function persistPatternResult(input: {
  bitmap: Buffer;
  changes: ReturnType<typeof finishPatternChanges>;
  maskContext: PatternMaskContext;
  options: PatternPageInpaintingOptions;
  page: MangaPage;
  size: { height: number; width: number };
}) {
  const { bitmap, changes, maskContext, options, page, size } = input;
  const output = await writePatternInpaintedImage(page, bitmap, size);
  let persistedMask: Awaited<ReturnType<typeof persistActualInpaintMask>>;
  try {
    persistedMask = await persistActualInpaintMask({
      page,
      mask: maskContext.pageMask,
      ...size,
      suffix: "pattern",
      decodeFallback: options.decodeFallback,
    });
  } catch (error) {
    return removeArtifactAfterFailure(output.path, error);
  }
  return {
    output,
    completedResult: {
      blocksErased: changes.erasedBlockIds.length,
      blocksIncomplete: changes.incompleteBlockIds.length,
      ...changes,
      page: {
        ...page,
        inpaintedImagePath: output.path,
        inpaintMaskPath: persistedMask.path,
        maskProvenance: persistedMask.provenance,
        updatedAt: new Date().toISOString(),
      },
    } satisfies PatternPageInpaintingResult,
  };
}

function resolvePatternBlockIds(
  page: MangaPage,
  options: PatternPageInpaintingOptions,
): string[] {
  return resolveEligiblePatternBlocks(
    page,
    options.blockId,
    options.excludedBlockIds,
    options.blockIds,
  ).map((block) => block.id);
}

function planPageMasks(
  page: MangaPage,
  bitmap: Buffer,
  size: { height: number; width: number },
  options: PatternPageInpaintingOptions,
): Promise<PatternMaskContext> {
  const model = options.inpaintingEngine?.model;
  const conditionOnTypography = usesTypographyInpainting(model);
  const { workflowDialogueRunId } = options;
  return preparePatternPageMask({
    returnPage: true,
    blockId: options.blockId,
    blockIds: options.blockIds,
    ...(workflowDialogueRunId && { workflowDialogueRunId }),
    ...(options.workflowPrintRebuild &&
      !options.protectedMask && { workflowPrintRebuild: true }),
    workflowPrintBlockIds: options.workflowPrintBlockIds,
    page,
    bitmap,
    ...(options.protectedMask && { hasProtectedMask: true }),
    collectSourceGlyphEvidence: false,
    conditionOnTypography,
    measureIdeogramOutline: conditionOnTypography && model !== "qwen-image-2.1",
    measureQwenBrush: model === "qwen-image-2.1",
    ...size,
    mode:
      model === "codex"
        ? "codex-region"
        : usesRegionInpainting(model) || options.typographySegmentation
          ? "flux-region"
          : "glyph",
    bubbleLayoutConstraintBlockIds: options.bubbleLayoutConstraintBlockIds,
    excludedBlockIds: options.excludedBlockIds,
    sharedInpaintGroupIdsByBlock: options.sharedInpaintGroupIdsByBlock,
    typographySegmentation: options.typographySegmentation,
    sourceEraseConstraintsByBlock: options.sourceEraseConstraintsByBlock,
    signal: options.signal,
  });
}

async function loadPatternWorkingBitmap(
  page: MangaPage,
  options: PatternPageInpaintingOptions,
): Promise<PatternWorkingBitmap> {
  const { decodeFallback, preserveExistingInpainting } = options;
  const beforePath =
    preserveExistingInpainting !== true && shouldUseOriginalPatternImage(page)
      ? page.imagePath
      : (page.inpaintedImagePath ?? page.imagePath);
  if (options.sourceEvidenceMode === "required") {
    const strictBaseline = await loadPatternBitmapBaseline(
      page,
      beforePath,
      decodeFallback,
    );
    return { ...strictBaseline, strictBaseline };
  }
  const prepared = await takeEraseSource(
    page,
    beforePath,
    options.typographySegmentation,
  );
  if (prepared) return prepared;
  const image = await loadPageImage(beforePath, decodeFallback);
  const { width, height } = image.getSize();
  if (!width || !height) {
    throw new Error(`페이지 이미지를 읽지 못했습니다: ${page.name}`);
  }
  const bitmap = image.toBitmap();
  if (bitmap.length < width * height * 4) {
    throw new Error(`페이지 이미지 비트맵을 만들지 못했습니다: ${page.name}`);
  }
  return { assetPath: beforePath, bitmap, height, width };
}

async function loadPatternBitmapBaseline(
  page: MangaPage,
  assetPath: string,
  decodeFallback: ImageDecodeFallback | undefined,
): Promise<PatternBitmapBaseline> {
  const assetBytesBeforeDecode = await tryReadFile(assetPath);
  const image = await loadPageImage(assetPath, decodeFallback);
  const assetBytesAfterDecode = await tryReadFile(assetPath);
  if (
    assetBytesBeforeDecode &&
    assetBytesAfterDecode &&
    !assetBytesBeforeDecode.equals(assetBytesAfterDecode)
  ) {
    throw new Error(`이미지 파일이 디코딩 중 변경되었습니다: ${page.name}`);
  }
  const size = image.getSize();
  if (!size.width || !size.height) {
    throw new Error(`페이지 이미지를 읽지 못했습니다: ${page.name}`);
  }
  const bitmap = image.toBitmap();
  if (bitmap.length < size.width * size.height * 4) {
    throw new Error(`페이지 이미지 비트맵을 만들지 못했습니다: ${page.name}`);
  }
  return createPatternBitmapBaseline({
    assetPath,
    assetBytes: assetBytesAfterDecode ?? assetBytesBeforeDecode,
    bitmap,
    height: size.height,
    width: size.width,
  });
}

type PatternInpaintedOutput = { bytes: Buffer; path: string };

async function attachRequiredSourceDiagnostics(
  result: PatternPageInpaintingResult,
  context: {
    afterBitmap: Buffer;
    maskContext: PatternMaskContext;
    options: PatternPageInpaintingOptions;
    output?: PatternInpaintedOutput;
    page: MangaPage;
    patternBlockIds: readonly string[];
    working: PatternWorkingBitmap;
  },
): Promise<PatternPageInpaintingResult> {
  try {
    return await attachRequiredPatternSourceDiagnostics(result, {
      afterBitmap: context.afterBitmap,
      before: context.working.strictBaseline,
      engine: context.options.inpaintingEngine,
      loadImmutableSource: async () => {
        if (
          context.working.assetPath === context.page.imagePath &&
          context.working.strictBaseline
        ) {
          return context.working.strictBaseline;
        }
        return loadPatternBitmapBaseline(
          context.page,
          context.page.imagePath,
          context.options.decodeFallback,
        );
      },
      maskContext: context.maskContext,
      output: context.output,
      page: context.page,
      patternBlockIds: context.patternBlockIds,
      required: true,
    });
  } catch (error) {
    if (!context.output) throw error;
    return cleanupStrictDiagnosticOutput(context.output.path, error);
  }
}

async function writePatternInpaintedImage(
  page: MangaPage,
  bitmap: Buffer,
  size: { width: number; height: number },
): Promise<PatternInpaintedOutput> {
  return writeInpaintedPage(
    page.imagePath,
    "pattern",
    bitmap,
    size,
    () => `인페인팅 결과 이미지를 만들지 못했습니다: ${page.name}`,
  );
}

async function tryReadFile(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    )
      return null;
    throw error;
  }
}
