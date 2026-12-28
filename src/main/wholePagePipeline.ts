/* eslint-disable max-lines -- pipeline cancellation boundaries and endpoint ownership stay co-located for auditability */
import { withImageRedactionReview } from "./jobs/imageRedactionReview";
import { registerImageRedactionCrop } from "./imageRedactionContext";
import type { MangaPage } from "../shared/libraryTypes";
import type { JobFailureGuidance } from "../shared/jobTypes";
import { tMain } from "./i18n";
import {
  startAnalysisEndpointSession,
  type AnalysisEndpointSession,
} from "./pipeline/endpointSession";
import { throwIfAborted } from "./pipeline/failure";
import {
  buildPageIndexById,
  buildPipelinePages,
  completePrepassNoTextPages,
  filterPagesByOcrText,
} from "./pipeline/pageFiltering";
import { formatGemmaVramMode } from "./pipeline/options";
import { prepareChapterFontPages } from "./pipeline/storedChapterFontPages";
import { prepareAnalysisRun } from "./pipeline/prepareAnalysisRun";
import { prepareFontMatchingRuntimeForRun } from "./pipeline/fontMatchingRuntimeAssets";
import { emitFinalizing } from "./pipeline/progressEvents";
import {
  preparePageWithRetries,
  saveFailedPage,
} from "./pipeline/translatePageWithRetries";
import type { OcrBboxResult, PipelineOptions } from "./pipeline/types";
import { createWarningCollector } from "./pipeline/warningCollector";
import {
  persistPageContextAfterSuccess,
  type PageContextPersistenceDependencies,
} from "./pipeline/pageContextPersistence";
import { preparePageOcrHints } from "./pipeline/pageOcrPreparation";
import {
  createDefaultWholePagePipelineDependencies as createDependencies,
  type WholePagePipelineDependencies,
} from "./pipeline/wholePagePipelinePorts";
import { configureWholePageOutputOptions } from "./pipeline/wholePageOutputOptions";
import { createAutomaticFontChapterCoordinatorV2 } from "./pipeline/automaticFontMatchingV2PageCoordinator";
import { completePreparedPageTranslationAttempt } from "./pipeline/pageTranslationAttempt";
import {
  projectPreparedPageForContext,
  type PreparedPageBuildResult,
} from "./pipeline/pageResultBuilder";
import { logPipelineWarning } from "./pipeline/pipelineLogger";
import {
  createPageProcessingTimingCollector,
  measureSharedProcessingStage,
  type PageProcessingTimingCollector,
} from "./pipeline/pageProcessingTiming";
import {
  approvePreparedTranslationCheckpoint,
  requireTranslationEndpoint,
  resolveReusableTranslationCheckpoints,
  restoreTranslationCheckpointForRun,
} from "./pipeline/wholePageCheckpointFlow";
import { hydrateFontContinuityBeforePage } from "./pipeline/wholePageFontContinuity";
import {
  editTranslatedPageWithCodex,
  CodexImageEditError,
} from "./codexImageEditing";
import { createCodexProgressReporter } from "./pipeline/codexTypesettingProgress";
import {
  refreshWholePageInput,
  acquireKeepBlockInputs,
  completeHandedOffNoTextPage,
} from "./pipeline/wholePageInputHandoff";

export type WholePagePipelineResult = {
  pages: MangaPage[];
  warnings: string[];
  /** Only checkpoint validation failures whose failed-page save finished. */
  pageLocalFailureIds?: string[];
  failureGuidance?: JobFailureGuidance;
  imageEditingError?: string;
};

