import { describe, expect, it, vi } from "vitest";
import type {
  ChapterSnapshot,
  LibraryIndex,
  MangaPage,
} from "../src/shared/libraryTypes";
import type {
  ChapterStoryMemory,
  WorkStyleGuide,
} from "../src/shared/workContextTypes";

import {
  buildWorkContextUsage,
  buildWorkContextUsageForGuide,
  countTextMentions,
  type WorkContextUsageRepository,
} from "../src/main/workContextUsage";

const TS = "2026-01-01T00:00:00.000Z";

function makeRepository(): WorkContextUsageRepository {
  const library: LibraryIndex = {
    workOrder: ["work-1"],
    works: [
      {
        id: "work-1",
        title: "작품",
        chapterOrder: ["chapter-1"],
        chapters: [
          {
            id: "chapter-1",
            workId: "work-1",
            title: "1화",
            status: "completed",
            pageCount: 2,
            createdAt: TS,
            updatedAt: TS,
          },
        ],
        createdAt: TS,
        updatedAt: TS,
      },
    ],
  };
  const guide: WorkStyleGuide = {
    schemaVersion: 1,
    workId: "work-1",
    glossary: [
      {
        id: "hero",
        source: "勇者",
        target: "용사",
        category: "term",
        aliases: ["ゆうしゃ"],
        enabled: true,
        createdAt: TS,
        updatedAt: TS,
      },
    ],
    characters: [
      {
        id: "aria",
        displayName: "아리아",
        sourceNames: ["アリア"],
        targetName: "아리아",
        speechStyle: "neutral",
        enabled: true,
        createdAt: TS,
        updatedAt: TS,
      },
    ],
    rules: {
      honorifics: "preserve",
      sfxMode: "translate",
      defaultTone: "natural_korean",
    },
    createdAt: TS,
    updatedAt: TS,
  };
  const chapter: ChapterSnapshot = {
    id: "chapter-1",
    workId: "work-1",
    title: "1화",
    sourceKind: "images",
    status: "completed",
    pageOrder: ["page-1", "page-2"],
    pages: [
      makePage("page-1", "001.png", "勇者と勇者、アリア", "aria"),
      makePage("page-2", "002.png", "ゆうしゃが現れた"),
    ],
    createdAt: TS,
    updatedAt: TS,
  };
  const memory: ChapterStoryMemory = {
    schemaVersion: 1,
    workId: "work-1",
    chapterId: "chapter-1",
    pages: [
      {
        pageId: "page-2",
        pageName: "002.png",
        pageIndex: 99,
        sourceDigest: "",
        translatedDigest: "",
        summary: "",
        characterIds: ["aria"],
        updatedAt: TS,
      },
      {
        pageId: "deleted-page",
        pageName: "deleted.png",
        pageIndex: 2,
        sourceDigest: "",
        translatedDigest: "",
        summary: "",
        glossaryEntryIds: ["hero"],
        characterIds: ["aria"],
        updatedAt: TS,
      },
    ],
    updatedAt: TS,
  };
  return {
    listLibrary: vi.fn(async () => library),
    getWorkStyleGuide: vi.fn(async () => guide),
    openChapter: vi.fn(async () => chapter),
    getChapterStoryMemory: vi.fn(async () => memory),
  };
}

