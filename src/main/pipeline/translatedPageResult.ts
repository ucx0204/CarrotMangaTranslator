import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type { StoredReadingDirection } from "../../shared/blockReadingOrder";
import { isJapaneseLanguageCode } from "../../shared/translationLanguages";
import { isRegionOcrPipeline } from "../../shared/ocrEngines";
import { detectedBlockOrder } from "./detectedBlockOrder";
import type { TranslationOptions } from "../appSettings";
import {
  createAutomaticFontPageCoordinatorV2,
  orderAutomaticFontMatchingPageItemIndexes,
  type AutomaticFontPageCoordinatorV2,
} from "./automaticFontMatchingV2PageCoordinator";
import { tMain } from "./localization";
import {
  buildOverlayBlockId,
  buildPageWarnings,
  overlayItemToBlock,
} from "./overlayItems";
import type {
  FontMatchingPageInferenceResult,
  VerifiedAutomaticFontPixelInferenceV2,
} from "./fontMatchingPagePixelInferenceTypes";
import { resolveVerifiedPixelInferenceForBlockId } from "./automaticFontMatchingV2RuntimeGate";
import type {
  CompletedPageBuildResult,
  OverlayItem,
  PageContextPayload,
} from "./types";
import type { SourceFontSizeEstimate } from "./sourceFontSizeGeometryTypes";

/** Only project the request. Cached OCR and retries share the original candidates. */
export function applyPageReadingOrder(
  options: TranslationOptions,
  page: MangaPage,
  order?: number[],
  direction?: StoredReadingDirection,
) {
  if (!isJapanesePageDetection(options)) return;
  if (options.keepBlocksMode) {
    // Existing IDs also identify speaker hints, annotations and retries. Do
    // not permute the synthetic OCR array before it is normalized.
    options.keptCandidateOrder = explicitCandidateOrder(page);
    return;
  }
  const result = options.ocrBboxResult;
  if (
    !order ||
    !result?.hints ||
    direction === "ltr" ||
    page.blocks.length ||
    page.blockOrder?.length ||
    options.strictRefineMode
  )
    return;
  const hints = orderedLockedHints(result.hints, order);
  if (!hints) return;
  options.ocrBboxResult = { ...result, hints };
  options.ocrBboxHints = hints;
  options.panelOrder = order;
}

function isJapanesePageDetection(options: TranslationOptions) {
  return (
    isRegionOcrPipeline(options.ocrPipeline) &&
    isJapaneseLanguageCode(options.sourceLanguage) &&
    !options.regionCropMode &&
    !options.soundEffectTranslationMode &&
    options.ocrInputKind !== "known-block-crop"
  );
}

function explicitCandidateOrder(page: MangaPage) {
  if (!page.blockOrder?.length) return;
  const ids = new Map(page.blocks.map((block, index) => [block.id, index + 1]));
  // A workflow can translate a subset. Ignore non-targets, never infer a
  // missing or duplicated target from the position of a different block.
  const order = page.blockOrder.flatMap((id) => ids.get(id) ?? []);
  if (
    order.length === page.blocks.length &&
    new Set(order).size === page.blocks.length &&
    order.some((id, index) => id !== index + 1)
  )
    return order;
}

function orderedLockedHints(hints: unknown[], order: number[]) {
  if (
    !order.length ||
    hints.length !== order.length ||
    new Set(order).size !== order.length
  )
    return;
  const byId = new Map<number, unknown>();
  for (const raw of hints) {
    const hint = raw as Record<string, unknown> | null;
    // Runtime normalization only retains a supplied numeric ID for a
    // confirmed review partition. Never let this permutation renumber it.
    if (
      hint?.geometryLocked !== true ||
      hint.reviewStatus !== "confirmed" ||
      hint.reviewOrder !== 1 ||
      typeof hint.id !== "number" ||
      hint.reviewFragmentId !== `B${String(hint.id).padStart(4, "0")}`
    )
      return;
    byId.set(hint.id, raw);
  }
  if (order.every((id) => byId.has(id))) return order.map((id) => byId.get(id));
}

