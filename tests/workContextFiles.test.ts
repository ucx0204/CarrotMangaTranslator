import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TranslationOptions } from "../src/main/appSettings";
import type { LibraryChapter, LibraryWork } from "../src/shared/libraryTypes";
import { applyWorkContextResearchOperations } from "../src/shared/workContextResearchProposal";
import type { WorkContextResearchOperation } from "../src/shared/workContextResearchTypes";

const tempDirs: string[] = [];

describe("work context files", () => {
  afterEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("keeps chapter order, selected pages and the last successful guide across short, empty and failed analyses", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    const { runSequentialWorkAnalysis } =
      await import("../src/main/workContextSequentialAnalysis");
    const { projectWorkTextChapter } =
      await import("../src/main/workContextAnalysisPrompt");
    const { createEmptyCounts } =
      await import("../src/main/workContextAiMergeUtils");
    const { tMain } = await import("../src/main/i18n");
    const ids = ["chapter-a", "chapter-b", "chapter-c", "chapter-d"];
    await seedLibrary(rootDir, ids);
    const snapshots = await Promise.all(
      ids.map((id) => library.openChapter(id)),
    );
    const chapters = snapshots.map(projectWorkTextChapter);
    for (const chapter of chapters) {
      if (chapter.id === "chapter-b") continue;
      for (const page of chapter.pages)
        page.blocks.push({
          sourceText: chapter.id + "原".repeat(220),
          translatedText: "번역",
        });
    }
    const dispose = vi.fn(async () => undefined);
    const handle = {
      baseUrl: "http://127.0.0.1:1",
      child: null,
      startedByScript: false,
    };
    const startEndpointSession = vi.fn(async () => ({ handle, dispose }));
    const seen = vi.fn();
    const guide = await library.getWorkStyleGuide("work-1");
    const firstSaved = "2026-01-02T00:00:00.000Z";
    const lastSaved = "2026-01-03T00:00:00.000Z";
    const memory = await library.getChapterStoryMemory("chapter-a");
    const result = await runSequentialWorkAnalysis({
      workId: "work-1",
      guide,
      chapters,
      maxInputChars: 475,
      request: { chapterId: "chapter-a", scope: "work" },
      options: {
        sourceLanguage: "ja",
        targetLanguage: "ko",
      } as TranslationOptions,
      startEndpointSession,
      runChapterAnalysis: async ({
        request,
        selection,
        guide: current,
        endpoint,
      }) => {
        const id = request.chapterId;
        seen(
          request,
          current.updatedAt,
          selection.basePages.map((page) => page.chapterId),
          endpoint,
        );
        if (id === "chapter-c") throw new Error("analysis unavailable");
        return {
          styleGuide: {
            ...current,
            updatedAt: id === "chapter-a" ? firstSaved : lastSaved,
          },
          storyMemory: { ...memory, chapterId: id },
          coverage: selection.coverage,
          counts: {
            ...createEmptyCounts(),
            pageSummariesUpserted: selection.basePages.length,
          },
          warnings: selection.coverage.truncated
            ? ["partial", "check", "check"]
            : [],
        };
      },
    });
    expect(seen.mock.calls).toEqual(
      ["chapter-a", "chapter-c", "chapter-d"].map((id, index) => [
        { chapterId: id, scope: "chapter" },
        index === 0 ? guide.updatedAt : firstSaved,
        [id],
        handle,
      ]),
    );
    expect(result.coverage).toMatchObject({
      totalChapters: 4,
      totalPages: 6,
      includedChapters: 3,
      includedPages: 3,
      truncated: true,
    });
    expect(result.styleGuide.updatedAt).toBe(lastSaved);
    expect(result.storyMemory.chapterId).toBe("chapter-a");
    expect(result.counts.pageSummariesUpserted).toBe(2);
    expect(result.warnings).toEqual([
      tMain("workContext.warnings.chaptersTruncated", { count: 1 }),
      tMain("workContext.warnings.prefixed", {
        chapter: "1화",
        warning: "check",
      }),
      tMain("workContext.warnings.chapterNoText", { chapter: "2화" }),
      tMain("workContext.warnings.chapterFailed", { chapter: "3화" }),
      tMain("workContext.warnings.chaptersFailed", { count: 1 }),
    ]);
    expect(startEndpointSession).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("returns defaults when files are missing and persists style guide/story memory", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);

    const defaultGuide = await library.getWorkStyleGuide("work-1");
    expect(defaultGuide.workId).toBe("work-1");
    expect(defaultGuide.glossary).toEqual([]);

    const savedGuide = await library.saveWorkStyleGuide({
      ...defaultGuide,
      glossary: [
        {
          id: "glossary-1",
          source: "魔王",
          target: "마왕",
          category: "term",
          enabled: true,
          createdAt: defaultGuide.createdAt,
          updatedAt: defaultGuide.updatedAt,
        },
      ],
    });
    expect(
      (await library.getWorkStyleGuide("work-1")).glossary[0]?.target,
    ).toBe(savedGuide.glossary[0]?.target);

    const defaultMemory = await library.getChapterStoryMemory("chapter-a");
    expect(defaultMemory.chapterId).toBe("chapter-a");
    expect(defaultMemory.pages).toEqual([]);

    const savedMemory = await library.saveChapterStoryMemory({
      ...defaultMemory,
      pages: [
        {
          pageId: "page-a",
          pageName: "001.png",
          pageIndex: 0,
          sourceDigest: "こんにちは",
          translatedDigest: "안녕",
          summary: "인사",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(
      (await library.getChapterStoryMemory("chapter-a")).pages[0]?.summary,
    ).toBe(savedMemory.pages[0]?.summary);
  });

  it.each([false, true])(
    "saves a research draft with selected operations: %s, preserving real conflicts",
    async (selected) => {
      const rootDir = await createTempLibrary();
      const library = await loadLibrary(rootDir);
      await seedLibrary(rootDir);
      const initial = await library.saveWorkStyleGuide(
        await library.getWorkStyleGuide("work-1"),
      );
      const operation: WorkContextResearchOperation = {
        id: "research-1",
        entity: "glossary",
        action: "add",
        reason: "official spelling",
        confidence: "high",
        selectedByDefault: true,
        evidence: { pageCount: 1, mentionCount: 1 },
        sources: [],
        after: {
          id: "term-1",
          source: "魔王",
          target: "마왕",
          category: "term",
          enabled: true,
          createdAt: initial.createdAt,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      const manualDraft = {
        ...initial,
        rules: { ...initial.rules, defaultTone: "literal" as const },
      };
      const draft = applyWorkContextResearchOperations(
        manualDraft,
        selected ? [operation] : [],
      );
      const saved = await library.saveWorkStyleGuide(draft, draft.updatedAt);
      expect(await library.getWorkStyleGuide("work-1")).toEqual(saved);
      expect(saved.rules.defaultTone).toBe("literal");
      expect(saved.glossary).toEqual(selected ? [operation.after] : []);
      expect(saved.updatedAt).not.toBe(initial.updatedAt);
      const repeated = applyWorkContextResearchOperations(saved, []);
      const latest = await library.saveWorkStyleGuide(
        repeated,
        repeated.updatedAt,
      );
      const staleDraft = applyWorkContextResearchOperations(saved, []);
      await expect(
        library.saveWorkStyleGuide(staleDraft, staleDraft.updatedAt),
      ).rejects.toThrow("CONTEXT_SAVE_CONFLICT");
      expect(await library.getWorkStyleGuide("work-1")).toEqual(latest);
      expect(staleDraft).toEqual(saved);
    },
  );

  it("rejects stale manual context saves after an automatic update, including same-clock writes", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);
    const initial = await library.getWorkStyleGuide("work-1");
    const first = await library.saveWorkStyleGuide(initial, initial.updatedAt);
    const next = await library.saveWorkStyleGuide({
      ...first,
      rules: { ...first.rules, defaultTone: "literal" },
    });
    expect(next.updatedAt).not.toBe(first.updatedAt);
    await expect(
      library.saveWorkStyleGuide(first, first.updatedAt),
    ).rejects.toThrow("CONTEXT_SAVE_CONFLICT");
    expect(await library.getWorkStyleGuide("work-1")).toEqual(next);
    const original = await library.getChapterStoryMemory("chapter-a");
    const saved = await library.saveChapterStoryMemory(
      original,
      original.updatedAt,
    );
    const updated = await library.saveChapterStoryMemory({
      ...saved,
      aiAnalyzedAt: "2026-01-01T00:00:00.000Z",
    });
    await expect(
      library.saveChapterStoryMemory(saved, saved.updatedAt),
    ).rejects.toThrow("CONTEXT_SAVE_CONFLICT");
    expect(await library.getChapterStoryMemory("chapter-a")).toEqual(updated);
  });

  it("persists a user-confirmed research title without renaming the work or changing the guide", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);
    const guideBefore = await library.saveWorkStyleGuide(
      await library.getWorkStyleGuide("work-1"),
    );

    await expect(library.getWorkResearchTitle("work-1")).resolves.toBeNull();
    const saved = await library.saveWorkResearchTitle({
      workId: "work-1",
      researchTitle: "  웹에서 찾을 정확한 작품명  ",
    });

    expect(saved.researchTitle).toBe("웹에서 찾을 정확한 작품명");
    await expect(library.getWorkResearchTitle("work-1")).resolves.toEqual(
      saved,
    );
    expect(await library.getWorkStyleGuide("work-1")).toEqual(guideBefore);
    expect((await library.listLibrary()).works[0]?.title).toBe("원본 작품");
  });

  it("rejects excessive glossary entries and mismatched story memory locations", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);
    const guide = await library.getWorkStyleGuide("work-1");
    const entries = Array.from({ length: 1001 }, (_, index) => ({
      id: `glossary-${index}`,
      source: `源${index}`,
      target: `번역${index}`,
      category: "term" as const,
      enabled: true,
      createdAt: guide.createdAt,
      updatedAt: guide.updatedAt,
    }));

    await expect(
      library.saveWorkStyleGuide({ ...guide, glossary: entries }),
    ).rejects.toThrow(/style-guide|형식|glossary/);

    const memory = await library.getChapterStoryMemory("chapter-a");
    await expect(
      library.saveChapterStoryMemory({ ...memory, workId: "other-work" }),
    ).rejects.toThrow(/스토리 메모리/);
  });

  it("reindexes story memory on page reorder and removes deleted page memory", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);
    const memory = await library.getChapterStoryMemory("chapter-a");
    await library.saveChapterStoryMemory({
      ...memory,
      pages: ["page-a", "page-b", "page-c"].map((pageId, pageIndex) => ({
        pageId,
        pageName: `${String(pageIndex + 1).padStart(3, "0")}.png`,
        pageIndex,
        sourceDigest: `source-${pageId}`,
        translatedDigest: `translated-${pageId}`,
        summary: `summary-${pageId}`,
        updatedAt: "2026-01-01T00:00:00.000Z",
      })),
    });

    await library.reorderPages("chapter-a", ["page-c", "page-a", "page-b"]);
    expect(
      (await library.getChapterStoryMemory("chapter-a")).pages.map((page) => [
        page.pageId,
        page.pageIndex,
      ]),
    ).toEqual([
      ["page-c", 0],
      ["page-a", 1],
      ["page-b", 2],
    ]);

    await library.deletePage("chapter-a", "page-a");
    expect(
      (await library.getChapterStoryMemory("chapter-a")).pages.map((page) => [
        page.pageId,
        page.pageIndex,
      ]),
    ).toEqual([
      ["page-c", 0],
      ["page-b", 1],
    ]);
  });

  it("resets terms and story memory for every chapter without changing pages or rules", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir, ["chapter-a", "chapter-b"]);
    const guide = await library.getWorkStyleGuide("work-1");
    const customRules = {
      honorifics: "preserve" as const,
      sfxMode: "note" as const,
      defaultTone: "literal" as const,
    };
    await library.saveWorkStyleGuide({
      ...guide,
      rules: customRules,
      glossary: [
        {
          id: "term-1",
          source: "魔王",
          target: "마왕",
          category: "term",
          enabled: true,
          createdAt: guide.createdAt,
          updatedAt: guide.updatedAt,
        },
      ],
      characters: [
        {
          id: "character-1",
          displayName: "마왕",
          sourceNames: ["魔王"],
          targetName: "마왕",
          speechStyle: "rough",
          note: "용사와 적대 관계",
          enabled: true,
          createdAt: guide.createdAt,
          updatedAt: guide.updatedAt,
        },
      ],
    });
    for (const [chapterId, pageId] of [
      ["chapter-a", "page-a"],
      ["chapter-b", "chapter-b-page-a"],
    ] as const) {
      const memory = await library.getChapterStoryMemory(chapterId);
      await library.saveChapterStoryMemory({
        ...memory,
        aiAnalyzedAt: "2026-01-02T00:00:00.000Z",
        pages: [
          {
            pageId,
            pageName: "001.png",
            pageIndex: 0,
            sourceDigest: "source",
            translatedDigest: "translated",
            summary: "story",
            visualSummary: "visual",
            visualSummarySource: "ai",
            glossaryEntryIds: ["term-1"],
            characterIds: ["character-1"],
            updatedAt: "2026-01-02T00:00:00.000Z",
          },
        ],
      });
    }
    const chapterBeforeReset = await library.openChapter("chapter-a");

    const result = await library.resetWorkContext("chapter-a");

    expect(result.resetChapterCount).toBe(2);
    expect(result.storyMemory).toMatchObject({
      chapterId: "chapter-a",
      pages: [],
    });
    const resetGuide = await library.getWorkStyleGuide("work-1");
    expect(resetGuide.glossary).toEqual([]);
    expect(resetGuide.characters).toEqual([]);
    expect(resetGuide.rules).toEqual({
      ...customRules,
      prompt:
        "원문의 호칭과 경칭을 유지한다.\n효과음은 의미를 설명하는 형태로 옮긴다.\n원문의 표현과 의미를 살려 직역에 가깝게 번역한다.",
    });
    for (const chapterId of ["chapter-a", "chapter-b"]) {
      const memory = await library.getChapterStoryMemory(chapterId);
      expect(memory.pages).toEqual([]);
      expect(memory.aiAnalyzedAt).toBeUndefined();
    }
    expect(await library.openChapter("chapter-a")).toEqual(chapterBeforeReset);

    await expect(library.resetWorkContext("chapter-a")).resolves.toMatchObject({
      resetChapterCount: 2,
      storyMemory: { pages: [] },
    });
  });

  it("wraps malformed context JSON with the file name", async () => {
    const rootDir = await createTempLibrary();
    const library = await loadLibrary(rootDir);
    await seedLibrary(rootDir);
    await writeFile(
      join(rootDir, "works", "work-1", "style-guide.json"),
      "{ broken",
      "utf8",
    );

    await expect(library.getWorkStyleGuide("work-1")).rejects.toThrow(
      /style-guide\.json/,
    );
  });
});

