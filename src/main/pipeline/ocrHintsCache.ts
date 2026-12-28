import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TranslationOptions } from "../appSettings";
import type { ChapterRunPaths } from "../library";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  isJapaneseLanguageCode,
  normalizeSourceLanguageCode,
} from "../../shared/translationLanguages";
import { DEFAULT_SOURCE_LANGUAGE } from "../../shared/translationLanguageDefaults";
import { isRegionOcrPipeline } from "../../shared/ocrEngines";
import { verticalStripRevision } from "../../shared/verticalStrip";
import {
  buildOcrCacheConfiguration,
  matchesOcrCacheConfiguration,
} from "./ocrHintsCacheConfiguration";
import type { OcrBboxResult } from "./types";

// Schema 11 binds cache entries to the selected OCR pipeline and persists the
// separate effect-review candidates. Schema 9 already has current axis-v4 OCR
// metadata, so legacy caches can still upgrade without rerunning OCR.
const OCR_HINT_CACHE_SCHEMA_VERSION = 11;
const GROUPING_EVIDENCE_MIGRATION_SCHEMA_VERSION = 9;
const PANEL_ORDER_REVISION = "ja-panel-order-v1";
const ANIME_TEXT_EVIDENCE_KEYS = [
  "animeTextRegionId",
  "animeTextRegionScore",
  "animeTextContainment",
  "animeTextRegionBbox",
  "animeTextEvidenceVersion",
  "animeTextModelRevision",
] as const;

export type CachedOcrHints = {
  schemaVersion: number;
  result: OcrBboxResult;
  requiresGroupingEvidenceRefresh: boolean;
};

type RawCachedOcrHints = {
  schemaVersion?: number;
  stripRevision?: string;
  panelOrderRevision?: string;
  panelOrder?: unknown;
  imagePath?: string;
  width?: number;
  height?: number;
  sourceLanguage?: string;
  configuration?: unknown;
  hints?: unknown[];
  diagnostics?: unknown[];
  noTextDetected?: boolean;
  textEvidenceCount?: number;
  effectReviewRegions?: unknown;
  groupingEvidence?: unknown;
};

export function buildOcrPageOptions(
  baseOptions: TranslationOptions,
  page: MangaPage,
  runPaths: ChapterRunPaths,
  index: number,
  total: number,
): TranslationOptions {
  return {
    ...baseOptions,
    imagePath: page.imagePath,
    imageWidth: page.width,
    imageHeight: page.height,
    outputDir: getOcrHintsOutputDir(runPaths, page),
    label: `ocr-page-${index + 1}`,
    ocrPageIndex: index + 1,
    ocrPageTotal: total,
    ocrProgressDefaultToPage: true,
  };
}

export function getOcrHintsCachePath(
  runPaths: ChapterRunPaths,
  page: MangaPage,
): string {
  return join(getOcrHintsOutputDir(runPaths, page), "result.json");
}

export async function readCachedOcrHints(
  cachePath: string,
  page: MangaPage,
  options: TranslationOptions,
): Promise<CachedOcrHints | null> {
  try {
    const raw = JSON.parse(
      await readFile(cachePath, "utf8"),
    ) as RawCachedOcrHints;
    return isCompatibleCachedOcrHints(raw, page, options)
      ? buildCachedOcrHints(raw)
      : null;
  } catch (_error) {
    return null;
  }
}

function isCompatibleCachedOcrHints(
  raw: RawCachedOcrHints,
  page: MangaPage,
  options: TranslationOptions,
): raw is RawCachedOcrHints & { schemaVersion: number; hints: unknown[] } {
  const supportedSchema = [
    GROUPING_EVIDENCE_MIGRATION_SCHEMA_VERSION,
    10,
    OCR_HINT_CACHE_SCHEMA_VERSION,
  ].includes(Number(raw.schemaVersion));
  return (
    supportedSchema &&
    raw.imagePath === page.imagePath &&
    raw.width === page.width &&
    raw.height === page.height &&
    raw.stripRevision === stripRevision(page, options) &&
    raw.sourceLanguage === normalizeOcrCacheLanguage(options.sourceLanguage) &&
    matchesOcrCacheConfiguration(raw.configuration, options) &&
    Array.isArray(raw.hints) &&
    matchesPanelOrder(raw, raw.hints, page, options)
  );
}

function panelOrderRevision(page: MangaPage, options: TranslationOptions) {
  return isRegionOcrPipeline(options.ocrPipeline) &&
    isJapaneseLanguageCode(options.sourceLanguage) &&
    !stripRevision(page, options)
    ? PANEL_ORDER_REVISION
    : undefined;
}

function matchesPanelOrder(
  raw: RawCachedOcrHints,
  hints: unknown[],
  page: MangaPage,
  options: TranslationOptions,
) {
  const expected = panelOrderRevision(page, options);
  if (raw.panelOrder === undefined) {
    // A legacy cache without panels is still enough for a single region or
    // a page whose ordering already belongs to the editor.
    return (
      raw.panelOrderRevision === expected ||
      hints.length < 2 ||
      Boolean(page.blocks.length || page.blockOrder?.length)
    );
  }
  return (
    expected === PANEL_ORDER_REVISION &&
    raw.panelOrderRevision === expected &&
    orderMatchesHints(raw.panelOrder, hints)
  );
}

function orderMatchesHints(order: unknown, hints: unknown[]) {
  if (
    !Array.isArray(order) ||
    order.length !== hints.length ||
    order.length < 2
  )
    return false;
  const ids = new Set(
    hints.map((hint) => (hint as { id?: unknown } | null)?.id),
  );
  return order.every(
    (id) => Number.isSafeInteger(id) && id > 0 && ids.delete(id),
  );
}

