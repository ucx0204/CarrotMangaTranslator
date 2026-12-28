import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationOptions } from "../src/main/appSettings";
import { prepareOcrHintsForPages } from "../src/main/pipeline/ocrHints";
import {
  readCachedOcrHints,
  writeCachedOcrHints,
} from "../src/main/pipeline/ocrHintsCache";
import type { TranslationRuntimePort } from "../src/main/pipeline/translationRuntimePort";
import type { OcrBboxResult } from "../src/main/pipeline/types";
import { RUNTIME_INTEGRITY_MANIFEST } from "../src/main/runtimeSupport/runtimeIntegrity";

const tempDirs: string[] = [];

describe("OCR hint language cache", () => {
  afterEach(async () => {
    while (tempDirs.length > 0) {
      const path = tempDirs.pop();
      if (path) await rm(path, { recursive: true, force: true });
    }
  });

  it("reuses cache only for the same source language", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-ocr-lang-cache-"));
    tempDirs.push(chapterDir);
    const page = makePage();
    const collectOcrHintsBatch = vi.fn(async (options: TranslationOptions[]) =>
      options.map((option) => ({
        hints: [
          {
            id: 1,
            label: "text",
            x1: 10,
            y1: 10,
            x2: 80,
            y2: 50,
            ocrText: `ocr-${option.sourceLanguage}`,
          },
        ],
        diagnostics: [],
        noTextDetected: false,
        textEvidenceCount: 1,
      })),
    );
    const runtime = {
      collectOcrHintsBatch,
      annotateOcrGroupingEvidenceBatch: async (_options, results) => results,
    } satisfies Pick<
      TranslationRuntimePort,
      "annotateOcrGroupingEvidenceBatch" | "collectOcrHintsBatch"
    >;

    const run = (sourceLanguage: string) =>
      prepareOcrHintsForPages({
        runtime,
        baseOptions: { sourceLanguage } as TranslationOptions,
        pages: [page],
        runPaths: { chapterDir, runDir: join(chapterDir, "run") },
        emit: () => undefined,
        jobId: `job-${sourceLanguage}`,
        signal: new AbortController().signal,
      });

    expect(readFirstOcrText(await run("en"), page.id)).toBe("ocr-en");
    expect(readFirstOcrText(await run("en"), page.id)).toBe("ocr-en");
    expect(readFirstOcrText(await run("zh-Hans"), page.id)).toBe("ocr-zh-Hans");
    expect(collectOcrHintsBatch).toHaveBeenCalledTimes(2);
  });

  it("invalidates cached hints whenever the OCR execution configuration changes", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-ocr-config-cache-"));
    tempDirs.push(chapterDir);
    const page = makePage();
    const collectOcrHintsBatch = vi.fn(async () => [
      {
        hints: [],
        diagnostics: [],
        noTextDetected: true,
        textEvidenceCount: 0,
      },
    ]);
    const runtime = {
      collectOcrHintsBatch,
      annotateOcrGroupingEvidenceBatch: async (_options, results) => results,
    } satisfies Pick<
      TranslationRuntimePort,
      "annotateOcrGroupingEvidenceBatch" | "collectOcrHintsBatch"
    >;
    let options = {
      sourceLanguage: "ja",
      ocrDevice: "cpu",
      ocrGpuBackend: "cuda",
      ocrGpuCudaTag: "cu126",
      ocrQualityMode: "economy",
      ocrBboxProvider: "paddleocr",
      ocrBboxMode: "ocr",
      ocrEngine: "paddle_static",
      ocrEngineDtype: "float32",
      ocrVersion: "PP-OCRv6",
      ocrTextDetectionModelName: "PP-OCRv6_small_det",
      ocrTextRecognitionModelName: "PP-OCRv6_small_rec",
      ocrMergeMode: "conservative",
      ocrDetLimit: "1600",
      ocrRecBatch: "1",
    } as TranslationOptions;
    const run = () =>
      prepareOcrHintsForPages({
        runtime,
        baseOptions: options,
        pages: [page],
        runPaths: { chapterDir, runDir: join(chapterDir, "run") },
        emit: () => undefined,
        jobId: "job-config-cache",
        signal: new AbortController().signal,
      });

    await run();
    await run();
    expect(collectOcrHintsBatch).toHaveBeenCalledTimes(1);

    const changes: Array<Partial<TranslationOptions>> = [
      { ocrDevice: "gpu" },
      { ocrGpuBackend: "rocm-transformers" },
      { ocrGpuCudaTag: "cu129" },
      { ocrQualityMode: "full" },
      { ocrBboxProvider: "custom-provider" },
      { ocrBboxMode: "vl" },
      { ocrEngine: "transformers" },
      { ocrEngineDtype: "float16" },
      { ocrVersion: "PP-OCRv5" },
      { ocrTextDetectionModelName: "custom-det" },
      { ocrTextRecognitionModelName: "custom-rec" },
      { ocrMergeMode: "legacy" },
      { ocrDetLimit: "960" },
      { ocrRecBatch: "2" },
      { ocrBboxCommand: "custom-ocr-command" },
      { ocrBboxHintsPath: "C:/manga/custom-ocr-hints.json" },
    ];
    for (const [index, change] of changes.entries()) {
      options = { ...options, ...change };
      await run();
      await run();
      expect(collectOcrHintsBatch).toHaveBeenCalledTimes(index + 2);
    }
  });

  it("migrates schema 9 Anime YOLO evidence without rerunning Paddle OCR", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-ocr-order-cache-"));
    tempDirs.push(chapterDir);
    const page = makePage();
    const collectOcrHintsBatch = vi.fn(async () => [
      {
        hints: [
          {
            id: 1,
            label: "ocr_textgroup",
            x1: 10,
            y1: 10,
            x2: 80,
            y2: 90,
            ocrText: "preserved-axis-v4-order",
          },
        ],
        diagnostics: [],
        noTextDetected: false,
        textEvidenceCount: 1,
      },
    ]);
    const annotateOcrGroupingEvidenceBatch = vi.fn(
      async (_options: TranslationOptions[], results: OcrBboxResult[]) =>
        results.map((result) => ({
          ...result,
          groupingEvidence: {
            contractVersion: 1 as const,
            status: "completed" as const,
          },
          hints: result.hints.map((hint) => ({
            ...(hint as Record<string, unknown>),
            animeTextRegionId: "ATY001",
            animeTextRegionScore: 0.9,
            animeTextContainment: 1,
            animeTextRegionBbox: [8, 8, 82, 92],
            animeTextEvidenceVersion: 1,
            animeTextModelRevision: "new-revision",
          })),
        })),
    );
    const runtime = {
      collectOcrHintsBatch,
      annotateOcrGroupingEvidenceBatch,
    } satisfies Pick<
      TranslationRuntimePort,
      "annotateOcrGroupingEvidenceBatch" | "collectOcrHintsBatch"
    >;
    const options = {
      sourceLanguage: "ja",
      ocrDevice: "gpu",
      ocrGpuBackend: "rocm-transformers",
      ocrQualityMode: "full",
      ocrBboxMode: "ocr",
      ocrEngine: "transformers",
      ocrMergeMode: "conservative",
    } as TranslationOptions;
    const run = () =>
      prepareOcrHintsForPages({
        runtime,
        baseOptions: options,
        pages: [page],
        runPaths: { chapterDir, runDir: join(chapterDir, "run") },
        emit: () => undefined,
        jobId: "job-order-cache",
        signal: new AbortController().signal,
      });
    const cachePath = join(chapterDir, "ocr-hints", page.id, "result.json");

    expect(readFirstOcrText(await run(), page.id)).toBe(
      "preserved-axis-v4-order",
    );
    const staleCache = JSON.parse(await readFile(cachePath, "utf8")) as {
      schemaVersion: number;
      hints: Array<{ ocrText?: string }>;
    };
    expect(staleCache.schemaVersion).toBe(11);
    staleCache.schemaVersion = 9;
    const staleHint = staleCache.hints[0];
    if (!staleHint) throw new Error("Expected one cached OCR hint");
    staleHint.ocrText = "legacy-order-still-valid";
    Object.assign(staleHint, {
      animeTextRegionId: "ATY999",
      animeTextRegionScore: 0.1,
      animeTextContainment: 0.1,
      animeTextRegionBbox: [0, 0, 1, 1],
      animeTextEvidenceVersion: 0,
      animeTextModelRevision: "stale-revision",
    });
    await writeFile(
      cachePath,
      `${JSON.stringify(staleCache, null, 2)}\n`,
      "utf8",
    );

    expect(readFirstOcrText(await run(), page.id)).toBe(
      "legacy-order-still-valid",
    );
    expect(collectOcrHintsBatch).toHaveBeenCalledTimes(1);
    expect(annotateOcrGroupingEvidenceBatch).toHaveBeenCalledTimes(1);
    expect(annotateOcrGroupingEvidenceBatch.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({
        hints: [
          expect.not.objectContaining({
            animeTextRegionId: expect.anything(),
          }),
        ],
      }),
    ]);
    const rewrittenCache = JSON.parse(await readFile(cachePath, "utf8")) as {
      schemaVersion: number;
      groupingEvidence?: unknown;
      hints: Array<{
        animeTextRegionId?: string;
        animeTextModelRevision?: string;
      }>;
    };
    expect(rewrittenCache.schemaVersion).toBe(11);
    expect(rewrittenCache.groupingEvidence).toEqual({
      contractVersion: 1,
      status: "completed",
    });
    expect(rewrittenCache.hints[0]).toMatchObject({
      animeTextRegionId: "ATY001",
      animeTextModelRevision: "new-revision",
    });
  });

  it("retries unavailable grouping evidence into schema 11 without rerunning Paddle OCR", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-ocr-yolo-retry-"));
    tempDirs.push(chapterDir);
    const page = makePage();
    const collectOcrHintsBatch = vi.fn(async () => [
      {
        hints: [
          {
            id: 1,
            label: "ocr_textgroup",
            x1: 10,
            y1: 10,
            x2: 80,
            y2: 90,
            ocrText: "paddle-result",
          },
        ],
        diagnostics: [],
        noTextDetected: false,
        textEvidenceCount: 1,
      },
    ]);
    let evidenceAttempt = 0;
    const annotateOcrGroupingEvidenceBatch = vi.fn(
      async (_options: TranslationOptions[], results: OcrBboxResult[]) => {
        evidenceAttempt += 1;
        return results.map((result) => ({
          ...result,
          groupingEvidence: {
            contractVersion: 1 as const,
            status:
              evidenceAttempt === 1
                ? ("unavailable" as const)
                : ("completed" as const),
          },
        }));
      },
    );
    const runtime = {
      collectOcrHintsBatch,
      annotateOcrGroupingEvidenceBatch,
    } satisfies Pick<
      TranslationRuntimePort,
      "annotateOcrGroupingEvidenceBatch" | "collectOcrHintsBatch"
    >;
    const options = {
      sourceLanguage: "ja",
      ocrDevice: "gpu",
      ocrGpuBackend: "rocm-transformers",
      ocrQualityMode: "full",
      ocrBboxMode: "ocr",
      ocrEngine: "transformers",
      ocrMergeMode: "conservative",
    } as TranslationOptions;
    const run = () =>
      prepareOcrHintsForPages({
        runtime,
        baseOptions: options,
        pages: [page],
        runPaths: { chapterDir, runDir: join(chapterDir, "run") },
        emit: () => undefined,
        jobId: "job-yolo-retry",
        signal: new AbortController().signal,
      });
    const cachePath = join(chapterDir, "ocr-hints", page.id, "result.json");

    await run();
    const cache = JSON.parse(await readFile(cachePath, "utf8")) as {
      schemaVersion: number;
    };
    cache.schemaVersion = 9;
    await writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`, "utf8");

    expect(readFirstOcrText(await run(), page.id)).toBe("paddle-result");
    expect(readFirstOcrText(await run(), page.id)).toBe("paddle-result");
    expect(readFirstOcrText(await run(), page.id)).toBe("paddle-result");
    expect(collectOcrHintsBatch).toHaveBeenCalledTimes(1);
    expect(annotateOcrGroupingEvidenceBatch).toHaveBeenCalledTimes(2);
    const finalCache = JSON.parse(await readFile(cachePath, "utf8")) as {
      schemaVersion: number;
      groupingEvidence?: unknown;
    };
    expect(finalCache).toMatchObject({
      schemaVersion: 11,
      groupingEvidence: {
        contractVersion: 1,
        status: "completed",
      },
    });
  });

  it("keeps old and offline v2 results out of the Supernova cache", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-hayai-revision-"));
    tempDirs.push(chapterDir);
    const path = join(chapterDir, "result.json");
    const page = makePage();
    const options = { ocrPipeline: "hayai" } as TranslationOptions;
    const pins = RUNTIME_INTEGRITY_MANIFEST.hayai;
    for (const { revision } of [pins.legacy, pins.supernova]) {
      const result = {
        hints: [{ ocrText: "原文" }],
        diagnostics: [],
        hayaiRevision: revision,
      };
      await writeCachedOcrHints(path, page, result, options);
      const cached = await readCachedOcrHints(path, page, options);
      expect(!!cached).toBe(revision === pins.supernova.revision);
      const raw = JSON.parse(await readFile(path, "utf8"));
      expect(raw.configuration.hayaiRevision).toBe(revision);
      delete raw.configuration.hayaiRevision;
      await writeFile(path, JSON.stringify(raw));
      expect(await readCachedOcrHints(path, page, options)).toBeNull();
    }
  });

  it("round-trips only valid effect review candidates at the cache boundary", async () => {
    const chapterDir = await mkdtemp(join(tmpdir(), "mgt-ocr-effect-cache-"));
    tempDirs.push(chapterDir);
    const cachePath = join(chapterDir, "result.json");
    const page = makePage();
    const options = {
      sourceLanguage: "ja",
      ocrPipeline: "hayai",
      ocrDevice: "gpu",
      ocrGpuBackend: "cuda",
    } as TranslationOptions;

    await writeCachedOcrHints(
      cachePath,
      page,
      {
        hints: [],
        diagnostics: [],
        noTextDetected: false,
        effectReviewRegions: [
          {
            id: "written-before-validation",
            bbox: { x: 1, y: 2, w: 3, h: 4 },
            detectorConfidence: 0.5,
          },
        ],
      },
      options,
    );
    const raw = JSON.parse(await readFile(cachePath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(raw.effectReviewRegions).toHaveLength(1);
    raw.schemaVersion = 10;
    raw.effectReviewRegions = [
      null,
      [],
      {},
      {
        id: "invalid-box",
        bbox: { x: 1, y: 2, w: 0, h: 4 },
        detectorConfidence: 0.5,
      },
      {
        id: "invalid-confidence",
        bbox: { x: 1, y: 2, w: 3, h: 4 },
        detectorConfidence: "unknown",
      },
      {
        id: "FX-high",
        bbox: { x: 10, y: 20, w: 30, h: 40 },
        detectorConfidence: 2,
        recognizedText: "ゾッ",
        sourceDetectionIds: ["K001", "", 42, "K002"],
      },
      {
        id: "FX-low",
        bbox: { x: 50, y: 60, w: 70, h: 80 },
        detectorConfidence: -1,
        recognizedText: "",
      },
    ];
    await writeFile(cachePath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");

    const cached = await readCachedOcrHints(cachePath, page, options);
    expect(cached?.schemaVersion).toBe(10);
    expect(cached?.result.effectReviewRegions).toEqual([
      {
        id: "FX-high",
        bbox: { x: 10, y: 20, w: 30, h: 40 },
        detectorConfidence: 1,
        recognizedText: "ゾッ",
        sourceDetectionIds: ["K001", "K002"],
      },
      {
        id: "FX-low",
        bbox: { x: 50, y: 60, w: 70, h: 80 },
        detectorConfidence: 0,
      },
    ]);

    raw.effectReviewRegions = { invalid: true };
    await writeFile(cachePath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    expect(
      (await readCachedOcrHints(cachePath, page, options))?.result
        .effectReviewRegions,
    ).toBeUndefined();
  });
});

function makePage(): MangaPage {
  return {
    id: "page-1",
    name: "001.png",
    imagePath: "C:/manga/001.png",
    dataUrl: "data:image/png;base64,",
    width: 100,
    height: 100,
    blocks: [],
    analysisStatus: "idle",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function readFirstOcrText(
  results: Awaited<ReturnType<typeof prepareOcrHintsForPages>>,
  pageId: string,
): string | undefined {
  return (results.get(pageId)?.hints[0] as { ocrText?: string } | undefined)
    ?.ocrText;
}