export async function runWholePagePipeline(
  options: PipelineOptions,
  injectedDependencies?: WholePagePipelineDependencies,
): Promise<WholePagePipelineResult> {
  if (options.pages.length === 0) return { pages: [], warnings: [] };
  if (options.codexTypesetting && !options.regionContext)
    throw new Error("전체 Codex 위임은 지원하지 않습니다.");
  const ownsDependencies = injectedDependencies === undefined;
  const dependencies = injectedDependencies ?? createDependencies();
  const run = async () => {
    await registerRegionCrops(options);
    throwIfAborted(options.signal);
    const result = await runWholePagePipelineWithDependencies(
      options,
      dependencies,
      !ownsDependencies,
    );
    if (!options.codexTypesetting) return result;
    const reportImageProgress = createCodexProgressReporter(
      options.jobId,
      1,
      options.emit,
    );
    try {
      const pages: MangaPage[] = [];
      for (const page of result.pages)
        pages.push(
          await (dependencies.editImages ?? editTranslatedPageWithCodex)({
            page,
            directory: options.runPaths.runDir,
            signal: options.signal,
            eraseOriginal: options.codexTypesetting.eraseOriginal === true,
            output: options.codexTypesetting.regionOutput ?? "text",
            invertColors: options.codexTypesetting.invertColors,
            decode: options.decodeImage ?? (async () => null),
            progress: (update) => reportImageProgress({ ...update, page: 1 }),
            confirmReading: options.confirmRegionReading,
            regionContext:
              options.regionContext ?? options.regionContexts?.get(page.id),
          }),
        );
      return { ...result, pages };
    } catch (error) {
      options.signal.throwIfAborted();
      return regionImageFailure(result, !!options.confirmRegionReading, error);
    }
  };
  try {
    return ownsDependencies
      ? await withImageRedactionReview(
          {
            jobId: options.jobId,
            kind: "gemma-analysis",
            pages: options.regionContext
              ? [options.regionContext.sourcePage]
              : options.pages,
            signal: options.signal,
            emit: options.emit,
            imageEdit: Boolean(options.codexTypesetting),
          },
          run,
        )
      : await run();
  } finally {
    if (ownsDependencies)
      await dependencies.fontMatching.pageInference?.dispose?.();
  }
}

function regionImageFailure(
  result: WholePagePipelineResult,
  requiresReview: boolean,
  error: unknown,
): WholePagePipelineResult {
  // Only a partial image result carries the confirmed blocks. The original
  // pipeline pages still contain the unreviewed translation.
  if (requiresReview && !(error instanceof CodexImageEditError)) throw error;
  const message = error instanceof Error ? error.message : String(error);
  return {
    ...result,
    pages: error instanceof CodexImageEditError ? [error.page] : result.pages,
    imageEditingError: message,
    warnings: [...result.warnings, message],
  };
}

async function registerRegionCrops(options: PipelineOptions) {
  if (!options.regionContext && !options.regionContexts) return;
  for (const page of options.pages) {
    const region =
      options.regionContexts?.get(page.id) ?? options.regionContext;
    if (region)
      await registerImageRedactionCrop(
        page.imagePath,
        region.sourcePage.imagePath,
        region.cropRect,
      );
  }
}
// eslint-disable-next-line max-lines-per-function -- major await-boundary abort checks stay with the pipeline transaction
async function runWholePagePipelineWithDependencies(
  options: PipelineOptions,
  dependencies: WholePagePipelineDependencies,
  injectedDependencies: boolean,
): Promise<WholePagePipelineResult> {
  options = await acquireKeepBlockInputs(options);
  const aiFontSizeMatching = resolveAiFontSizeMatching(options);
  const {
    onCleanupReady,
    onPagePrepared,
    onPageComplete,
    onPagesComplete,
    onPageFailed,
    pages,
    runPaths,
    signal,
    skipOcrPrepass = false,
    blockMode,
    workContext,
    regionContext,
    regionContexts,
    writeStoryMemory = true,
    collectPageContext = false,
    cumulativeContextDetail = "detailed",
    naturalTextLayout = false,
    autoFontMatching = false,
    canonicalPageIndexById,
    fontContinuityPages,
  } = options;
  const timing =
    options.timing ??
    createPageProcessingTimingCollector(
      options.jobId,
      pages.map((page) => page.id),
    );
  throwIfAborted(signal);
  const { ocrHintsByPageId, reusableCheckpoints, run } =
    await prepareWholePageRun(
      options,
      dependencies,
      injectedDependencies,
      timing,
    );
  throwIfAborted(signal);
  await measureSharedProcessingStage(timing, "preparing", () =>
    configureWholePageOutputOptions({
      autoFontMatching,
      chapterId: workContext?.chapterId,
      dependencies,
      naturalTextLayout,
      aiFontSizeMatching,
      run,
      workId: workContext?.workId,
    }),
  );
  throwIfAborted(signal);
  const warningCollector = createPipelineWarnings(signal);

  const modelPages = pages.filter((page) => !reusableCheckpoints.has(page.id));
  const filtered = filterPagesByOcrText(modelPages, ocrHintsByPageId, {
    allowNoTextSkip: !options.acquirePage && !collectPageContext,
    ocrPipeline: run.baseOptions.ocrPipeline,
  });
  filtered.pageIndexById = buildPageIndexById(pages);
  throwIfAborted(signal);
  const timedPrepassNoTextPages = filtered.prepassNoTextPages.map((entry) => ({
    ...entry,
    page: timing.applyTranslationTiming(entry.page),
  }));
  for (const entry of timedPrepassNoTextPages) {
    filtered.completedPagesById.set(entry.page.id, entry.page);
  }
  const approvedPrepassPageIds = await completePrepassNoTextPages({
    context: run.progressContext,
    onPageComplete,
    onPagesComplete,
    prepassNoTextPages: timedPrepassNoTextPages,
  });
  throwIfAborted(signal);
  await persistPrepassPageContexts({
    approvedPrepassPageIds,
    canonicalPageIndexById,
    dependencies,
    filtered,
    ocrHintsByPageId,
    warningCollector,
    workContext,
    writeStoryMemory,
    signal,
  });
  throwIfAborted(signal);

  return completeWholePageRun({
    pageLocalFailureIds: new Set<string>(),
    acquirePage: options.acquirePage,
    onPageSettled: options.onPageSettled,
    decodeImage: options.decodeImage,
    blockMode,
    canonicalPageIndexById,
    collectPageContext,
    cumulativeContextDetail,
    filtered,
    ocrHintsByPageId,
    onCleanupReady,
    onPagePrepared,
    onPageComplete,
    onPageFailed,
    pages,
    regionContext,
    regionContexts,
    run,
    runPaths,
    signal,
    skipOcrPrepass,
    warningCollector,
    workContext,
    writeStoryMemory,
    dependencies,
    timing,
    reusableCheckpoints,
    fontContinuityPages,
  });
}

