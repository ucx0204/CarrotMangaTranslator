import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChapterSnapshot,
  LibraryChapter,
  LibraryPageRecord,
  LibraryWork,
} from "../src/shared/libraryTypes";
import { createPageRevision } from "../src/shared/pageRevision";
import type { PreparedTranslationCheckpoint } from "../src/main/pipeline/preparedTranslationCheckpointContract";
import type { TranslationOptions } from "../src/main/appSettings";
import { attachEffectReviewToPage } from "../src/main/pipeline/pageResponseParser";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
} from "./helpers/wholePagePipelineHarness";
import { successTranslationResult } from "./helpers/wholePageTranslationResults";

const tempDirs: string[] = [];
const TS = "2026-01-01T00:00:00.000Z";

afterEach(async () => {
  await cleanupPipelineTempDirs();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("translation checkpoint store", () => {
  // Disk-backed cancellation/resumption reloads the library twice per case.
  // Allow Windows coverage runners headroom without changing the global timeout.
  it.each([
    ["ready", false, false, "hayai"],
    ["ready", true, false, "hayai"],
    ["translated", false, false, "hayai"],
    ["translated", true, false, "hayai"],
    ["ready", true, true, "hayai"],
    ["translated", true, true, "hayai"],
    ["ready", true, false, "hunyuan"],
    ["translated", true, false, "hunyuan"],
  ] as const)(
    "retains engine review through %s checkpoint cancellation and resumption (history=%s, edited after save=%s, engine=%s)",
    async (kind, withHistory, editAfterSave, pipeline) => {
      vi.stubEnv("MANGA_TRANSLATOR_OCR_PIPELINE", pipeline);
      const root = await createLibrary();
      if (withHistory) {
        const chapter = await readChapter(root);
        chapter.pages[0].soundEffectReview = {
          contractVersion: 3,
          producer: "hayai-regions-v1",
          regions: [
            {
              id: "FX-old",
              bbox: { x: 5, y: 5, w: 40, h: 40 },
              detectorConfidence: 0.8,
            },
          ],
          regionOverrides: [
            {
              regionId: "FX-old",
              bbox: { x: 6, y: 6, w: 42, h: 42 },
              updatedAt: TS,
            },
          ],
          manualRegions: [
            {
              id: "FX-manual",
              bbox: { x: 300, y: 300, w: 50, h: 50 },
              detectorConfidence: 1,
              createdAt: TS,
            },
          ],
          resolvedRegions: [],
          dismissedRegionIds: ["FX-old"],
        };
        await writeJson(chapterFile(root), chapter);
      }
      const library = await loadLibrary(root);
      const snapshot = await library.openChapter("chapter-a");
      const page = requirePage(snapshot, "page-a");
      const revision = createPageRevision(page);
      const ocrResult = {
        hints: [],
        diagnostics: [],
        noTextDetected: false,
        effectReviewRegions: [
          {
            id: "FX-new",
            bbox: { x: 500, y: 600, w: 120, h: 150 },
            detectorConfidence: 0.94,
            recognizedText: "ドン",
            sourceDetectionIds: Array.from(
              { length: 300 },
              (_, index) => `hayai-detection-${index}`,
            ),
          },
        ],
      };
      let expectedReview = attachEffectReviewToPage(
        page,
        pipeline,
        ocrResult,
      ).soundEffectReview;
      expect(expectedReview?.regions.some(({ id }) => id === "FX-new")).toBe(
        true,
      );
      const requestTranslation = vi.fn(
        async (_server: unknown, options: TranslationOptions) => {
          expect(options.ocrPipeline).toBe(pipeline);
          return kind === "ready"
            ? {
                outputText: '{"items":[]}',
                rawResponse: {},
                requestBody: { noTextDetected: true },
              }
            : successTranslationResult();
        },
      );
      const first = await loadPipeline({
        requestTranslation,
        ocrHintsByImagePath: new Map([[page.imagePath, ocrResult]]),
      });
      const controller = new AbortController();
      await library.markChapterPagesRunning(snapshot.id, [page.id]);
      const firstRun = first.runWholePagePipeline({
        ...basePipelineOptions([page], []),
        collectPageContext: true,
        signal: controller.signal,
        onPagePrepared: async (checkpoint) => {
          expect(checkpoint.prepared.kind).toBe(kind);
          expect(
            await library.saveTranslationCheckpoint(
              snapshot.id,
              checkpoint,
              revision,
            ),
          ).toBe(true);
          controller.abort();
          throw new DOMException(
            "Cancelled after durable checkpoint",
            "AbortError",
          );
        },
      });
      await expect(firstRun).rejects.toMatchObject({ name: "AbortError" });
      expect(requestTranslation).toHaveBeenCalledOnce();
      await library.finalizeRunningPages(snapshot.id, [page.id], "idle");
      if (editAfterSave) {
        const chapter = await readChapter(root);
        const review = chapter.pages[0].soundEffectReview;
        if (!review) throw new Error("Expected persisted review history");
        review.regionOverrides = [
          {
            regionId: "FX-old",
            bbox: { x: 12, y: 14, w: 44, h: 46 },
            updatedAt: "2026-01-01T00:01:00.000Z",
          },
        ];
        review.manualRegions.push({
          id: "FX-after-save",
          bbox: { x: 700, y: 720, w: 80, h: 90 },
          detectorConfidence: 1,
          createdAt: "2026-01-01T00:01:00.000Z",
        });
        review.dismissedRegionIds = [];
        await writeJson(chapterFile(root), chapter);
      }
      const reloaded = await loadLibrary(root);
      const resumedPage = requirePage(
        await reloaded.openChapter(snapshot.id),
        page.id,
      );
      if (editAfterSave) {
        expect(createPageRevision(resumedPage)).toBe(revision);
        expect(resumedPage.soundEffectReview?.regionOverrides[0]?.bbox.x).toBe(
          12,
        );
        expect(
          resumedPage.soundEffectReview?.manualRegions.map(({ id }) => id),
        ).toEqual(["FX-manual", "FX-after-save"]);
        expect(resumedPage.soundEffectReview?.dismissedRegionIds ?? []).toEqual(
          [],
        );
        expectedReview = attachEffectReviewToPage(
          resumedPage,
          "hayai",
          ocrResult,
        ).soundEffectReview;
      } else
        expect(resumedPage.soundEffectReview).toEqual(page.soundEffectReview);
      const stored = await reloaded.loadTranslationCheckpoint(
        chapterDirectory(root),
        resumedPage,
      );
      if (!stored.artifact)
        throw new Error("Expected durable checkpoint artifact");
      const resumedRequest = vi.fn();
      const resumed = await loadPipeline({
        requestTranslation: resumedRequest,
      });
      const completed = await resumed.runWholePagePipeline({
        ...basePipelineOptions([resumedPage], []),
        collectPageContext: true,
        translationCheckpoints: new Map([[page.id, stored.artifact]]),
      });
      expect(resumedRequest).not.toHaveBeenCalled();
      expect(resumed.runtime.collectOcrHintsBatch).not.toHaveBeenCalled();
      const completedPage = completed.pages[0];
      if (!completedPage) throw new Error("Expected resumed page");
      expect(
        await reloaded.updatePageAfterAnalysis(
          snapshot.id,
          completedPage,
          [],
          "completed",
          undefined,
          revision,
        ),
      ).toBe(true);
      const persisted = requirePage(
        await reloaded.openChapter(snapshot.id),
        page.id,
      );
      expect(persisted.soundEffectReview).toEqual(expectedReview);
      expect(persisted.translationCheckpoint).toBeUndefined();
      expect(
        await managedCheckpointDirectories(chapterDirectory(root)),
      ).toEqual([]);
    },
    60_000,
  );

  it("parses an old v1 checkpoint but reruns Hayai OCR before producing a reusable replacement", async () => {
    vi.stubEnv("MANGA_TRANSLATOR_OCR_PIPELINE", "hayai");
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    const legacy = makeCheckpoint(page, TS);
    expect(legacy).not.toHaveProperty("soundEffectReviewPreserved");
    expect(
      await library.saveTranslationCheckpoint(snapshot.id, legacy, revision),
    ).toBe(true);
    const reloaded = await loadLibrary(root);
    const resumedPage = requirePage(
      await reloaded.openChapter(snapshot.id),
      page.id,
    );
    const loaded = await reloaded.loadTranslationCheckpoint(
      chapterDirectory(root),
      resumedPage,
    );
    expect(loaded.artifact).toEqual(legacy);
    if (!loaded.artifact)
      throw new Error("Expected readable legacy checkpoint");
    const effect = {
      id: "FX-reanalyzed",
      bbox: { x: 500, y: 600, w: 120, h: 150 },
      detectorConfidence: 0.94,
    };
    const requestTranslation = vi.fn(async () => successTranslationResult());
    const pipeline = await loadPipeline({
      requestTranslation,
      ocrHintsByImagePath: new Map([
        [
          page.imagePath,
          {
            hints: [],
            diagnostics: [],
            noTextDetected: false,
            effectReviewRegions: [effect],
          },
        ],
      ]),
    });
    const onPagePrepared = vi.fn(
      async (checkpoint: PreparedTranslationCheckpoint) => {
        expect(checkpoint.soundEffectReviewPreserved).toBe(true);
        expect(checkpoint.prepared.soundEffectReview?.regions).toEqual([
          effect,
        ]);
        return reloaded.saveTranslationCheckpoint(
          snapshot.id,
          checkpoint,
          revision,
        );
      },
    );
    const completed = await pipeline.runWholePagePipeline({
      ...basePipelineOptions([resumedPage], []),
      translationCheckpoints: new Map([[page.id, loaded.artifact]]),
      onPagePrepared,
    });
    expect(pipeline.runtime.collectOcrHintsBatch).toHaveBeenCalledOnce();
    expect(requestTranslation).toHaveBeenCalledOnce();
    expect(onPagePrepared).toHaveBeenCalledOnce();
    expect(completed.pages[0]?.soundEffectReview?.regions).toEqual([effect]);
    const replacementPage = requirePage(
      await reloaded.openChapter(snapshot.id),
      page.id,
    );
    const replacement = await reloaded.loadTranslationCheckpoint(
      chapterDirectory(root),
      replacementPage,
    );
    expect(replacement.artifact?.soundEffectReviewPreserved).toBe(true);
    expect(replacement.artifact?.prepared.soundEffectReview?.regions).toEqual([
      effect,
    ]);
  });

  it("publishes a Codex cleaned background and independent lettering together under the page revision guard", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    const cleanPath = page.imagePath.replace(/[^/\\]+$/, "clean.png");
    await writeFile(cleanPath, Buffer.from("clean fixture"));
    await library.markChapterPagesRunning(snapshot.id, [page.id]);
    const letteringBlock = {
      ...makeBlock("generated"),
      generatedLettering: {
        version: 1 as const,
        sourceText: "ドン",
        translatedText: "쾅",
        dataUrl: "data:image/png;base64,aA==",
      },
    };
    const proposed = {
      ...page,
      blocks: [letteringBlock],
      typesettingMethod: "codex" as const,
      inpaintedImagePath: cleanPath,
      analysisStatus: "completed" as const,
    };
    expect(
      await library.updatePageAfterAnalysis(
        snapshot.id,
        proposed,
        [],
        "completed",
        undefined,
        revision,
      ),
    ).toBe(true);
    const persisted = requirePage(
      await library.openChapter(snapshot.id),
      page.id,
    );
    expect(persisted.inpaintedImagePath).toBe(cleanPath);
    expect(persisted.typesettingMethod).toBe("codex");
    expect(persisted.blocks[0]?.generatedLettering).toEqual(
      letteringBlock.generatedLettering,
    );
    expect(persisted.maskProvenance).toBe("derived-diff");
    expect(
      await library.updatePageAfterAnalysis(
        snapshot.id,
        { ...proposed, inpaintedImagePath: "stale.png" },
        [],
        "completed",
        undefined,
        revision,
      ),
    ).toBe(false);
    expect(
      requirePage(await library.openChapter(snapshot.id), page.id)
        .inpaintedImagePath,
    ).toBe(cleanPath);
  });

  it("publishes, validates, replaces, and removes one active checkpoint atomically", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const original = await library.openChapter("chapter-a");
    const page = requirePage(original, "page-a");
    const revision = createPageRevision(page);

    expect(
      await library.saveTranslationCheckpoint(
        original.id,
        makeCheckpoint(page, TS),
        revision,
      ),
    ).toBe(true);
    const firstSnapshot = await library.openChapter(original.id);
    const firstPage = requirePage(firstSnapshot, page.id);
    const firstMetadata = firstPage.translationCheckpoint;
    if (!firstMetadata) throw new Error("first checkpoint metadata missing");
    const chapterDir = chapterDirectory(root);
    const firstFile = resolve(chapterDir, firstMetadata.artifactPath);
    expect(JSON.parse(await readFile(firstFile, "utf8"))).toMatchObject({
      pageId: page.id,
      inputRevision: revision,
    });
    await expect(
      library.loadTranslationCheckpoint(chapterDir, firstPage),
    ).resolves.toMatchObject({ artifact: { pageId: page.id } });

    expect(
      await library.saveTranslationCheckpoint(
        original.id,
        makeCheckpoint(page, "2026-01-01T00:01:00.000Z"),
        revision,
      ),
    ).toBe(true);
    const secondPage = requirePage(
      await library.openChapter(original.id),
      page.id,
    );
    const secondMetadata = secondPage.translationCheckpoint;
    if (!secondMetadata)
      throw new Error("replacement checkpoint metadata missing");
    expect(secondMetadata.artifactPath).not.toBe(firstMetadata.artifactPath);
    await expect(readFile(firstFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await managedCheckpointDirectories(chapterDir)).toHaveLength(1);

    const finalPage: ChapterSnapshot["pages"][number] = {
      ...secondPage,
      analysisStatus: "completed",
    };
    expect(
      await library.updatePageAfterAnalysis(
        original.id,
        finalPage,
        [],
        "completed",
        undefined,
        revision,
      ),
    ).toBe(true);
    expect(
      requirePage(await library.openChapter(original.id), page.id)
        .translationCheckpoint,
    ).toBeUndefined();
    expect(await managedCheckpointDirectories(chapterDir)).toEqual([]);
  });

  it("rejects a revision conflict without replacing the previous checkpoint", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(page, TS),
      revision,
    );
    const before = requirePage(
      await library.openChapter(snapshot.id),
      page.id,
    ).translationCheckpoint;

    const chapter = await readChapter(root);
    const editedPage = chapter.pages[0];
    if (!editedPage) throw new Error("fixture page missing");
    chapter.pages[0] = {
      ...editedPage,
      blocks: [makeBlock("server-edit")],
    };
    await writeJson(chapterFile(root), chapter);

    expect(
      await library.saveTranslationCheckpoint(
        snapshot.id,
        makeCheckpoint(page, "2026-01-01T00:02:00.000Z"),
        revision,
      ),
    ).toBe(false);
    expect((await readChapter(root)).pages[0]?.translationCheckpoint).toEqual(
      before,
    );
    expect(
      await managedCheckpointDirectories(chapterDirectory(root)),
    ).toHaveLength(1);
  });

  it("keeps an approved checkpoint across cancellation and later model failure", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(page, TS),
      revision,
    );

    await library.markChapterPagesRunning(snapshot.id, [page.id]);
    await library.finalizeRunningPages(snapshot.id, [page.id], "idle");
    const afterCancel = requirePage(
      await library.openChapter(snapshot.id),
      page.id,
    );
    expect(afterCancel.translationCheckpoint).toBeDefined();

    expect(
      await library.updatePageAfterAnalysis(
        snapshot.id,
        afterCancel,
        ["model failed"],
        "failed",
        undefined,
        revision,
      ),
    ).toBe(true);
    expect(
      requirePage(await library.openChapter(snapshot.id), page.id)
        .translationCheckpoint,
    ).toBeDefined();
    expect(
      await managedCheckpointDirectories(chapterDirectory(root)),
    ).toHaveLength(1);
  });

  it("retains page order and fresh checkpoints when a large set includes unreadable entries", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const original = await readChapter(root);
    for (const page of original.pages)
      await library.saveTranslationCheckpoint(
        original.id,
        makeCheckpoint(page, TS),
        createPageRevision(page),
      );
    const chapter = await readChapter(root);
    const [first, last] = chapter.pages;
    if (!first.translationCheckpoint) throw new Error("Expected a checkpoint");
    // Declared lengths drive scheduling before opening any files. The entries
    // below must still fail the usual size and path checks independently.
    for (const id of ["missing", "oversized-a", "oversized-b", "empty"]) {
      const page = makePage(
        id,
        join(chapterDirectory(root), "pages", id + ".png"),
      );
      if (id !== "empty")
        page.translationCheckpoint = {
          ...first.translationCheckpoint,
          artifactPath:
            id === "missing"
              ? ".translation-checkpoint-absent/checkpoint.json"
              : first.translationCheckpoint.artifactPath,
          inputRevision: createPageRevision(page),
          byteSize: 8 * 1024 * 1024,
        };
      chapter.pages.push(page);
    }
    chapter.pageOrder = [
      "oversized-b",
      last.id,
      "empty",
      "missing",
      "oversized-a",
      first.id,
    ];
    await writeJson(chapterFile(root), chapter);
    const snapshot = await library.openChapter(chapter.id);
    expect(snapshot.pages.map((p) => p.id)).toEqual(chapter.pageOrder);
    expect(
      snapshot.pages.filter((p) => p.translationCheckpoint).map((p) => p.id),
    ).toEqual([last.id, first.id]);
    // The context editor must apply the same artifact checks to the chapter
    // it already validated, without exposing failed references to MCP.
    const editable = await library.readWorkContextForEdit(chapter.id);
    expect(editable.chapter).toEqual(snapshot);
    expect(await readChapter(root)).toEqual(chapter);
    const newer = "2026-01-02T00:00:00.000Z";
    await library.saveTranslationCheckpoint(
      chapter.id,
      makeCheckpoint(last, newer),
      createPageRevision(last),
    );
    const latest = await library.openChapter(chapter.id);
    expect(requirePage(latest, last.id).translationCheckpoint?.savedAt).toBe(
      newer,
    );
    expect(requirePage(latest, first.id).translationCheckpoint).toEqual(
      first.translationCheckpoint,
    );
    expect((await library.readWorkContextForEdit(chapter.id)).chapter).toEqual(
      latest,
    );
  });

  it("hides hash-mismatched and path-escaping checkpoints from opened snapshots", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(page, TS),
      revision,
    );
    const stored = requirePage(await library.openChapter(snapshot.id), page.id);
    const metadata = stored.translationCheckpoint;
    if (!metadata) throw new Error("checkpoint metadata missing");
    await writeFile(
      resolve(chapterDirectory(root), metadata.artifactPath),
      "tampered",
      "utf8",
    );

    expect(
      requirePage(await library.openChapter(snapshot.id), page.id)
        .translationCheckpoint,
    ).toBeUndefined();

    const chapter = await readChapter(root);
    const escapingPage = chapter.pages[0];
    if (!escapingPage) throw new Error("fixture page missing");
    chapter.pages[0] = {
      ...escapingPage,
      translationCheckpoint: {
        ...metadata,
        artifactPath: "../../outside/checkpoint.json",
      },
    };
    await writeJson(chapterFile(root), chapter);
    expect(
      requirePage(await library.openChapter(snapshot.id), page.id)
        .translationCheckpoint,
    ).toBeUndefined();

    await mkdir(join(chapterDirectory(root), ".translation-checkpoint-orphan"));
    const cleanup = await library.cleanupLibraryOrphans();
    expect(cleanup.checkpointDirsRemoved).toBe(2);
    expect(
      (await readChapter(root)).pages[0]?.translationCheckpoint,
    ).toBeUndefined();
    expect(await managedCheckpointDirectories(chapterDirectory(root))).toEqual(
      [],
    );
  });

  it("replaces rejected path metadata without following it", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const revision = createPageRevision(page);
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(page, TS),
      revision,
    );

    const chapter = await readChapter(root);
    const storedPage = chapter.pages[0];
    if (!storedPage?.translationCheckpoint) {
      throw new Error("checkpoint fixture metadata missing");
    }
    chapter.pages[0] = {
      ...storedPage,
      translationCheckpoint: {
        ...storedPage.translationCheckpoint,
        artifactPath: "../../outside/checkpoint.json",
      },
    };
    await writeJson(chapterFile(root), chapter);

    await expect(
      library.saveTranslationCheckpoint(
        snapshot.id,
        makeCheckpoint(page, "2026-01-01T00:03:00.000Z"),
        revision,
      ),
    ).resolves.toBe(true);
    expect(
      requirePage(await library.openChapter(snapshot.id), page.id)
        .translationCheckpoint?.artifactPath,
    ).toMatch(/^\.translation-checkpoint-/);

    const cleanup = await library.cleanupLibraryOrphans();
    expect(cleanup.checkpointDirsRemoved).toBe(1);
    expect(
      await managedCheckpointDirectories(chapterDirectory(root)),
    ).toHaveLength(1);
  });

  it("removes managed checkpoint data with page and chapter deletion", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const pageA = requirePage(snapshot, "page-a");
    const pageB = requirePage(snapshot, "page-b");
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(pageA, TS),
      createPageRevision(pageA),
    );
    await library.saveTranslationCheckpoint(
      snapshot.id,
      makeCheckpoint(pageB, "2026-01-01T00:01:00.000Z"),
      createPageRevision(pageB),
    );
    expect(
      await managedCheckpointDirectories(chapterDirectory(root)),
    ).toHaveLength(2);

    await library.deletePage(snapshot.id, pageA.id);
    expect(
      await managedCheckpointDirectories(chapterDirectory(root)),
    ).toHaveLength(1);

    await library.deleteChapter(snapshot.id);
    await expect(readdir(chapterDirectory(root))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects an oversized artifact before publishing metadata or files", async () => {
    const root = await createLibrary();
    const library = await loadLibrary(root);
    const snapshot = await library.openChapter("chapter-a");
    const page = requirePage(snapshot, "page-a");
    const checkpoint = makeCheckpoint(page, TS);
    if (checkpoint.prepared.kind !== "ready") {
      throw new Error("expected ready checkpoint fixture");
    }
    checkpoint.prepared.warnings = Array.from({ length: 1_000 }, () =>
      "x".repeat(9_000),
    );

    await expect(
      library.saveTranslationCheckpoint(
        snapshot.id,
        checkpoint,
        createPageRevision(page),
      ),
    ).rejects.toThrow(/허용 크기를 초과/);
    expect(
      (await readChapter(root)).pages[0]?.translationCheckpoint,
    ).toBeUndefined();
    expect(await managedCheckpointDirectories(chapterDirectory(root))).toEqual(
      [],
    );
  });
});