export function buildTranslatedPageResult({
  jobId,
  page,
  pageOptions,
  items,
  soundDroppedCount,
  validationDroppedCount,
  validationReasons,
  omittedCandidateIds,
  remappedCount,
  contextWarnings,
  pageContext,
  fontMatchingPageInference,
  fontMatchingChapterCoordinator,
  sourceFontSizeEstimates,
}: {
  jobId: string;
  page: MangaPage;
  pageOptions: TranslationOptions;
  items: OverlayItem[];
  soundDroppedCount: number;
  validationDroppedCount: number;
  validationReasons: Record<string, number>;
  omittedCandidateIds?: number[];
  remappedCount?: number;
  contextWarnings: string[];
  pageContext?: PageContextPayload;
  fontMatchingPageInference?: FontMatchingPageInferenceResult;
  fontMatchingChapterCoordinator?: AutomaticFontPageCoordinatorV2;
  sourceFontSizeEstimates?: readonly (SourceFontSizeEstimate | undefined)[];
}): CompletedPageBuildResult {
  const blocks = buildTranslatedOverlayBlocks({
    fontMatchingPageInference,
    fontMatchingChapterCoordinator,
    items,
    jobId,
    page,
    pageOptions,
    sourceFontSizeEstimates,
  });
  const blockOrder = detectedBlockOrder(
    page,
    items,
    blocks,
    pageOptions.panelOrder,
    "rows",
  );
  return {
    kind: "completed",
    page: {
      ...page,
      blocks,
      ...(blockOrder ? { blockOrder } : {}),
      analysisStatus: "completed",
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    },
    warnings: [...buildPageWarnings(page.name, items), ...contextWarnings],
    detail: buildPageResultDetail(
      items.length,
      validationDroppedCount,
      soundDroppedCount,
      validationReasons,
      omittedCandidateIds ?? [],
      remappedCount ?? 0,
    ),
    pageContext,
  };
}

/**
 * Shared final block-construction boundary for ordinary translation and
 * dedicated SFX translation. Font inference keys and persisted block IDs must
 * be derived from the same job id or verified pixel evidence will abstain.
 */
export function buildTranslatedOverlayBlocks({
  fontMatchingPageInference,
  fontMatchingChapterCoordinator,
  items,
  jobId,
  page,
  pageOptions,
  sourceFontSizeEstimates,
}: {
  fontMatchingPageInference?: FontMatchingPageInferenceResult;
  fontMatchingChapterCoordinator?: AutomaticFontPageCoordinatorV2;
  items: readonly OverlayItem[];
  jobId: string;
  page: MangaPage;
  pageOptions: TranslationOptions;
  sourceFontSizeEstimates?: readonly (SourceFontSizeEstimate | undefined)[];
}): TranslationBlock[] {
  const pixelInferences = collectPagePixelInferences({
    candidates: pageOptions.fontMatchingCandidates ?? [],
    enabled: pageOptions.autoFontMatching,
    fontMatchingPageInference,
    itemCount: items.length,
    jobId,
    page,
  });
  const pageCoordinator = resolvePageFontCoordinator(
    pageOptions.autoFontMatching,
    fontMatchingChapterCoordinator,
    items,
    pixelInferences,
  );
  const processingOrder = pageOptions.autoFontMatching
    ? orderAutomaticFontMatchingPageItemIndexes(items, pixelInferences)
    : items.map((_item, index) => index);
  return buildTranslatedBlocks({
    fontMatchingPageInference,
    items,
    jobId,
    page,
    pageCoordinator,
    pageOptions,
    pixelInferences,
    processingOrder,
    sourceFontSizeEstimates,
  });
}