function resolveAiFontSizeMatching(options: PipelineOptions): boolean {
  return options.aiFontSizeMatching ?? options.fontSizeAutoFit ?? true;
}

async function persistPrepassPageContexts({
  approvedPrepassPageIds,
  canonicalPageIndexById,
  dependencies,
  filtered,
  ocrHintsByPageId,
  warningCollector,
  workContext,
  writeStoryMemory,
  signal,
}: {
  approvedPrepassPageIds: ReadonlySet<string>;
  canonicalPageIndexById?: PipelineOptions["canonicalPageIndexById"];
  dependencies: WholePagePipelineDependencies;
  filtered: ReturnType<typeof filterPagesByOcrText>;
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  warningCollector: ReturnType<typeof createWarningCollector>;
  workContext?: PipelineOptions["workContext"];
  writeStoryMemory: boolean;
  signal: AbortSignal;
}): Promise<void> {
  if (!writeStoryMemory || !workContext) return;
  for (const entry of filtered.prepassNoTextPages) {
    throwIfAborted(signal);
    if (!approvedPrepassPageIds.has(entry.page.id)) continue;
    await persistPageContextAfterSuccess(
      {
        page: entry.page,
        pageIndex:
          canonicalPageIndexById?.get(entry.page.id) ?? entry.pageIndex,
        ocrResult: ocrHintsByPageId.get(entry.page.id),
        collectPageContext: false,
        warningCollector,
        workContext,
      },
      pageContextDependencies(dependencies),
    );
    throwIfAborted(signal);
  }
}

type CompleteWholePageRunOptions = Pick<
  PipelineOptions,
  | "acquirePage"
  | "onPageSettled"
  | "decodeImage"
  | "blockMode"
  | "canonicalPageIndexById"
  | "collectPageContext"
  | "cumulativeContextDetail"
  | "onCleanupReady"
  | "onPagePrepared"
  | "onPageComplete"
  | "onPageFailed"
  | "pages"
  | "regionContext"
  | "regionContexts"
  | "runPaths"
  | "signal"
  | "workContext"
  | "writeStoryMemory"
> & {
  pageLocalFailureIds: Set<string>;
  filtered: ReturnType<typeof filterPagesByOcrText>;
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
  skipOcrPrepass: boolean;
  warningCollector: ReturnType<typeof createWarningCollector>;
  dependencies: WholePagePipelineDependencies;
  timing: PageProcessingTimingCollector;
  reusableCheckpoints: NonNullable<PipelineOptions["translationCheckpoints"]>;
  fontContinuityPages?: readonly MangaPage[];
};

