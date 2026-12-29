import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("library startup load", () => {
  it("reads only the nearest two preceding chapter records in the same work's stored order", async () => {
    const { libraryDir, workIds, chapterIds } = await createLibraryFixture(1);
    const workId = workIds[0],
      first = chapterIds[0];
    const workDir = join(libraryDir, "works", workId);
    const path = join(workDir, "work.json");
    const work = JSON.parse(await readFile(path, "utf8"));
    const chapter = JSON.parse(
      await readFile(join(workDir, "chapters", first, "chapter.json"), "utf8"),
    );
    const second = randomUUID(),
      missing = randomUUID(),
      target = randomUUID();
    await mkdir(join(workDir, "chapters", second));
    await writeJson(join(workDir, "chapters", second, "chapter.json"), {
      ...chapter,
      id: second,
    });
    await writeJson(path, {
      ...work,
      chapterOrder: [first, second, missing, target],
    });
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const { readPrecedingChapters } =
      await import("../src/main/library/libraryReadFacade");
    await expect(readPrecedingChapters(randomUUID(), target)).resolves.toEqual(
      [],
    );
    await expect(readPrecedingChapters(workId, first)).resolves.toEqual([]);
    await expect(readPrecedingChapters(workId, randomUUID())).resolves.toEqual(
      [],
    );
    expect(
      (await readPrecedingChapters(workId, missing)).map((c) => c.id),
    ).toEqual([second, first]);
    expect(
      (await readPrecedingChapters(workId, target)).map((c) => c.id),
    ).toEqual([second]);
  });
  it("preserves unlisted work and chapter contents across startup cleanup", async () => {
    const { libraryDir, workIds, chapterIds } = await createLibraryFixture(1);
    const workDir = join(libraryDir, "works", workIds[0]);
    const workPath = join(workDir, "work.json");
    const work = JSON.parse(await readFile(workPath, "utf8"));
    await writeJson(workPath, { ...work, chapterOrder: [] });
    const image = join(workDir, "chapters", chapterIds[0], "original.png");
    await writeFile(image, "original bytes");
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const { cleanupLibraryOrphans } =
      await import("../src/main/library/libraryMutationFacade");
    await cleanupLibraryOrphans();
    expect(await readFile(image, "utf8")).toBe("original bytes");
    await writeJson(join(libraryDir, "index.json"), { workOrder: [] });
    await cleanupLibraryOrphans();
    expect(await readFile(image, "utf8")).toBe("original bytes");
  });

  it.each([
    {
      record: "work",
      change: { id: "other-work" },
      error: "작품 정보의 보관함 위치",
    },
    {
      record: "chapter",
      change: { workId: "other-work" },
      error: "화 정보의 보관함 위치",
    },
    {
      record: "chapter",
      change: { pageOrder: ["missing-page"] },
      error: "페이지 순서 정보",
    },
  ])(
    "keeps unlisted originals when startup encounters invalid $record metadata ($error)",
    async ({ record, change, error }) => {
      const { libraryDir, workIds, chapterIds } = await createLibraryFixture(1);
      const workDir = join(libraryDir, "works", workIds[0]);
      const chapterDir = join(workDir, "chapters", chapterIds[0]);
      const metadata =
        record === "work"
          ? join(workDir, "work.json")
          : join(chapterDir, "chapter.json");
      const damaged = {
        ...JSON.parse(await readFile(metadata, "utf8")),
        ...change,
      };
      await writeJson(metadata, damaged);
      const unlisted = join(libraryDir, "works", "unlisted");
      await mkdir(unlisted);
      const original = join(unlisted, "original.png");
      await writeFile(original, "original bytes");
      vi.doMock("../src/main/appPaths", () => ({
        getAppPaths: () => ({ libraryDir }),
      }));
      const { cleanupLibraryOrphans } =
        await import("../src/main/library/libraryMutationFacade");
      await expect(cleanupLibraryOrphans()).rejects.toThrow(error);
      expect(await readFile(original, "utf8")).toBe("original bytes");
      expect(JSON.parse(await readFile(metadata, "utf8"))).toEqual(damaged);
    },
  );

  it("returns every stored work and chapter in index order", async () => {
    const fixture = await createLibraryFixture(18, {
      includeMissingWorkReference: true,
    });
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
    }));
    const { listLibrary } =
      await import("../src/main/library/libraryReadFacade");

    const library = await listLibrary();

    expect(library.workOrder).toEqual(fixture.workIds);
    expect(library.works.map((work) => work.id)).toEqual(fixture.workIds);
    expect(library.works).toHaveLength(18);
    expect(library.works.flatMap((work) => work.chapters)).toHaveLength(18);
    expect(library.works.every((work) => work.chapters.length === 1)).toBe(
      true,
    );
  });

  it("invalidates loaded summaries on deletion, replacement and broken ownership", async () => {
    const { libraryDir, workIds, chapterIds } = await createLibraryFixture(1);
    const workId = workIds[0];
    const chapterId = chapterIds[0];
    const path = join(
      libraryDir,
      "works",
      workId,
      "chapters",
      chapterId,
      "chapter.json",
    );
    const chapter = JSON.parse(await readFile(path, "utf8"));
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const { listLibrary } =
      await import("../src/main/library/libraryReadFacade");

    const titles = async () =>
      (await listLibrary()).works[0].chapters.map((item) => item.title);
    expect(await titles()).toEqual([chapter.title]);
    await rm(path);
    expect(await titles()).toEqual([]);
    await writeJson(path, { ...chapter, title: "새 제목" });
    expect(await titles()).toEqual(["새 제목"]);
    await writeJson(path, { ...chapter, id: randomUUID() });
    await expect(titles()).rejects.toThrow("화 파일 ID와 저장 경로");
    await writeJson(path, { ...chapter, workId: randomUUID() });
    await expect(titles()).rejects.toThrow("화 파일의 작품 ID와 저장 경로");
    await writeJson(path, chapter);
    expect(await titles()).toEqual([chapter.title]);
  });

  it("finds the first indexed owner and returns null for a missing chapter", async () => {
    const fixture = await createLibraryFixture(3, {
      shareChapterId: true,
    });
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
    }));
    const { findChapterLocation } =
      await import("../src/main/libraryStore/libraryFiles");

    await expect(
      findChapterLocation(fixture.chapterIds[0] ?? ""),
    ).resolves.toEqual({
      workId: fixture.workIds[0],
      chapterId: fixture.chapterIds[0],
    });
    await expect(findChapterLocation(randomUUID())).resolves.toBeNull();
  });

  it("keeps a chapter visible when only its page payload is corrupt", async () => {
    const fixture = await createLibraryFixture(2);
    const workId = fixture.workIds[0];
    const chapterId = fixture.chapterIds[0];
    if (!workId || !chapterId) {
      throw new Error("Expected the first fixture chapter");
    }
    const pageId = randomUUID();
    await writeJson(
      join(
        fixture.libraryDir,
        "works",
        workId,
        "chapters",
        chapterId,
        "chapter.json",
      ),
      {
        id: chapterId,
        workId,
        title: "Visible damaged chapter",
        sourceKind: "images",
        status: "failed",
        pageOrder: [pageId],
        pages: [{ id: pageId, invalidPagePayload: true }],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    );
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
    }));
    const { listLibrary, openChapter } =
      await import("../src/main/library/libraryReadFacade");

    const library = await listLibrary();

    expect(library.works).toHaveLength(2);
    expect(library.works[0]?.chapters[0]).toMatchObject({
      id: chapterId,
      pageCount: 1,
      status: "failed",
      title: "Visible damaged chapter",
    });
    await expect(openChapter(chapterId)).rejects.toThrow(
      /보관함 파일 형식이 올바르지 않습니다/,
    );
  });

  it("derives a completed summary from pages instead of trusting a stale partial flag", async () => {
    const fixture = await createLibraryFixture(1);
    const workId = fixture.workIds[0];
    const chapterId = fixture.chapterIds[0];
    if (!workId || !chapterId) {
      throw new Error("Expected a fixture chapter");
    }
    const pageId = randomUUID();
    const timestamp = "2026-01-01T00:00:00.000Z";
    await writeJson(
      join(
        fixture.libraryDir,
        "works",
        workId,
        "chapters",
        chapterId,
        "chapter.json",
      ),
      {
        id: chapterId,
        workId,
        title: "Stale partial chapter",
        sourceKind: "images",
        status: "partial",
        pageOrder: [pageId],
        pages: [
          {
            id: pageId,
            name: "001.png",
            imagePath: join(
              fixture.libraryDir,
              "works",
              workId,
              "chapters",
              chapterId,
              "images",
              "001.png",
            ),
            width: 1200,
            height: 1800,
            blocks: [],
            analysisStatus: "completed",
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    );
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
    }));
    const { listLibrary, openChapter } =
      await import("../src/main/library/libraryReadFacade");

    const library = await listLibrary();
    const chapter = await openChapter(chapterId);

    expect(library.works[0]?.chapters[0]?.status).toBe("completed");
    expect(chapter.status).toBe("completed");
  });
});