function stripRevision(page: MangaPage, options: TranslationOptions) {
  return isRegionOcrPipeline(options.ocrPipeline)
    ? verticalStripRevision(page.width, page.height)
    : undefined;
}

function buildCachedOcrHints(
  raw: RawCachedOcrHints & { schemaVersion: number; hints: unknown[] },
): CachedOcrHints {
  const schemaVersion = Number(raw.schemaVersion);
  const groupingEvidence = normalizeGroupingEvidence(raw.groupingEvidence);
  return {
    schemaVersion,
    requiresGroupingEvidenceRefresh:
      schemaVersion === GROUPING_EVIDENCE_MIGRATION_SCHEMA_VERSION ||
      groupingEvidence?.status === "unavailable",
    result: {
      hints: raw.hints,
      ...(Array.isArray(raw.panelOrder) ? { panelOrder: raw.panelOrder } : {}),
      effectReviewRegions: normalizeEffectReviewRegions(
        raw.effectReviewRegions,
      ),
      diagnostics: Array.isArray(raw.diagnostics) ? raw.diagnostics : [],
      noTextDetected: Boolean(raw.noTextDetected),
      textEvidenceCount: Number.isFinite(raw.textEvidenceCount)
        ? Number(raw.textEvidenceCount)
        : undefined,
      groupingEvidence,
    },
  };
}

export function removeStaleAnimeTextEvidence(
  result: OcrBboxResult,
): OcrBboxResult {
  let changed = false;
  const hints = result.hints.map((hint) => {
    if (!hint || typeof hint !== "object" || Array.isArray(hint)) {
      return hint;
    }
    const record = hint as Record<string, unknown>;
    if (
      !ANIME_TEXT_EVIDENCE_KEYS.some((key) =>
        Object.prototype.hasOwnProperty.call(record, key),
      )
    ) {
      return hint;
    }
    changed = true;
    const cleaned = { ...record };
    for (const key of ANIME_TEXT_EVIDENCE_KEYS) {
      delete cleaned[key];
    }
    return cleaned;
  });
  return changed ? { ...result, hints } : result;
}

export async function writeCachedOcrHints(
  cachePath: string,
  page: MangaPage,
  result: OcrBboxResult,
  options: TranslationOptions,
): Promise<void> {
  await mkdir(dirname(cachePath), { recursive: true });
  const revision = panelOrderRevision(page, options);
  await writeFile(
    cachePath,
    `${JSON.stringify(
      {
        imagePath: page.imagePath,
        width: page.width,
        height: page.height,
        sourceLanguage: normalizeOcrCacheLanguage(options.sourceLanguage),
        configuration: buildOcrCacheConfiguration(options, result),
        stripRevision: stripRevision(page, options),
        panelOrderRevision: revision,
        // A recognition backend may have filtered one detection. Its OCR
        // remains reusable even when the proposed order is no longer complete.
        panelOrder:
          revision && orderMatchesHints(result.panelOrder, result.hints)
            ? result.panelOrder
            : undefined,
        schemaVersion: OCR_HINT_CACHE_SCHEMA_VERSION,
        hints: result.hints,
        effectReviewRegions: result.effectReviewRegions,
        diagnostics: result.diagnostics,
        noTextDetected: Boolean(result.noTextDetected),
        textEvidenceCount: Number.isFinite(result.textEvidenceCount)
          ? result.textEvidenceCount
          : undefined,
        groupingEvidence: result.groupingEvidence,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function normalizeEffectReviewRegions(
  value: unknown,
): OcrBboxResult["effectReviewRegions"] {
  if (!Array.isArray(value)) return undefined;
  // The cache boundary deliberately validates every nested field before reuse.
  // eslint-disable-next-line complexity
  return value.flatMap((candidate) => {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      return [];
    }
    const record = candidate as Record<string, unknown>;
    const bbox = record.bbox as Record<string, unknown> | undefined;
    const normalized = bbox
      ? {
          x: Number(bbox.x),
          y: Number(bbox.y),
          w: Number(bbox.w),
          h: Number(bbox.h),
        }
      : null;
    const confidence = Number(record.detectorConfidence);
    if (
      typeof record.id !== "string" ||
      !normalized ||
      !Object.values(normalized).every(Number.isFinite) ||
      normalized.w <= 0 ||
      normalized.h <= 0 ||
      !Number.isFinite(confidence)
    ) {
      return [];
    }
    return [
      {
        id: record.id,
        bbox: normalized,
        detectorConfidence: Math.min(1, Math.max(0, confidence)),
        ...(typeof record.recognizedText === "string" && record.recognizedText
          ? { recognizedText: record.recognizedText }
          : {}),
        ...(Array.isArray(record.sourceDetectionIds)
          ? {
              sourceDetectionIds: record.sourceDetectionIds.filter(
                (item): item is string =>
                  typeof item === "string" && Boolean(item),
              ),
            }
          : {}),
      },
    ];
  });
}

function getOcrHintsOutputDir(
  runPaths: ChapterRunPaths,
  page: MangaPage,
): string {
  return join(runPaths.chapterDir, "ocr-hints", page.id);
}

function normalizeOcrCacheLanguage(sourceLanguage?: string): string {
  return normalizeSourceLanguageCode(sourceLanguage, DEFAULT_SOURCE_LANGUAGE);
}

function normalizeGroupingEvidence(
  value: unknown,
): OcrBboxResult["groupingEvidence"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    record.contractVersion !== 1 ||
    (record.status !== "completed" && record.status !== "unavailable")
  ) {
    return undefined;
  }
  return {
    contractVersion: 1,
    status: record.status,
  };
}