async function createLibrary(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mgt-checkpoint-store-"));
  tempDirs.push(root);
  const work: LibraryWork = {
    id: "work-a",
    title: "Work",
    chapterOrder: ["chapter-a"],
    createdAt: TS,
    updatedAt: TS,
  };
  const pages = ["page-a", "page-b"].map((pageId) =>
    makePage(pageId, join(chapterDirectory(root), "pages", `${pageId}.png`)),
  );
  const chapter: LibraryChapter = {
    id: "chapter-a",
    workId: work.id,
    title: "Chapter",
    sourceKind: "images",
    status: "idle",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: TS,
    updatedAt: TS,
  };
  await mkdir(join(chapterDirectory(root), "pages"), { recursive: true });
  await writeJson(join(root, "index.json"), { workOrder: [work.id] });
  await writeJson(join(root, "works", work.id, "work.json"), work);
  await writeJson(chapterFile(root), chapter);
  return root;
}

async function loadLibrary(
  root: string,
): Promise<typeof import("../src/main/library")> {
  vi.resetModules();
  vi.doMock("electron", () => ({ app: { isPackaged: false } }));
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({
      isPackaged: false,
      repoRoot: root,
      executableDir: root,
      resourcesDir: root,
      dataRoot: root,
      settingsPath: join(root, "settings.json"),
      libraryDir: root,
      logsDir: join(root, "logs"),
      logFile: join(root, "logs", "app.log"),
      runtimeDir: join(process.cwd(), "src", "main", "runtime"),
      toolsDir: join(root, "tools"),
      llamaRuntimeDir: join(root, "tools", "llama"),
      llamaServerPath: join(root, "tools", "llama", "llama-server.exe"),
    }),
  }));
  return import("../src/main/library");
}

