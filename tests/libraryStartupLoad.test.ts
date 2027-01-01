import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

  it("shows healthy records beside unreadable work and chapter files without changing the strict reader (#233)", async () => {
    const { libraryDir, workIds, chapterIds } = await createLibraryFixture(3);
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({
        libraryDir,
        logFile: join(libraryDir, "warnings.log"),
      }),
    }));
    const { listLibrary } =
      await import("../src/main/library/libraryReadFacade");
    const work = join(libraryDir, "works", workIds[0], "work.json");
    const chapter = join(
      libraryDir,
      "works",
      workIds[1],
      "chapters",
      chapterIds[1],
      "chapter.json",
    );
    const index = join(libraryDir, "index.json");
    const [savedWork, savedChapter, savedIndex] = await Promise.all(
      [work, chapter, index].map((path) => readFile(path, "utf8")),
    );
    await writeFile(work, "{");
    await writeJson(chapter, {
      ...JSON.parse(savedChapter),
      workId: workIds[0],
    });
    const [result] = await Promise.all([
      listLibrary("display"),
      expect(listLibrary()).rejects.toThrow(),
    ]);
    expect(result.workOrder).toEqual(workIds.slice(1));
    expect(result.works[0]).toMatchObject({
      chapterOrder: [chapterIds[1]],
      chapters: [],
    });
    expect(result.works[1].chapters[0].id).toBe(chapterIds[2]);
    expect(await readFile(index, "utf8")).toBe(savedIndex);
    expect(await readFile(work, "utf8")).toBe("{");
    await writeFile(work, "\ufeff" + savedWork);
    await writeFile(chapter, "\ufeff" + savedChapter);
    const scan = vi
      .spyOn(
        await import("../src/main/runtimeSupport/nativeRaster"),
        "tryChapterBlockRanges",
      )
      .mockImplementationOnce(() => {
        throw new Error("Native projection unavailable");
      });
    expect(
      (await listLibrary("display")).works.flatMap((item) =>
        item.chapters.map((row) => row.id),
      ),
    ).toEqual(chapterIds);
    expect(scan).toHaveBeenCalled();
    scan.mockRestore();
    await writeFile(index, "{");
    await expect(listLibrary("display")).rejects.toThrow();
  });

  it("recovers only unique original IDs in the current chapter, including copied and renamed files (#233)", async () => {
    const {
      libraryDir,
      workIds: [workId],
      chapterIds: [chapterId],
    } = await createLibraryFixture(1);
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const { readChapterFile, writeChapterFile } =
      await import("../src/main/libraryStore/libraryFiles");
    const { openChapter } =
      await import("../src/main/library/libraryReadFacade");
    const dir = join(libraryDir, "works", workId, "chapters", chapterId);
    const file = join(dir, "chapter.json");
    const entry = JSON.parse(await readFile(file, "utf8"));
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const originals = ids.map((id, i) =>
      join(dir, "pages", `00${i + 1}-${id}.jpg`),
    );
    const old = `C:\\old\\library\\works\\${workId}\\chapters\\${chapterId}\\pages`;
    const pages = ids.map((id, i) => ({
      id,
      name: `0${i}.jpg`,
      width: 15,
      height: 20,
      blocks: [],
      analysisStatus: "idle",
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      sourceRelativePath: "",
      sourceFileName: "",
      outputBaseName: "",
      imagePath: [`${old}\\001-${id}.jpg`, "", `${old}\\missing.jpg`][i],
    }));
    const stored = { ...entry, sourceKind: "folder", pages, pageOrder: ids };
    await mkdir(join(dir, "pages"));
    await writeJson(file, stored);
    await Promise.all(originals.map((name) => writeFile(name, "original")));
    const opened = await openChapter(chapterId, workId);
    expect(opened.pages.map((page) => page.imagePath)).toEqual(originals);
    expect(opened.pages[1].outputBaseName).toBeUndefined();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(stored);
    const checked = await readChapterFile(workId, chapterId);
    if (!checked) throw Error("Missing chapter");
    await writeChapterFile(checked);
    expect(JSON.parse(await readFile(file, "utf8")).pages[1].imagePath).toBe(
      originals[1],
    );
    await writeJson(file, stored);
    await writeFile(join(dir, "pages", `004-${ids[1]}.png`), "ambiguous");
    await expect(readChapterFile(workId, chapterId)).rejects.toThrow();
    await rm(originals[1]);
    await rm(join(dir, "pages", `004-${ids[1]}.png`));
    await mkdir(join(dir, "inpainted"));
    await writeFile(
      join(dir, "inpainted", basename(originals[1])),
      "not an original",
    );
    await expect(readChapterFile(workId, chapterId)).rejects.toThrow();
  });

  it("never searches a redirected pages directory for missing originals (#233)", async () => {
    const {
      libraryDir,
      workIds: [workId],
      chapterIds: [chapterId],
    } = await createLibraryFixture(1);
    const { restoreStoredPagePaths } =
      await import("../src/main/libraryStore/chapterImageRelocation");
    const root = join(libraryDir, "works");
    const dir = join(root, workId, "chapters", chapterId, "pages");
    const other = join(libraryDir, "outside");
    const id = randomUUID();
    const image = join(other, `001-${id}.jpg`);
    await mkdir(other);
    await writeFile(image, "different chapter");
    await symlink(
      other,
      dir,
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      const page = { id };
      await expect(
        restoreStoredPagePaths({ pages: [page] }, root, workId, chapterId),
      ).rejects.toThrow(/symlink/);
      expect(page).not.toHaveProperty("imagePath");
      await expect(
        restoreStoredPagePaths(
          { pages: Array(2001).fill(page) },
          root,
          workId,
          chapterId,
        ),
      ).resolves.toBeUndefined();
    } finally {
      await unlink(dir);
    }
    expect(await readFile(image, "utf8")).toBe("different chapter");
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

  it("shares ordered work reads across simultaneous chapters and bounds full payloads independently", async () => {
    const { libraryDir, chapterIds, workIds } = await createLibraryFixture(18, {
      includeMissingWorkReference: true,
    });
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const storage = await import("../src/main/libraryStore/storage");
    const { openChapter } =
      await import("../src/main/library/libraryReadFacade");
    const read = storage.readJsonFile;
    let active = 0,
      peak = 0;
    const observed = vi
      .spyOn(storage, "readJsonFile")
      .mockImplementation(async <T>(path: string, fallback?: T) => {
        if (basename(path) !== "chapter.json") return read(path, fallback);
        peak = Math.max(peak, ++active);
        try {
          return await read(path, fallback);
        } finally {
          active--;
        }
      });
    const count = (name: string) =>
      observed.mock.calls.filter(([file]) => basename(file) === name).length;
    try {
      const selected = [17, 0, 1, 14, 0, 3, 8].map((i) => chapterIds[i]);
      const chapters = await Promise.all(selected.map((id) => openChapter(id)));
      expect(chapters.map((chapter) => chapter.id)).toEqual(selected);
      expect(chapters[1]).not.toBe(chapters[4]);
      expect(count("index.json")).toBe(1);
      expect(count("work.json")).toBe(workIds.length + 1);
      expect(count("chapter.json")).toBe(selected.length);
      expect(peak).toBe(2);
      observed.mockClear();
      await openChapter(chapterIds[0]);
      expect(count("index.json")).toBe(1);
      expect(count("work.json")).toBeLessThan(workIds.length);
      await writeFile(
        join(
          libraryDir,
          "works",
          workIds[0],
          "chapters",
          chapterIds[0],
          "chapter.json",
        ),
        "{",
      );
      const next = await Promise.allSettled(
        chapterIds.slice(0, 5).map((id) => openChapter(id)),
      );
      expect(next.map((result) => result.status)).toEqual([
        "rejected",
        "fulfilled",
        "fulfilled",
        "fulfilled",
        "fulfilled",
      ]);
      expect(active).toBe(0);
    } finally {
      observed.mockRestore();
    }
  });

  it("refreshes repaired ownership while preserving per-chapter error order", async () => {
    const { libraryDir, chapterIds, workIds } = await createLibraryFixture(3);
    vi.doMock("../src/main/appPaths", () => ({
      getAppPaths: () => ({ libraryDir }),
    }));
    const { findChapterLocation } =
      await import("../src/main/libraryStore/libraryFiles");
    const middle = join(libraryDir, "works", workIds[1], "work.json");
    const work = JSON.parse(await readFile(middle, "utf8"));
    await writeJson(middle, {
      ...work,
      chapterOrder: [chapterIds[1], chapterIds[1]],
    });
    const [early, late] = await Promise.allSettled([
      findChapterLocation(chapterIds[0]),
      findChapterLocation(chapterIds[2]),
    ]);
    expect(early).toEqual({
      status: "fulfilled",
      value: {
        workId: workIds[0],
        chapterId: chapterIds[0],
      },
    });
    expect(late).toMatchObject({
      status: "rejected",
      reason: expect.any(Error),
    });
    await writeJson(middle, { ...work, chapterOrder: [chapterIds[2]] });
    await expect(findChapterLocation(chapterIds[2])).resolves.toEqual({
      workId: workIds[1],
      chapterId: chapterIds[2],
    });
    await writeJson(join(libraryDir, "index.json"), {
      workOrder: [...workIds].reverse(),
    });
    await expect(findChapterLocation(chapterIds[2])).resolves.toEqual({
      workId: workIds[2],
      chapterId: chapterIds[2],
    });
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

async function redactionWork() {
  const { libraryDir, workIds, chapterIds } = await createLibraryFixture(1);
  const workId = workIds[0];
  const workDir = join(libraryDir, "works", workId);
  const createdAt = "2026-01-01T00:00:00.000Z";
  const dates = { createdAt, updatedAt: createdAt };
  const chapterOrder = [chapterIds[0], randomUUID(), randomUUID()];
  const chapters = [];
  await writeJson(join(workDir, "work.json"), {
    id: workId,
    title: "work",
    chapterOrder,
    ...dates,
  });
  for (const [index, id] of chapterOrder.entries()) {
    const dir = join(workDir, "chapters", id);
    await mkdir(dir, { recursive: true });
    const pages = [];
    for (const name of ["A", "B"]) {
      const imagePath = join(dir, name + ".jpg");
      const pageId = index + "-" + name;
      await writeFile(imagePath, pageId);
      pages.push({
        id: pageId,
        name,
        width: 100,
        height: 200,
        imagePath,
        blocks: [],
        analysisStatus: "idle",
        ...dates,
      });
    }
    const chapter = {
      id,
      workId,
      title: "chapter " + index,
      sourceKind: "images",
      status: "idle",
      ...dates,
      pages,
      pageOrder: pages.map((page) => page.id).reverse(),
    };
    const file = join(dir, "chapter.json");
    await writeJson(file, chapter);
    chapters.push({ file, chapter });
  }
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({ libraryDir, dataRoot: libraryDir }),
  }));
  return { libraryDir, workId, chapters };
}

it("keeps work and page order, source hashes and lifetime when opening a redaction draft", async () => {
  const { libraryDir, workId, chapters } = await redactionWork();
  const { prepareRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspacePreparation");
  const { closeRedactionWorkspace, getRedactionWorkspacePage } =
    await import("../src/main/imageRedactionWorkspaceSessions");
  const { ownRedactionWorkspace } =
    await import("../src/main/ipc/redactionWorkspaceOwners");
  const work = await prepareRedactionWorkspace(
    { kind: "work", workId },
    libraryDir,
  );
  expect(work.pages.map((p) => p.name)).toEqual([
    "chapter 0 · B",
    "chapter 0 · A",
    "chapter 1 · B",
    "chapter 1 · A",
    "chapter 2 · B",
    "chapter 2 · A",
  ]);
  for (const page of work.pages) {
    expect(page.fingerprint).toBe(
      createHash("sha256").update(page.id).digest("hex"),
    );
    expect(page.decision).toBe("unreviewed");
    expect(page).not.toHaveProperty("blocks");
    expect(page).not.toHaveProperty("dataUrl");
  }
  // A window that vanished during the asynchronous open may not retain a draft.
  const { signal } = getRedactionWorkspacePage(work.sessionId, "1-B");
  const gone = {
    id: 101,
    isDestroyed: () => true,
    once: vi.fn(),
    removeListener: vi.fn(),
  };
  await expect(ownRedactionWorkspace(gone, work.sessionId)).rejects.toThrow(
    "window was closed",
  );
  expect(signal.aborted).toBe(true);
  expect(() => getRedactionWorkspacePage(work.sessionId, "1-B")).toThrow(
    "만료",
  );
  expect(await closeRedactionWorkspace(work.sessionId)).toBe(false);
  const chapterRequest = {
    kind: "chapter" as const,
    chapterId: chapters[1].chapter.id,
  };
  const selected = await prepareRedactionWorkspace(
    { ...chapterRequest, pageIds: ["1-A", "1-B"] },
    libraryDir,
  );
  expect(selected.pages.map((page) => page.name)).toEqual(["B", "A"]);
  expect(await closeRedactionWorkspace(selected.sessionId)).toBe(true);
  for (const pageIds of [["1-A", "1-A"], ["0-B"], ["missing"]]) {
    await expect(
      prepareRedactionWorkspace({ ...chapterRequest, pageIds }, libraryDir),
    ).rejects.toThrow("목록이 변경");
  }
});

it("rejects foreign sources, inconsistent chapter identities and invalid selection before redaction", async () => {
  const { libraryDir, workId, chapters } = await redactionWork();
  const { prepareRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspacePreparation");
  const { file, chapter } = chapters[1];
  const request = { kind: "chapter" as const, chapterId: chapter.id };
  const foreign = chapters[2].chapter.pages[0].imagePath;
  await writeJson(file, {
    ...chapter,
    pages: chapter.pages.map((page) => ({ ...page, imagePath: foreign })),
  });
  await expect(prepareRedactionWorkspace(request, libraryDir)).rejects.toThrow(
    "이미지 경로",
  );
  await writeJson(file, { ...chapter, workId: randomUUID() });
  await expect(prepareRedactionWorkspace(request, libraryDir)).rejects.toThrow(
    "보관함 위치",
  );
  await writeJson(file, { ...chapter, pageOrder: ["unlisted"] });
  await expect(
    prepareRedactionWorkspace({ kind: "work", workId }, libraryDir),
  ).rejects.toThrow("페이지 순서");
  await writeJson(file, chapter);
  await expect(
    prepareRedactionWorkspace(
      { kind: "work", workId: randomUUID() },
      libraryDir,
    ),
  ).rejects.toThrow("선택한 작품을 찾을 수 없습니다.");
  await rm(chapter.pages[0].imagePath);
  await expect(
    prepareRedactionWorkspace({ kind: "work", workId }, libraryDir),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects a work request when an earlier owner claims the same redaction chapter", async () => {
  const { libraryDir, workIds } = await createLibraryFixture(2, {
    shareChapterId: true,
  });
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({ libraryDir, dataRoot: libraryDir }),
  }));
  const { prepareRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspacePreparation");
  await expect(
    prepareRedactionWorkspace({ kind: "work", workId: workIds[1] }, libraryDir),
  ).rejects.toThrow("화 목록이 변경");
});

it("shares owner reads for redaction while keeping checkpoint validation on editor navigation", async () => {
  const { libraryDir, workId, chapters } = await redactionWork();
  const { createPageRevision } = await import("../src/shared/pageRevision");
  const {
    TRANSLATION_CHECKPOINT_PIPELINE_CONTRACT,
    TRANSLATION_CHECKPOINT_SCHEMA_VERSION,
  } = await import("../src/shared/translationCheckpoint");
  const { chapter, file } = chapters[1];
  const [page, peer] = chapter.pages;
  const common = {
    schemaVersion: TRANSLATION_CHECKPOINT_SCHEMA_VERSION,
    pipelineContractVersion: TRANSLATION_CHECKPOINT_PIPELINE_CONTRACT,
    inputRevision: createPageRevision(page),
    sourceLanguage: "ja",
    targetLanguage: "ko",
    blockMode: "auto",
    savedAt: page.updatedAt,
  };
  const artifactPath = join(
    ".translation-checkpoint-" + randomUUID(),
    "checkpoint.json",
  );
  const artifact = join(dirname(file), artifactPath);
  await mkdir(dirname(artifact));
  await writeJson(artifact, {
    ...common,
    pageId: page.id,
    translationDurationMs: 42,
    prepared: {
      kind: "ready",
      resultKind: "completed",
      blocks: [],
      warnings: [],
    },
  });
  const source = await readFile(artifact);
  const translationCheckpoint = {
    ...common,
    artifactPath,
    sha256: createHash("sha256").update(source).digest("hex"),
    byteSize: source.length,
  };
  await writeJson(file, {
    ...chapter,
    pages: [{ ...page, translationCheckpoint }, peer],
  });
  const { prepareRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspacePreparation");
  const { closeRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspaceSessions");
  const { openChapter } = await import("../src/main/library/libraryReadFacade");
  const storage = await import("../src/main/libraryStore/storage");
  const checkpoints =
    await import("../src/main/libraryStore/translationCheckpointStore");
  const reads = vi.spyOn(storage, "readJsonFile"),
    validate = vi.spyOn(checkpoints, "loadTranslationCheckpointArtifact");
  try {
    const work = await prepareRedactionWorkspace(
      { kind: "work", workId },
      libraryDir,
    );
    expect(await closeRedactionWorkspace(work.sessionId)).toBe(true);
    // One library listing, one owner scan shared by all three chapters.
    for (const name of ["index.json", "work.json"])
      expect(
        reads.mock.calls.filter(([path]) => basename(path) === name),
      ).toHaveLength(2);
    const single = await prepareRedactionWorkspace(
      { kind: "chapter", chapterId: chapter.id },
      libraryDir,
    );
    expect(single.pages.map((p) => p.name)).toEqual(["B", "A"]);
    expect(await closeRedactionWorkspace(single.sessionId)).toBe(true);
    expect(validate).not.toHaveBeenCalled();
    const opened = await openChapter(chapter.id);
    expect(
      opened.pages.find((p) => p.id === page.id)?.translationCheckpoint,
    ).toEqual(translationCheckpoint);
    expect(validate).toHaveBeenCalledOnce();
    expect(await readFile(artifact)).toEqual(source);
  } finally {
    reads.mockRestore();
    validate.mockRestore();
  }
});

it("reports failures in work order, applies the page limit before hashing and permits a fresh retry", async () => {
  const { libraryDir, workId, chapters } = await redactionWork();
  const { prepareRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspacePreparation");
  const { closeRedactionWorkspace } =
    await import("../src/main/imageRedactionWorkspaceSessions");
  const facade = await import("../src/main/library/libraryReadFacade");
  const fingerprints = await import("../src/main/imageFingerprint");
  const original = facade.readChapterPageIndex;
  const pageIndex = vi.spyOn(facade, "readChapterPageIndex");
  const hashed = vi.spyOn(fingerprints, "fingerprintImageFile");
  const request = { kind: "work" as const, workId };
  try {
    const first = chapters[0].chapter.id,
      second = chapters[1].chapter.id;
    pageIndex.mockImplementation(async (id) => {
      if (id === first) {
        await original(id);
        throw new Error("first chapter changed");
      }
      if (id === second) throw new Error("second chapter missing");
      return original(id);
    });
    await expect(
      prepareRedactionWorkspace(request, libraryDir),
    ).rejects.toThrow("first chapter changed");
    pageIndex.mockImplementation(async (id) => {
      const index = await original(id);
      return id === first
        ? {
            ...index,
            pages: Array.from({ length: 9_999 }, () => index.pages[0]),
          }
        : index;
    });
    await expect(
      prepareRedactionWorkspace(request, libraryDir),
    ).rejects.toThrow("10,000");
    expect(hashed).not.toHaveBeenCalled();
    pageIndex.mockImplementation(original);
    const fresh = await prepareRedactionWorkspace(request, libraryDir);
    expect(hashed).toHaveBeenCalledTimes(6);
    expect(fresh.pages).toHaveLength(6);
    expect(await closeRedactionWorkspace(fresh.sessionId)).toBe(true);
  } finally {
    pageIndex.mockRestore();
    hashed.mockRestore();
  }
});