type LibraryFixture = {
  chapterIds: string[];
  libraryDir: string;
  workIds: string[];
};

async function createLibraryFixture(
  workCount: number,
  options: {
    includeMissingWorkReference?: boolean;
    shareChapterId?: boolean;
  } = {},
): Promise<LibraryFixture> {
  const root = await mkdtemp(join(tmpdir(), "manga-library-startup-"));
  temporaryRoots.push(root);
  const workIds = Array.from({ length: workCount }, () => randomUUID());
  const sharedChapterId = options.shareChapterId ? randomUUID() : null;
  const chapterIds = workIds.map(() => sharedChapterId ?? randomUUID());
  const createdAt = "2026-01-01T00:00:00.000Z";
  await Promise.all(
    workIds.map(async (workId, index) => {
      const chapterId = chapterIds[index];
      if (!chapterId) {
        throw new Error(`Missing chapter id for fixture work ${workId}`);
      }
      const workRoot = join(root, "works", workId);
      const chapterRoot = join(workRoot, "chapters", chapterId);
      await mkdir(chapterRoot, { recursive: true });
      await Promise.all([
        writeJson(join(workRoot, "work.json"), {
          id: workId,
          title: `Work ${index + 1}`,
          chapterOrder: [chapterId],
          createdAt,
          updatedAt: createdAt,
        }),
        writeJson(join(chapterRoot, "chapter.json"), {
          id: chapterId,
          workId,
          title: `Chapter ${index + 1}`,
          sourceKind: "images",
          status: "idle",
          pageOrder: [],
          pages: [],
          createdAt,
          updatedAt: createdAt,
        }),
      ]);
    }),
  );
  const workOrder = options.includeMissingWorkReference
    ? [workIds[0], randomUUID(), ...workIds.slice(1)]
    : workIds;
  await writeJson(join(root, "index.json"), { workOrder });
  return { chapterIds, libraryDir: root, workIds };
}