async function createTempLibrary(): Promise<string> {
  const rootDir = await mkdtemp(join(tmpdir(), "manga-context-files-"));
  tempDirs.push(rootDir);
  return rootDir;
}

async function loadLibrary(
  rootDir: string,
): Promise<typeof import("../src/main/library")> {
  vi.resetModules();
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({
      isPackaged: false,
      repoRoot: rootDir,
      executableDir: rootDir,
      resourcesDir: rootDir,
      dataRoot: rootDir,
      settingsPath: join(rootDir, "settings.json"),
      libraryDir: rootDir,
      logsDir: join(rootDir, "logs"),
      logFile: join(rootDir, "logs", "app.log"),
      runtimeDir: join(rootDir, "runtime"),
      toolsDir: join(rootDir, "tools"),
      llamaRuntimeDir: join(rootDir, "tools", "llama"),
      llamaServerPath: join(rootDir, "tools", "llama", "llama-server.exe"),
    }),
  }));
  return import("../src/main/library");
}

async function seedLibrary(
  rootDir: string,
  chapterIds: string[] = ["chapter-a"],
): Promise<void> {
  const work: LibraryWork = {
    id: "work-1",
    title: "원본 작품",
    chapterOrder: chapterIds,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await writeJson(join(rootDir, "index.json"), { workOrder: ["work-1"] });
  await writeJson(join(rootDir, "works", "work-1", "work.json"), work);
  for (const [chapterIndex, chapterId] of chapterIds.entries()) {
    const pageIds =
      chapterId === "chapter-a"
        ? ["page-a", "page-b", "page-c"]
        : [`${chapterId}-page-a`];
    const chapter: LibraryChapter = {
      id: chapterId,
      workId: "work-1",
      title: `${chapterIndex + 1}화`,
      sourceKind: "folder",
      status: "completed",
      pageOrder: pageIds,
      pages: pageIds.map((id, index) => ({
        id,
        name: `${String(index + 1).padStart(3, "0")}.png`,
        imagePath: join(
          rootDir,
          "works",
          "work-1",
          "chapters",
          chapterId,
          "pages",
          `${String(index + 1).padStart(3, "0")}.png`,
        ),
        width: 100,
        height: 120,
        blocks: [],
        analysisStatus: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      })),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await mkdir(
      join(rootDir, "works", "work-1", "chapters", chapterId, "pages"),
      { recursive: true },
    );
    await Promise.all(
      chapter.pages.map((page) => writeFile(page.imagePath, "image", "utf8")),
    );
    await writeJson(
      join(rootDir, "works", "work-1", "chapters", chapterId, "chapter.json"),
      chapter,
    );
  }
}

async function writeJson(path: string, payload: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}