describe("work context usage", () => {
  it("derives unique-page counts from live pages without duplicate accumulation", async () => {
    const repository = makeRepository();
    const first = await buildWorkContextUsage("work-1", repository);
    const second = await buildWorkContextUsage("work-1", repository);

    expect(first).toEqual(second);
    expect(first.glossary).toEqual([
      expect.objectContaining({
        id: "hero",
        pageCount: 2,
        mentionCount: 3,
        lastSeen: expect.objectContaining({ pageId: "page-2", pageIndex: 1 }),
      }),
    ]);
    expect(first.characters).toEqual([
      expect.objectContaining({
        id: "aria",
        pageCount: 2,
        mentionCount: 1,
        lastSeen: expect.objectContaining({ pageId: "page-2", pageIndex: 1 }),
      }),
    ]);
    expect(repository.openChapter).toHaveBeenCalledTimes(2);
    expect(repository.getChapterStoryMemory).toHaveBeenCalledTimes(2);
  });

  it("checks the library and guide but skips episode files with no terms or people", async () => {
    const repository = makeRepository();
    const guide = await repository.getWorkStyleGuide("work-1");
    guide.glossary = [];
    guide.characters = [];
    vi.mocked(repository.getWorkStyleGuide).mockClear();

    await expect(buildWorkContextUsage("work-1", repository)).resolves.toEqual({
      workId: "work-1",
      glossary: [],
      characters: [],
    });
    expect(repository.getWorkStyleGuide).toHaveBeenCalledWith("work-1");
    expect(repository.listLibrary).toHaveBeenCalledTimes(1);
    expect(repository.openChapter).not.toHaveBeenCalled();
    expect(repository.getChapterStoryMemory).not.toHaveBeenCalled();
    vi.mocked(repository.listLibrary).mockRejectedValueOnce(
      new Error("invalid library"),
    );
    await expect(buildWorkContextUsage("work-1", repository)).rejects.toThrow(
      "invalid library",
    );
  });

  it("keeps the latest chapter and page by library order when the first episode finishes last", async () => {
    const repository = makeRepository();
    const work = (await repository.listLibrary()).works[0];
    work.chapterOrder.push("chapter-2");
    work.chapters.push({ ...work.chapters[0], id: "chapter-2", title: "2화" });
    const original = await repository.openChapter("chapter-1");
    const memory = await repository.getChapterStoryMemory("chapter-1");
    const completed: string[] = [];
    repository.openChapter = async (id) => {
      if (id === "chapter-1")
        await new Promise<void>((resolve) => setImmediate(resolve));
      completed.push(id);
      return { ...original, id, title: id === "chapter-1" ? "1화" : "2화" };
    };
    repository.getChapterStoryMemory = async (chapterId) => ({
      ...memory,
      chapterId,
    });
    const usage = await buildWorkContextUsage("work-1", repository);

    expect(completed).toEqual(["chapter-2", "chapter-1"]);
    const lastSeen = {
      chapterId: "chapter-2",
      chapterTitle: "2화",
      chapterIndex: 1,
      pageId: "page-2",
      pageName: "002.png",
      pageIndex: 1,
    };
    expect(usage.glossary).toEqual([
      { id: "hero", pageCount: 4, mentionCount: 6, lastSeen },
    ]);
    expect(usage.characters).toEqual([
      { id: "aria", pageCount: 4, mentionCount: 2, lastSeen },
    ]);
  });

  it("keeps memory-only terms and speakers independent of written mentions", async () => {
    const repository = makeRepository();
    const guide = await repository.getWorkStyleGuide("work-1");
    delete guide.glossary[0].aliases;
    const chapter = await repository.openChapter("chapter-1");
    chapter.pages[0].blocks[0].sourceText = "  ";
    chapter.pages[1].blocks[0].sourceText = "ゆうしゃ";
    const memory = await repository.getChapterStoryMemory("chapter-1");
    memory.pages[0].glossaryEntryIds = ["hero"];
    memory.pages[0].characterIds = [];
    const result = await buildWorkContextUsage("work-1", repository);
    expect(result.glossary[0]).toMatchObject({
      pageCount: 1,
      mentionCount: 0,
      lastSeen: { pageId: "page-2" },
    });
    expect(result.characters[0]).toMatchObject({
      pageCount: 1,
      mentionCount: 0,
      lastSeen: { pageId: "page-1" },
    });
  });

  it("propagates repository failures instead of fabricating empty usage", async () => {
    const repository = makeRepository();
    repository.openChapter = vi.fn(async () => {
      throw new Error("chapter read failed");
    });

    await expect(buildWorkContextUsage("work-1", repository)).rejects.toThrow(
      "chapter read failed",
    );
  });

  it("returns empty usage when the requested work is no longer in the library", async () => {
    const repository = makeRepository();

    await expect(
      buildWorkContextUsage("missing-work", repository),
    ).resolves.toEqual({
      workId: "missing-work",
      glossary: [{ id: "hero", pageCount: 0, mentionCount: 0 }],
      characters: [{ id: "aria", pageCount: 0, mentionCount: 0 }],
    });
    expect(repository.openChapter).not.toHaveBeenCalled();
    expect(repository.getChapterStoryMemory).not.toHaveBeenCalled();
  });

  it("measures an unsaved guide snapshot without reading the stored guide", async () => {
    const repository = makeRepository();
    const draftGuide = await repository.getWorkStyleGuide("work-1");
    vi.mocked(repository.getWorkStyleGuide).mockClear();

    const usage = await buildWorkContextUsageForGuide(
      "work-1",
      draftGuide,
      repository,
    );

    expect(usage.glossary[0]).toMatchObject({ id: "hero", mentionCount: 3 });
    expect(repository.getWorkStyleGuide).not.toHaveBeenCalled();
  });

  it("normalizes text and avoids double-counting overlapping aliases", () => {
    expect(countTextMentions("ＡＢＣ abc", ["abc", "ab"])).toBe(2);
    expect(countTextMentions("勇者勇者", ["勇者"])).toBe(2);
    expect(
      countTextMentions("悪役令嬢の 父親に転生 妻と娘を溺愛 します", [
        "悪役令嬢の父親に転生妻と娘を溺愛します",
      ]),
    ).toBe(1);
  });
});

function makePage(
  id: string,
  name: string,
  sourceText: string,
  speakerId?: string,
): MangaPage {
  return {
    id,
    name,
    imagePath: `C:\\library\\${name}`,
    dataUrl: "data:image/png;base64,AA==",
    width: 100,
    height: 100,
    blocks: [
      {
        id: `${id}-block`,
        type: "nonsolid",
        bbox: { x: 0, y: 0, w: 1, h: 1 },
        sourceText,
        translatedText: "",
        confidence: 1,
        sourceDirection: "horizontal",
        renderDirection: "horizontal",
        fontSizePx: 16,
        lineHeight: 1.2,
        textAlign: "left",
        textColor: "#000000",
        backgroundColor: "#ffffff",
        opacity: 1,
        speakerId,
      },
    ],
    analysisStatus: "completed",
    createdAt: TS,
    updatedAt: TS,
  };
}