async function completeWholePageRun(
  options: CompleteWholePageRunOptions,
): Promise<WholePagePipelineResult> {
  const {
    filtered,
    pages,
    reusableCheckpoints,
    run,
    signal,
    warningCollector,
  } = options;
  throwIfAborted(signal);
  if (
    filtered.pagesToTranslate.length === 0 &&
    reusableCheckpoints.size === 0
  ) {
    emitPagesReadyWithoutModel(run.progressContext, pages.length);
    return buildPipelineResult(
      pages,
      filtered,
      warningCollector,
      options.pageLocalFailureIds,
    );
  }
  const preparedPages = await preparePagesWithinEndpointSession(options);
  throwIfAborted(signal);
  const sourceStyleFor = await prepareChapterFontPages(
    options.dependencies.fontMatching.chapter,
    preparedPages.entries.map(({ prepared }) => prepared),
    pages,
    options.fontContinuityPages,
    run.baseOptions,
    signal,
  );
  const chapterPages =
    sourceStyleFor && preparedPages.fontMatchingChapterCoordinator
      ? {
          ...preparedPages,
          fontMatchingChapterCoordinator: {
            ...preparedPages.fontMatchingChapterCoordinator,
            sourceStyleFor,
            snapshotPageContinuity: () => [],
          },
        }
      : preparedPages;
  await finalizeTranslatedPages({
    preparedPages: chapterPages,
    filtered,
    ocrHintsByPageId: options.ocrHintsByPageId,
    onPageComplete: options.onPageComplete,
    onPageSettled: options.onPageSettled,
    run,
    signal,
    warningCollector,
    workContext: options.workContext,
    writeStoryMemory: options.writeStoryMemory ?? true,
    collectPageContext: options.collectPageContext ?? false,
    cumulativeContextDetail: options.cumulativeContextDetail ?? "detailed",
    dependencies: options.dependencies,
    timing: options.timing,
    fontContinuityPages: options.fontContinuityPages,
  });
  emitFinalizing(
    run.progressContext,
    tMain("translation.progress.pagesReady", { count: pages.length }),
  );
  return buildPipelineResult(
    pages,
    filtered,
    warningCollector,
    options.pageLocalFailureIds,
  );
}

async function preparePagesWithinEndpointSession(
  options: CompleteWholePageRunOptions,
): Promise<PreparedChapterPages> {
  let endpoint =
    !options.acquirePage && options.filtered.pagesToTranslate.length > 0
      ? await measureSharedProcessingStage(options.timing, "preparing", () =>
          startWholePageEndpoint({
            onCleanupReady: options.onCleanupReady,
            run: options.run,
          }),
        )
      : undefined;
  if (!endpoint) {
    emitPagesReadyWithoutModel(
      options.run.progressContext,
      options.pages.length,
    );
  }
  try {
    return await prepareTranslatedPages({
      ...options,
      endpoint,
      ensureEndpoint: async () =>
        (endpoint ??= await startWholePageEndpoint({
          onCleanupReady: options.onCleanupReady,
          run: options.run,
        })),
      beforePageOcr: async () => {
        await endpoint?.disposeEndpointSession();
        endpoint = undefined;
      },
      writeStoryMemory: options.writeStoryMemory ?? true,
      collectPageContext: options.collectPageContext ?? false,
      cumulativeContextDetail: options.cumulativeContextDetail ?? "detailed",
    });
  } finally {
    await endpoint?.disposeEndpointSession();
  }
}

function emitPagesReadyWithoutModel(
  context: Parameters<typeof emitFinalizing>[0],
  count: number,
): void {
  const message = tMain("translation.progress.pagesReady", { count });
  emitFinalizing(context, message);
}

function createPipelineWarnings(signal: AbortSignal) {
  const collector = createWarningCollector();
  throwIfAborted(signal);
  return collector;
}

function buildPipelineResult(
  pages: MangaPage[],
  filtered: ReturnType<typeof filterPagesByOcrText>,
  warningCollector: ReturnType<typeof createWarningCollector>,
  pageLocalFailureIds: ReadonlySet<string>,
): WholePagePipelineResult {
  const completedPages = buildPipelinePages(pages, filtered.completedPagesById);
  const failureGuidance = warningCollector.resolveTerminalFailureGuidance();
  return {
    pages: completedPages,
    warnings: warningCollector.warnings,
    ...(pageLocalFailureIds.size
      ? { pageLocalFailureIds: [...pageLocalFailureIds] }
      : {}),
    ...(failureGuidance ? { failureGuidance } : {}),
  };
}

