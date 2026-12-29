import {
  DEFAULT_INPAINTING_MODEL,
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { normalizeTranslationCompletionReferences } from "../translationCompletionReferences";
import { getAppPaths } from "../appPaths";
import { inpaintPatternPage } from "../inpainting";
import { withPatternMaskBatch } from "../inpainting/patternMaskWorker";
import {
  acquireInpaintingEngine,
  erasureRuntimeProgress,
  type ErasureProgressReporter,
  type InpaintingEngineLease,
} from "../inpainting/inpaintingEnginePool";
import { resolveEligiblePatternBlocks } from "../inpainting/patternBlockEligibility";
import { openChapter, updatePagesAfterInpainting } from "../library";
import { getAppSettings } from "../settingsStore";
import type { ImageDecodeFallback } from "../regionCrop";
import { throwIfAborted } from "../pipeline/failure";
import { createProductionBubbleLayoutRunner } from "../bubbleLayout/bubbleLayoutFacade";
import { applyInpaintingLayoutStates } from "../inpainting/inpaintingLayoutState";
import {
  bubbleLayoutJobOptions,
  runBubbleLayoutMaskPrepass,
} from "./bubbleLayoutJob";

export type TargetedSoundEffectInpaintingResult = {
  changedPageIds: string[];
  warnings: string[];
};

export type SoundEffectInpaintingDependencies = {
  getAppPaths: typeof getAppPaths;
  getAppSettings: typeof getAppSettings;
  acquireEngine: typeof acquireInpaintingEngine;
  openChapter: typeof openChapter;
  inpaintPage: typeof inpaintPatternPage;
  updatePages: typeof updatePagesAfterInpainting;
  createBubbleLayoutRunner: typeof createProductionBubbleLayoutRunner;
};

const productionDependencies: SoundEffectInpaintingDependencies = {
  getAppPaths,
  getAppSettings,
  acquireEngine: acquireInpaintingEngine,
  openChapter,
  inpaintPage: inpaintPatternPage,
  updatePages: updatePagesAfterInpainting,
  createBubbleLayoutRunner: createProductionBubbleLayoutRunner,
};

type PreparedEraser = {
  lease: InpaintingEngineLease;
  runner?: ReturnType<typeof createProductionBubbleLayoutRunner>;
};

type PageInpaintingOutcome = {
  page?: MangaPage;
  erasedBlockIds?: string[];
  warnings: string[];
};

/**
 * Inpaint only block ids created by the just-finished SFX translation. Explicit
 * block selection bypasses their automatic-inpainting exclusion without ever
 * making older dialogue blocks eligible.
 */
export async function inpaintCreatedSoundEffectBlocks(
  chapterId: string,
  createdBlocksByPage: readonly { pageId: string; blockIds: string[] }[],
  decodeFallback: ImageDecodeFallback,
  signal: AbortSignal,
  dependencies: SoundEffectInpaintingDependencies = productionDependencies,
  onGpuWait?: ErasureProgressReporter,
): Promise<TargetedSoundEffectInpaintingResult> {
  if (createdBlocksByPage.length === 0) {
    return { changedPageIds: [], warnings: [] };
  }
  const chapter = await openForErasure(chapterId, dependencies, signal);
  if ("warning" in chapter)
    return { changedPageIds: [], warnings: [chapter.warning] };
  const targetIds = new Set(createdBlocksByPage.map((target) => target.pageId));
  const prepared = await prepareInpaintingEngine(
    dependencies,
    signal,
    decodeFallback,
    chapter.value.pages.filter((page) => targetIds.has(page.id)),
    onGpuWait,
  );
  if ("warning" in prepared) {
    return { changedPageIds: [], warnings: [prepared.warning] };
  }
  try {
    const pages = new Map(chapter.value.pages.map((page) => [page.id, page]));
    const outcomes: PageInpaintingOutcome[] = [];
    await withPatternMaskBatch(async () => {
      for (const target of createdBlocksByPage) {
        throwIfAborted(signal);
        outcomes.push(
          await inpaintPageTarget({
            decodeFallback,
            dependencies,
            engineLease: prepared.lease,
            page: pages.get(target.pageId),
            runner: prepared.runner,
            signal,
            target,
          }),
        );
      }
    });
    return await persistInpaintedPages(
      chapterId,
      outcomes,
      dependencies,
      signal,
    );
  } finally {
    await releaseInpaintingEngine(prepared);
  }
}

/** Image lettering owns the revision-checked save and the recovery checkpoint. */
export async function inpaintReviewedSoundEffectPage(
  page: MangaPage,
  blockIds: string[],
  decodeFallback: ImageDecodeFallback,
  signal: AbortSignal,
  options: { protectedMask?: Uint8Array; onGpuWait?: ErasureProgressReporter },
  dependencies: SoundEffectInpaintingDependencies = productionDependencies,
): Promise<PageInpaintingOutcome> {
  const session = await openReviewedSoundEffectInpainting(
    [page],
    decodeFallback,
    signal,
    options.onGpuWait,
    dependencies,
  );
  try {
    return await session.inpaint(
      page,
      blockIds,
      decodeFallback,
      signal,
      options,
    );
  } finally {
    await session.release();
  }
}

/** Prepare layout once, before loading the eraser. Only the current page owns
 * a bitmap and protection mask. The review job checkpoints it before advancing. */
export async function openReviewedSoundEffectInpainting(
  pages: readonly MangaPage[],
  decodeFallback: ImageDecodeFallback,
  signal: AbortSignal,
  onGpuWait?: ErasureProgressReporter,
  dependencies: SoundEffectInpaintingDependencies = productionDependencies,
) {
  throwIfAborted(signal);
  let report = onGpuWait;
  const prepared = await prepareInpaintingEngine(
    dependencies,
    signal,
    decodeFallback,
    pages,
    (...event) => report?.(...event),
  );
  let closing: Promise<void> | undefined;
  const inpaint: typeof inpaintReviewedSoundEffectPage = async (
    page,
    blockIds,
    decode,
    pageSignal,
    options,
  ) => {
    throwIfAborted(signal);
    throwIfAborted(pageSignal);
    if (closing) throw new Error("종료한 효과음 원문 제거 작업입니다.");
    if ("warning" in prepared) return { warnings: [prepared.warning] };
    report = options.onGpuWait ?? onGpuWait;
    return inpaintPageTarget({
      decodeFallback: decode,
      dependencies,
      engineLease: prepared.lease,
      page,
      protectedMask: options.protectedMask,
      runner: prepared.runner,
      signal: pageSignal,
      target: { pageId: page.id, blockIds },
    });
  };
  return {
    inpaint,
    release: () =>
      (closing ??=
        "warning" in prepared
          ? Promise.resolve()
          : releaseInpaintingEngine(prepared)),
  };
}

async function releaseInpaintingEngine(
  prepared: PreparedEraser,
): Promise<void> {
  try {
    await prepared.lease.release();
  } finally {
    await prepared.runner?.dispose?.();
  }
}

async function prepareInpaintingEngine(
  dependencies: SoundEffectInpaintingDependencies,
  signal: AbortSignal,
  decodeFallback: ImageDecodeFallback,
  pages: readonly MangaPage[],
  onGpuWait?: ErasureProgressReporter,
): Promise<PreparedEraser | { warning: string }> {
  let runner: ReturnType<typeof createProductionBubbleLayoutRunner> | undefined;
  try {
    const paths = dependencies.getAppPaths();
    const settings = await dependencies.getAppSettings(paths);
    const inpainting = settings.inpainting ?? {};
    const model = inpainting.model ?? DEFAULT_INPAINTING_MODEL;
    const onProgress = erasureRuntimeProgress(model, signal, onGpuWait);
    if (usesRegionInpainting(model)) {
      runner = dependencies.createBubbleLayoutRunner({
        onAssetProgress: onProgress,
        ...(usesTypographyInpainting(model) && { prepareQwenContext: true }),
        ...bubbleLayoutJobOptions(settings, paths.dataRoot, decodeFallback),
      });
      await runner.preparePages?.(pages, signal);
    }
    const lease = await dependencies.acquireEngine({
      appPaths: paths,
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
    return { lease, runner };
  } catch (error) {
    await runner?.dispose?.();
    throwIfAborted(signal);
    return {
      warning: `효과음 번역은 저장했습니다. 원문 지우기를 준비하지 못했습니다. ${messageOf(error)}`,
    };
  }
}

async function openForErasure(
  chapterId: string,
  dependencies: SoundEffectInpaintingDependencies,
  signal: AbortSignal,
): Promise<
  { value: Awaited<ReturnType<typeof openChapter>> } | { warning: string }
> {
  try {
    return { value: await dependencies.openChapter(chapterId) };
  } catch (error) {
    throwIfAborted(signal);
    return {
      warning: `효과음 번역은 저장했습니다. 원문을 지울 화를 열지 못했습니다. ${messageOf(error)}`,
    };
  }
}

type PageInpaintingInput = {
  decodeFallback: ImageDecodeFallback;
  dependencies: SoundEffectInpaintingDependencies;
  engineLease: InpaintingEngineLease;
  page: MangaPage | undefined;
  protectedMask?: Uint8Array;
  runner?: ReturnType<typeof createProductionBubbleLayoutRunner>;
  signal: AbortSignal;
  target: { pageId: string; blockIds: string[] };
};

async function inpaintPageTarget({
  decodeFallback,
  dependencies,
  engineLease,
  page,
  protectedMask,
  runner,
  signal,
  target,
}: PageInpaintingInput): Promise<PageInpaintingOutcome> {
  if (!page)
    return {
      warnings: [`${target.pageId}: 원문을 지울 페이지를 찾지 못했습니다.`],
    };
  const existingIds = new Set(page.blocks.map((block) => block.id));
  const requestedIds = [...new Set(target.blockIds)];
  const selectedIds = requestedIds.filter((id) => existingIds.has(id));
  const warnings = requestedIds
    .filter((blockId) => !existingIds.has(blockId))
    .map(
      (blockId) =>
        `${page.name}: 효과음 ${blockId}의 번역문을 찾지 못해 원문을 남겼습니다.`,
    );
  if (selectedIds.length === 0) return { warnings };
  try {
    const prepared = runner
      ? await runBubbleLayoutMaskPrepass({
          model: engineLease.engine.model,
          blockIds: selectedIds,
          config: { policy: "balanced", overwriteManual: false },
          page,
          runner,
          signal,
        })
      : undefined;
    const {
      page: maskPage = page,
      restoreLayout,
      ...maskOptions
    } = prepared ?? {};
    const result = await dependencies.inpaintPage(maskPage, {
      ...maskOptions,
      ...(protectedMask && { protectedMask }),
      blockIds: selectedIds,
      signal,
      decodeFallback,
      inpaintingEngine: engineLease.engine,
      preserveExistingInpainting: true,
    });
    const erased = new Set(result.erasedBlockIds ?? []);
    warnings.push(
      ...buildIncompleteInpaintingWarnings(page, selectedIds, erased),
    );
    if (erased.size === 0) return { warnings };
    return {
      erasedBlockIds: [...erased],
      page: mergeTargetedInpaintingCompletion(
        restoreLayout
          ? applyInpaintingLayoutStates(result.page, restoreLayout)
          : result.page,
        erased,
      ),
      warnings,
    };
  } catch (error) {
    throwIfAborted(signal);
    warnings.push(
      `${page.name}: 효과음 원문을 지우지 못했습니다. 번역문은 유지했습니다. ${messageOf(error)}`,
    );
    return { warnings };
  }
}

function mergeTargetedInpaintingCompletion(
  page: MangaPage,
  erased: ReadonlySet<string>,
): MangaPage {
  const current = normalizeTranslationCompletionReferences(
    page.translationCompletion,
    page.blocks,
  );
  if (!current) return page;
  const erasedBlockIds = [
    ...new Set([...(current.erasedBlockIds ?? []), ...erased]),
  ];
  const erasedSet = new Set(erasedBlockIds);
  const allEligibleErased = resolveEligiblePatternBlocks(page).every((block) =>
    erasedSet.has(block.id),
  );
  return {
    ...page,
    translationCompletion: {
      workflow: current.workflow,
      status: allEligibleErased ? "completed" : "pending",
      ...(erasedBlockIds.length > 0 ? { erasedBlockIds } : {}),
    },
  };
}

function buildIncompleteInpaintingWarnings(
  page: MangaPage,
  selectedIds: readonly string[],
  erased: ReadonlySet<string>,
): string[] {
  return selectedIds
    .filter((blockId) => !erased.has(blockId))
    .map(
      (blockId) =>
        `${page.name}: 효과음 ${blockId}의 원문을 지우지 못했습니다. 번역문은 유지했습니다.`,
    );
}

async function persistInpaintedPages(
  chapterId: string,
  outcomes: readonly PageInpaintingOutcome[],
  dependencies: SoundEffectInpaintingDependencies,
  signal: AbortSignal,
): Promise<TargetedSoundEffectInpaintingResult> {
  const warnings = outcomes.flatMap((outcome) => outcome.warnings);
  const changed = outcomes.flatMap((outcome) =>
    outcome.page ? [outcome.page] : [],
  );
  if (changed.length === 0) return { changedPageIds: [], warnings };
  try {
    await dependencies.updatePages(chapterId, changed);
    return { changedPageIds: changed.map((page) => page.id), warnings };
  } catch (error) {
    throwIfAborted(signal);
    warnings.push(
      `효과음 원문을 지운 이미지를 저장하지 못했습니다. 번역문은 유지했습니다. ${messageOf(error)}`,
    );
    return { changedPageIds: [], warnings };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