function makeCheckpoint(
  page: Pick<LibraryPageRecord, "id"> &
    Parameters<typeof createPageRevision>[0],
  savedAt: string,
): PreparedTranslationCheckpoint {
  return {
    schemaVersion: 1,
    pipelineContractVersion: "whole-page-prepared-v1",
    pageId: page.id,
    inputRevision: createPageRevision(page),
    sourceLanguage: "ja",
    targetLanguage: "ko",
    blockMode: "auto",
    savedAt,
    translationDurationMs: 1200,
    prepared: {
      kind: "ready",
      resultKind: "completed",
      blocks: [],
      warnings: [],
      detail: "done",
    },
  };
}

function makePage(id: string, imagePath: string): LibraryPageRecord {
  return {
    id,
    name: `${id}.png`,
    imagePath,
    width: 1000,
    height: 1400,
    blocks: [],
    analysisStatus: "idle",
    createdAt: TS,
    updatedAt: TS,
  };
}

function makeBlock(id: string): LibraryPageRecord["blocks"][number] {
  return {
    id,
    type: "nonsolid",
    bbox: { x: 10, y: 10, w: 100, h: 80 },
    sourceText: "source",
    translatedText: "translated",
    confidence: 1,
    sourceDirection: "horizontal",
    renderDirection: "horizontal",
    fontSizePx: 20,
    lineHeight: 1.2,
    textAlign: "center",
    textColor: "#111111",
    backgroundColor: "#ffffff",
    opacity: 1,
  };
}

function requirePage(chapter: ChapterSnapshot, pageId: string) {
  const page = chapter.pages.find((candidate) => candidate.id === pageId);
  if (!page) throw new Error(`Expected page ${pageId}`);
  return page;
}

async function readChapter(root: string): Promise<LibraryChapter> {
  return JSON.parse(
    await readFile(chapterFile(root), "utf8"),
  ) as LibraryChapter;
}

function chapterDirectory(root: string): string {
  return join(root, "works", "work-a", "chapters", "chapter-a");
}

function chapterFile(root: string): string {
  return join(chapterDirectory(root), "chapter.json");
}

async function managedCheckpointDirectories(root: string): Promise<string[]> {
  return (await readdir(root, { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith(".translation-checkpoint-"),
    )
    .map((entry) => entry.name)
    .sort();
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