async function prepareWholePageRun(
  options: PipelineOptions,
  dependencies: WholePagePipelineDependencies,
  injected: boolean,
  timing: PageProcessingTimingCollector,
): Promise<{
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  reusableCheckpoints: NonNullable<PipelineOptions["translationCheckpoints"]>;
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
}> {
  // Download the externalized font matching runtime bundle (excluded from the
  // installer; see electron-builder.config.cjs `font-matching/**` filter) into
  // the writable data-root cache before configureWholePageOutputOptions (the
  // first loadCandidates call). No-op for injected deps (tests) and when auto
  // font matching is off; non-abort failures degrade fail-closed.
  await measureSharedProcessingStage(timing, "preparing", () =>
    prepareFontMatchingRuntimeForRun(options, dependencies.paths, injected),
  );
  throwIfAborted(options.signal);
  const {
    blockMode,
    decodeImage,
    emit,
    jobId,
    pages,
    regionContext,
    regionContexts,
    runPaths,
    signal,
    skipOcrPrepass = false,
  } = options;
  const run = await measureSharedProcessingStage(timing, "preparing", () =>
    prepareAnalysisRun({
      jobId,
      emit,
      pages,
      runPaths,
      runtime: dependencies.runtime,
      signal,
      skipOcrPrepass,
      dependencies,
    }),
  );
  throwIfAborted(signal);
  const reusableCheckpoints = await resolveReusableTranslationCheckpoints(
    pages,
    options.translationCheckpoints,
    run.baseOptions,
    blockMode,
    (message, details) => dependencies.diagnostics.warn(message, details),
    options,
  );
  const modelPages = pages.filter((page) => !reusableCheckpoints.has(page.id));
  const ocrHintsByPageId = options.preparedOcrHints
    ? new Map(options.preparedOcrHints)
    : await measureSharedProcessingStage(timing, "ocr", () =>
        preparePageOcrHints({
          jobId,
          pages: modelPages,
          run,
          runPaths,
          signal,
          skipOcrPrepass,
          blockMode,
          decodeImage,
          regionContext,
          regionContexts,
          diagnostics: dependencies.diagnostics,
        }),
      );
  throwIfAborted(signal);
  return { ocrHintsByPageId, reusableCheckpoints, run };
}

async function startWholePageEndpoint({
  onCleanupReady,
  run,
}: {
  onCleanupReady?: PipelineOptions["onCleanupReady"];
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
}): Promise<AnalysisEndpointSession> {
  return startAnalysisEndpointSession({
    baseOptions: run.baseOptions,
    apiSelected: run.apiSelected,
    codexSelected: run.codexSelected,
    formatGemmaVramMode,
    localModelSelected: run.localModelSelected,
    modelCached: run.modelCached,
    onCleanupReady,
    progressContext: run.progressContext,
    runtime: run.runtime,
  });
}

type PreparedChapterPage = Readonly<{
  page: MangaPage;
  pageIndex: number;
  progressPageIndex: number;
  prepared: PreparedPageBuildResult;
}>;

type PreparedChapterPages = Readonly<{
  entries: readonly PreparedChapterPage[];
  fontMatchingChapterCoordinator?: ReturnType<
    typeof createAutomaticFontChapterCoordinatorV2
  >;
}>;

const previewPageContextDependencies: PageContextPersistenceDependencies = {
  repository: {
    saveChapterStoryMemory: (memory) => Promise.resolve(memory),
    saveWorkStyleGuide: (guide) => Promise.resolve(guide),
  },
  logger: { warn: logPipelineWarning },
};