function buildTranslatedBlocks({
  fontMatchingPageInference,
  items,
  jobId,
  page,
  pageCoordinator,
  pageOptions,
  pixelInferences,
  processingOrder,
  sourceFontSizeEstimates,
}: {
  fontMatchingPageInference?: FontMatchingPageInferenceResult;
  items: readonly OverlayItem[];
  jobId: string;
  page: MangaPage;
  pageCoordinator?: AutomaticFontPageCoordinatorV2;
  pageOptions: TranslationOptions;
  pixelInferences: readonly (
    VerifiedAutomaticFontPixelInferenceV2 | undefined
  )[];
  processingOrder: readonly number[];
  sourceFontSizeEstimates?: readonly (SourceFontSizeEstimate | undefined)[];
}): TranslationBlock[] {
  const blocks = new Array<TranslationBlock>(items.length);
  for (const itemIndex of processingOrder) {
    blocks[itemIndex] = overlayItemToBlock(
      items[itemIndex],
      page,
      itemIndex,
      jobId,
      pageOptions.blockFormatDefaults,
      {
        enabled: pageOptions.naturalTextLayout,
        locale: pageOptions.targetLanguage,
      },
      {
        enabled: pageOptions.autoFontMatching,
        targetLanguage: pageOptions.targetLanguage,
        workId: pageOptions.fontMatchingWorkId,
        chapterId: pageOptions.fontMatchingChapterId,
        profile: pageOptions.fontMatchingProfile,
        candidates: pageOptions.fontMatchingCandidates,
        runtimeArtifactStatus: fontMatchingPageInference?.runtimeArtifactStatus,
        pixelInference: pixelInferences[itemIndex],
        ...(pageCoordinator ? { pageCoordinator } : {}),
      },
      {
        aiFontSizeMatching:
          pageOptions.aiFontSizeMatching ?? pageOptions.fontSizeAutoFit ?? true,
        sourceFontSize: sourceFontSizeEstimates?.[itemIndex],
      },
    );
  }
  return blocks;
}

function collectPagePixelInferences({
  candidates,
  enabled,
  fontMatchingPageInference,
  itemCount,
  jobId,
  page,
}: {
  candidates: NonNullable<TranslationOptions["fontMatchingCandidates"]>;
  enabled?: boolean;
  fontMatchingPageInference?: FontMatchingPageInferenceResult;
  itemCount: number;
  jobId: string;
  page: MangaPage;
}): Array<VerifiedAutomaticFontPixelInferenceV2 | undefined> {
  if (!enabled) return [];
  return Array.from({ length: itemCount }, (_unused, index) => {
    const blockId = buildOverlayBlockId(page.id, jobId, index);
    return (
      resolveVerifiedPixelInferenceForBlockId({
        blockId,
        candidates,
        inference:
          fontMatchingPageInference?.pixelInferenceByBlockId.get(blockId),
        page,
        status: fontMatchingPageInference?.runtimeArtifactStatus,
      }) ?? undefined
    );
  });
}

function resolvePageFontCoordinator(
  enabled: boolean | undefined,
  chapterCoordinator: AutomaticFontPageCoordinatorV2 | undefined,
  items: readonly OverlayItem[],
  pixelInferences: readonly (
    VerifiedAutomaticFontPixelInferenceV2 | undefined
  )[],
): AutomaticFontPageCoordinatorV2 | undefined {
  if (!enabled) return undefined;
  return createAutomaticFontPageCoordinatorV2({
    ...(chapterCoordinator ? { chapterCoordinator } : {}),
    items,
    pixelInferences,
  });
}

function buildPageResultDetail(
  blockCount: number,
  validationDroppedCount: number,
  soundDroppedCount: number,
  validationReasons: Record<string, number>,
  omittedCandidateIds: number[],
  remappedCount: number,
): string {
  const details = [tMain("units.blocks", { count: blockCount })];
  if (remappedCount > 0) {
    details.push(
      tMain("translation.result.remappedId", { count: remappedCount }),
    );
  }
  if (validationDroppedCount > 0) {
    details.push(
      tMain("translation.result.noiseDropped", {
        count: validationDroppedCount,
        reasons: formatValidationReasons(validationReasons),
      }),
    );
  }
  if (soundDroppedCount > 0) {
    details.push(
      tMain("translation.result.soundDropped", { count: soundDroppedCount }),
    );
  }
  if (omittedCandidateIds.length > 0) {
    details.push(
      tMain("translation.result.modelOmitted", {
        count: omittedCandidateIds.length,
      }),
    );
  }
  return details.join(", ");
}

function formatValidationReasons(reasons: Record<string, number>): string {
  const entries = Object.entries(reasons).filter(([, count]) => count > 0);
  return entries.length
    ? entries.map(([reason, count]) => `${reason}:${count}`).join("/")
    : "unknown";
}