function writeJson(path: string, payload: unknown): Promise<void> {
  return writeFile(path, `${JSON.stringify(payload)}\n`, "utf8");
}

it("opens a known owner without scanning other work files, and rejects stale ownership", async () => {
  const fixture = await createLibraryFixture(3);
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
  }));
  const { openChapter } = await import("../src/main/library/libraryReadFacade");
  const [chapterId, , otherChapterId] = fixture.chapterIds;
  const [workId, otherWorkId] = fixture.workIds;
  if (!chapterId || !otherChapterId || !workId || !otherWorkId)
    throw new Error("Missing fixture ids");
  // An unrelated corrupt work must not be read on a known-owner navigation path.
  await writeFile(
    join(fixture.libraryDir, "works", otherWorkId, "work.json"),
    "invalid JSON",
  );
  await expect(openChapter(chapterId, workId)).resolves.toMatchObject({
    id: chapterId,
    workId,
  });
  await expect(openChapter(otherChapterId, workId)).rejects.toThrow(
    "열려는 화를 찾지 못했습니다.",
  );
  await writeJson(join(fixture.libraryDir, "index.json"), { workOrder: [] });
  await expect(openChapter(chapterId, workId)).rejects.toThrow(
    "열려는 화를 찾지 못했습니다.",
  );
});

it("projects display metadata in page order and never returns block artwork", async () => {
  const fixture = await createLibraryFixture(1);
  const workId = fixture.workIds[0];
  const chapterId = fixture.chapterIds[0];
  const pageId = randomUUID();
  const timestamp = "2026-01-01T00:00:00.000Z";
  const imagePath = join(
    fixture.libraryDir,
    "works",
    workId,
    "chapters",
    chapterId,
    "images",
    "001.png",
  );
  await writeJson(
    join(
      fixture.libraryDir,
      "works",
      workId,
      "chapters",
      chapterId,
      "chapter.json",
    ),
    {
      id: chapterId,
      workId,
      title: "metadata",
      sourceKind: "images",
      status: "idle",
      pageOrder: [pageId],
      pages: [
        {
          id: pageId,
          name: "001.png",
          imagePath,
          width: 100,
          height: 200,
          blocks: [],
          analysisStatus: "idle",
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({ libraryDir: fixture.libraryDir }),
  }));
  const { getChapterPageMetadata } =
    await import("../src/main/library/libraryReadFacade");
  const pages = await getChapterPageMetadata(workId, chapterId);
  expect(pages).toEqual([
    {
      autoErase: "empty",
      id: pageId,
      name: "001.png",
      imagePath,
      width: 100,
      height: 200,
      analysisStatus: "idle",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ]);
  expect(pages[0]).not.toHaveProperty("blocks");
  expect(pages[0]).not.toHaveProperty("dataUrl");
  await expect(
    getChapterPageMetadata(randomUUID(), chapterId),
  ).rejects.toThrow();
});