type PrepareTranslatedPagesOptions = {
  pageLocalFailureIds: Set<string>;
  acquirePage?: PipelineOptions["acquirePage"];
  onPageSettled?: PipelineOptions["onPageSettled"];
  onPageComplete?: PipelineOptions["onPageComplete"];
  decodeImage?: PipelineOptions["decodeImage"];
  ensureEndpoint?: () => Promise<AnalysisEndpointSession>;
  beforePageOcr?: () => Promise<void>;
  endpoint?: AnalysisEndpointSession;
  filtered: ReturnType<typeof filterPagesByOcrText>;
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  onPageFailed?: PipelineOptions["onPageFailed"];
  onPagePrepared?: PipelineOptions["onPagePrepared"];
  pages: MangaPage[];
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
  runPaths: PipelineOptions["runPaths"];
  signal: AbortSignal;
  skipOcrPrepass: boolean;
  blockMode?: PipelineOptions["blockMode"];
  warningCollector: ReturnType<typeof createWarningCollector>;
  workContext?: PipelineOptions["workContext"];
  regionContext?: PipelineOptions["regionContext"];
  regionContexts?: PipelineOptions["regionContexts"];
  writeStoryMemory: boolean;
  collectPageContext: boolean;
  cumulativeContextDetail: NonNullable<
    PipelineOptions["cumulativeContextDetail"]
  >;
  canonicalPageIndexById?: PipelineOptions["canonicalPageIndexById"];
  dependencies: WholePagePipelineDependencies;
  timing: PageProcessingTimingCollector;
  reusableCheckpoints: NonNullable<PipelineOptions["translationCheckpoints"]>;
};

async function prepareTranslatedPages(
  options: PrepareTranslatedPagesOptions,
): Promise<PreparedChapterPages> {
  const checkpoints = new Map(options.reusableCheckpoints);
  options = { ...options, reusableCheckpoints: checkpoints };
  const fontMatchingChapterCoordinator = options.run.baseOptions
    .autoFontMatching
    ? createAutomaticFontChapterCoordinatorV2()
    : undefined;
  const rollingWorkContext = createRollingWorkContext(options);
  const rollingWarningCollector = createWarningCollector();
  const entries: PreparedChapterPage[] = [];
  const modelPageIds = new Set(
    options.filtered.pagesToTranslate.map((page) => page.id),
  );
  for (const [inputIndex, original] of options.pages.entries()) {
    const page = await handOffTranslationInput(
      original,
      inputIndex,
      options,
      checkpoints,
      modelPageIds,
    );
    if (!page) continue;
    const entry = await prepareTranslatedPageEntry(
      page,
      modelPageIds,
      rollingWorkContext,
      options,
    );
    if (!entry) {
      if (
        options.filtered.completedPagesById.get(page.id)?.analysisStatus ===
        "failed"
      ) {
        options.pageLocalFailureIds.add(page.id);
      }
      options.onPageSettled?.(page.id, true);
      continue;
    }
    if (
      !options.reusableCheckpoints.has(page.id) &&
      !(await approveTranslatedPageEntry(entry, options))
    ) {
      options.onPageSettled?.(page.id, true);
      continue;
    }
    entries.push(entry);
    await persistPreparedPageContext(
      entry,
      rollingWorkContext,
      rollingWarningCollector,
      options,
    );
  }
  return { entries, fontMatchingChapterCoordinator };
}

function createRollingWorkContext(options: PrepareTranslatedPagesOptions) {
  if (!options.workContext) return undefined;
  // Never deep-copy raster data or text layout metadata into a model request.
  const { dialoguePages, ...saved } = options.workContext;
  const context: NonNullable<PipelineOptions["workContext"]> =
    structuredClone(saved);
  if (!options.writeStoryMemory) return context;
  const pages = dialoguePages?.slice() ?? [];
  options.pages.forEach((page, index) => {
    pages[options.canonicalPageIndexById?.get(page.id) ?? index] = null;
  });
  context.dialoguePages = pages;
  return context;
}

async function approveTranslatedPageEntry(
  entry: PreparedChapterPage,
  options: PrepareTranslatedPagesOptions,
): Promise<boolean> {
  return approvePreparedTranslationCheckpoint({
    blockMode: options.blockMode,
    onPagePrepared: options.onPagePrepared,
    page: entry.page,
    prepared: entry.prepared,
    run: options.run,
    timing: options.timing,
    signal: options.signal,
    onValidationFailed: async (error) => {
      await saveFailedPage({
        completedPagesById: options.filtered.completedPagesById,
        context: options.run.progressContext,
        maxAttempts: 1,
        onPageFailed: options.onPageFailed,
        page: entry.page,
        pageIndex: entry.pageIndex,
        progressPageIndex: entry.progressPageIndex,
        result: {
          lastError: error,
          lastErrorMessage: error.message,
          lastPageOptions:
            entry.prepared.kind === "translated"
              ? entry.prepared.pageOptions
              : null,
        },
        runPaths: options.runPaths,
        warningCollector: options.warningCollector,
        diagnostics: options.dependencies.diagnostics,
      });
      options.pageLocalFailureIds.add(entry.page.id);
    },
  });
}

async function handOffTranslationInput(
  original: MangaPage,
  inputIndex: number,
  options: PrepareTranslatedPagesOptions,
  checkpoints: Parameters<typeof refreshWholePageInput>[1],
  modelPageIds: Set<string>,
): Promise<MangaPage | undefined> {
  const page = await refreshWholePageInput(original, checkpoints, options);
  options.pages[inputIndex] = page;
  if (options.acquirePage && !checkpoints.has(page.id)) {
    const noTextPage = await completeHandedOffNoTextPage(
      page,
      options.canonicalPageIndexById?.get(page.id) ?? inputIndex,
      options,
    );
    if (noTextPage) {
      options.filtered.completedPagesById.set(page.id, noTextPage);
      return undefined;
    }
    modelPageIds.add(page.id);
    options.endpoint = await options.ensureEndpoint?.();
  }
  return page;
}

async function prepareTranslatedPageEntry(
  page: MangaPage,
  modelPageIds: ReadonlySet<string>,
  rollingWorkContext: PipelineOptions["workContext"],
  options: PrepareTranslatedPagesOptions,
): Promise<PreparedChapterPage | undefined> {
  const checkpoint = options.reusableCheckpoints.get(page.id);
  if (!checkpoint && !modelPageIds.has(page.id)) return undefined;
  const progressPageIndex = options.filtered.pageIndexById.get(page.id) ?? 0;
  const pageIndex =
    options.canonicalPageIndexById?.get(page.id) ?? progressPageIndex;
  throwIfAborted(options.signal);
  const regionContext =
    options.regionContexts?.get(page.id) ?? options.regionContext;
  const prepared = checkpoint
    ? restoreTranslationCheckpointForRun({
        blockMode: options.blockMode,
        checkpoint,
        collectPageContext: options.collectPageContext,
        cumulativeContextDetail: options.cumulativeContextDetail,
        ocrHintsByPageId: options.ocrHintsByPageId,
        page,
        pageIndex,
        progressPageIndex,
        regionContext,
        run: options.run,
        signal: options.signal,
        timing: options.timing,
        workContext: rollingWorkContext,
      })
    : await prepareModelPage({
        ...options,
        regionContext,
        page,
        pageIndex,
        progressPageIndex,
        workContext: rollingWorkContext,
      });
  return prepared
    ? { page, pageIndex, progressPageIndex, prepared }
    : undefined;
}

async function persistPreparedPageContext(
  entry: PreparedChapterPage,
  workContext: PipelineOptions["workContext"],
  warningCollector: ReturnType<typeof createWarningCollector>,
  options: PrepareTranslatedPagesOptions,
): Promise<void> {
  if (!options.writeStoryMemory || !workContext) return;
  const page = projectPreparedPageForContext(entry.prepared);
  if (workContext.dialoguePages)
    workContext.dialoguePages[entry.pageIndex] = page;
  await persistPageContextAfterSuccess(
    {
      page,
      pageIndex: entry.pageIndex,
      pageContext:
        entry.prepared.kind === "ready"
          ? entry.prepared.result.pageContext
          : entry.prepared.pageContext,
      ocrResult: options.ocrHintsByPageId.get(entry.page.id),
      collectPageContext: options.collectPageContext,
      cumulativeContextDetail: options.cumulativeContextDetail,
      warningCollector,
      workContext,
    },
    previewPageContextDependencies,
  );
}

async function prepareModelPage({
  blockMode,
  collectPageContext,
  cumulativeContextDetail,
  dependencies,
  endpoint,
  filtered,
  ocrHintsByPageId,
  onPageFailed,
  page,
  pageIndex,
  progressPageIndex,
  regionContext,
  run,
  runPaths,
  signal,
  skipOcrPrepass,
  timing,
  warningCollector,
  workContext,
}: {
  blockMode?: PipelineOptions["blockMode"];
  collectPageContext: boolean;
  cumulativeContextDetail: NonNullable<
    PipelineOptions["cumulativeContextDetail"]
  >;
  dependencies: WholePagePipelineDependencies;
  endpoint?: AnalysisEndpointSession;
  filtered: ReturnType<typeof filterPagesByOcrText>;
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  onPageFailed?: PipelineOptions["onPageFailed"];
  page: MangaPage;
  pageIndex: number;
  progressPageIndex: number;
  regionContext?: PipelineOptions["regionContext"];
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
  runPaths: PipelineOptions["runPaths"];
  signal: AbortSignal;
  skipOcrPrepass: boolean;
  timing: PageProcessingTimingCollector;
  warningCollector: ReturnType<typeof createWarningCollector>;
  workContext?: PipelineOptions["workContext"];
}): Promise<PreparedPageBuildResult | null> {
  return preparePageWithRetries({
    baseOptions: run.baseOptions,
    completedPagesById: filtered.completedPagesById,
    context: run.progressContext,
    maxAttempts: requireTranslationEndpoint(endpoint).maxAttempts,
    ocrHintsByPageId,
    onPageFailed,
    page,
    pageIndex,
    progressPageIndex,
    runPaths,
    runtime: run.runtime,
    server: requireTranslationEndpoint(endpoint).server,
    signal,
    skipOcrPrepass,
    blockMode,
    warningCollector,
    workContext,
    regionContext,
    collectPageContext,
    cumulativeContextDetail,
    diagnostics: dependencies.diagnostics,
    timing,
  });
}

type FinalizeTranslatedPagesOptions = {
  onPageSettled?: PipelineOptions["onPageSettled"];
  preparedPages: PreparedChapterPages;
  filtered: ReturnType<typeof filterPagesByOcrText>;
  ocrHintsByPageId: Map<string, OcrBboxResult>;
  onPageComplete?: PipelineOptions["onPageComplete"];
  run: Awaited<ReturnType<typeof prepareAnalysisRun>>;
  signal: AbortSignal;
  warningCollector: ReturnType<typeof createWarningCollector>;
  workContext?: PipelineOptions["workContext"];
  writeStoryMemory: boolean;
  collectPageContext: boolean;
  cumulativeContextDetail: NonNullable<
    PipelineOptions["cumulativeContextDetail"]
  >;
  dependencies: WholePagePipelineDependencies;
  timing: PageProcessingTimingCollector;
  fontContinuityPages?: readonly MangaPage[];
};

async function finalizeTranslatedPages({
  onPageSettled,
  preparedPages,
  filtered,
  ocrHintsByPageId,
  onPageComplete,
  run,
  signal,
  warningCollector,
  workContext,
  writeStoryMemory,
  collectPageContext,
  cumulativeContextDetail,
  dependencies,
  timing,
  fontContinuityPages,
}: FinalizeTranslatedPagesOptions): Promise<void> {
  const selectedPageIds = new Set(
    preparedPages.entries.map((entry) => entry.page.id),
  );
  let continuityCursor = 0;
  for (const entry of preparedPages.entries) {
    throwIfAborted(signal);
    continuityCursor = await hydrateFontContinuityBeforePage({
      coordinator: preparedPages.fontMatchingChapterCoordinator,
      pages: fontContinuityPages,
      beforePageId: entry.page.id,
      startIndex: continuityCursor,
      selectedPageIds,
      candidates: run.baseOptions.fontMatchingCandidates,
      pageInference: dependencies.fontMatching.pageInference,
      targetLanguage: run.baseOptions.targetLanguage,
      signal,
      dependencies,
    });
    const completed = await completePreparedPageTranslationAttempt({
      context: run.progressContext,
      onPageComplete,
      page: entry.page,
      pageIndex: entry.progressPageIndex,
      prepared: entry.prepared,
      warningCollector,
      fontMatchingPageInference: dependencies.fontMatching.pageInference,
      fontMatchingChapterCoordinator:
        preparedPages.fontMatchingChapterCoordinator,
      timing,
    });
    filtered.completedPagesById.set(entry.page.id, completed.page);
    if (writeStoryMemory && completed.approved) {
      await persistPageContextAfterSuccess(
        {
          page: completed.page,
          pageIndex: entry.pageIndex,
          pageContext: completed.pageContext,
          ocrResult: ocrHintsByPageId.get(entry.page.id),
          collectPageContext,
          cumulativeContextDetail,
          warningCollector,
          workContext,
        },
        pageContextDependencies(dependencies),
      );
    }
    onPageSettled?.(entry.page.id, !completed.approved);
  }
}

function pageContextDependencies(
  dependencies: WholePagePipelineDependencies,
): PageContextPersistenceDependencies {
  const { pageContext: repository, diagnostics } = dependencies;
  return { repository, logger: { warn: diagnostics.warn } };
}
