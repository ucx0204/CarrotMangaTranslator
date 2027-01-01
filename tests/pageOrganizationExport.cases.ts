import { preflightPageImageExport } from "../src/main/jobs/pageImageExportSelection";
import { resolveManualPageOutputPath } from "../src/main/jobs/pageImageExportNaming";
import { pageImageExportIpcContracts } from "../src/shared/ipcJobContracts";
import { it, expect, vi, type Mock } from "vitest";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ChapterSnapshot,
  MangaPage,
  LibraryIndex,
} from "../src/shared/libraryTypes";
import type { IpcContext } from "../src/main/ipc/context";
import type { PageImageExportDependencies } from "../src/main/jobs/pageImageExportPorts";
import type { runPageImageExportJob as Run } from "../src/main/jobs/pageImageExportJobRunner";
type Fixture = {
  makeTempDir: () => Promise<string>;
  makeChapter: (
    id: string,
    title: string,
    pages: MangaPage[],
  ) => ChapterSnapshot;
  makePage: (id: string, name: string) => MangaPage;
  makeLibrary: (chapters: ChapterSnapshot[]) => LibraryIndex;
  makeContext: (root: string) => IpcContext;
  makeRasterPng: (
    width: number,
    height: number,
    rgba: [number, number, number, number],
  ) => Buffer;
  makeDependencies: (
    library: LibraryIndex,
    chapters: ChapterSnapshot[],
    overrides: {
      writeImage?: (path: string, content: Buffer) => Promise<void>;
      renderPage?: () => Promise<Buffer>;
      renderTransparentPage?: () => Promise<Buffer>;
      fileExists?: (path: string) => Promise<boolean>;
    },
  ) => {
    dependencies: PageImageExportDependencies;
    writePng: Mock;
    renderPage: Mock;
  };
  runPageImageExportJob: typeof Run;
};
export function registerPageOrganizationExportCases({
  makeTempDir,
  makeChapter,
  makePage,
  makeDependencies,
  makeLibrary,
  makeRasterPng,
  makeContext,
  runPageImageExportJob,
}: Fixture) {
  it.each([
    ["05", "05_001.jpg", undefined, "05\\05_001.jpg"],
    ["05", undefined, undefined, "05\\표시.png"],
    ["06:후일담?", "05\\05_001.jpg", "커버", "06：후일담？\\커버.jpg"],
    ["상권/05", "상권/05/001.jpg", "표지", "상권\\05\\표지.jpg"],
    ["06", "모음/05/001.jpg", undefined, "모음\\06\\001.jpg"],
  ] as const)(
    "keeps a folder chapter %s for %s in preview and on disk (#233)",
    async (title, sourceRelativePath, outputBaseName, expected) => {
      const outputDir = await makeTempDir();
      const page = {
        ...makePage("page-1", "표시.png"),
        sourceRelativePath,
        outputBaseName,
      };
      const chapter = makeChapter("chapter-1", title, [page]);
      chapter.sourceKind = "folder";
      const harness = makeDependencies(makeLibrary([chapter]), [chapter], {
        writeImage: async (path, content) => writeFile(path, content),
      });
      const request = {
        workId: "work-1",
        selections: [{ chapterId: chapter.id, mode: "all" as const }],
        outputFormat: "source" as const,
        preserveSourceNames: true,
        destinationMode: "fixed" as const,
      };
      const preview = await preflightPageImageExport(
        request,
        harness.dependencies.repository,
      );
      expect(preview.sampleRelativePath).toBe(expected);
      await runPageImageExportJob({
        context: makeContext(outputDir),
        request,
        outputParentDir: outputDir,
        id: "folder-export",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      });
      expect(
        (await stat(join(outputDir, ...expected.split("\\")))).isFile(),
      ).toBe(true);
      expect(harness.renderPage.mock.calls[0]?.[1]?.format).toBe(
        sourceRelativePath ? "jpeg" : "png",
      );
      expect(page.sourceRelativePath).toBe(sourceRelativePath);
    },
  );

  it("keeps distinct existing subfolders and uses the same fallback on a partial selection (#233)", async () => {
    const pages = ["a/1.png", "b/1.png", undefined].map(
      (sourceRelativePath, i) => ({
        ...makePage("p" + i, "1.png"),
        sourceRelativePath,
        outputBaseName: "cover",
      }),
    );
    const chapter = makeChapter("mixed", "05", pages);
    chapter.sourceKind = "folder";
    const { dependencies } = makeDependencies(
      makeLibrary([chapter]),
      [chapter],
      {},
    );
    const request = {
      workId: "work-1",
      selections: [{ chapterId: chapter.id, mode: "all" as const }],
      preserveSourceNames: true,
      outputFormat: "png" as const,
      destinationMode: "fixed" as const,
    };
    const outputParentDir = await makeTempDir();
    await runPageImageExportJob({
      context: makeContext(outputParentDir),
      request,
      outputParentDir,
      id: "multi-folder",
      abortController: new AbortController(),
      emit: vi.fn(),
      dependencies,
    });
    for (const [index, folder] of ["a", "b", "05"].entries()) {
      expect(await readdir(join(outputParentDir, folder))).toEqual([
        "cover.png",
      ]);
      const preview = await preflightPageImageExport(
        {
          ...request,
          selections: [
            {
              chapterId: chapter.id,
              mode: "page-set",
              pageIds: [pages[index].id],
            },
          ],
        },
        dependencies.repository,
      );
      expect(preview.sampleRelativePath).toBe(folder + "\\cover.png");
    }
  });

  it.each(["skip", "replace", "cancel"] as const)(
    "honors %s when the destination exists at write time",
    async (collisionPolicy) => {
      const outputDir = await makeTempDir();
      const target = join(outputDir, "001.png");
      const page = {
        ...makePage("p1", "001.png"),
        sourceRelativePath: "001.png",
      };
      const chapter = makeChapter("chapter-1", "One", [page]);
      const png = makeRasterPng(10, 10, [255, 255, 255, 255]);
      let firstCheck = true;
      const harness = makeDependencies(makeLibrary([chapter]), [chapter], {
        renderPage: async () => png,
        fileExists: async (path) => {
          expect(path).toBe(target);
          if (firstCheck) {
            firstCheck = false;
            await writeFile(target, "other output");
            // The cancel policy checks once before opening the renderer.
            return collisionPolicy !== "cancel";
          }
          return (await stat(path)).isFile();
        },
      });
      const job = runPageImageExportJob({
        context: makeContext(outputDir),
        request: {
          workId: "work-1",
          selections: [{ chapterId: chapter.id, mode: "all" }],
          outputFormat: "png",
          preserveSourceNames: true,
          destinationMode: "fixed",
          collisionPolicy,
        },
        outputParentDir: outputDir,
        id: "late-collision",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      });
      if (collisionPolicy === "cancel")
        await expect(job).rejects.toThrow("같은 이름");
      else await job;
      const replace = collisionPolicy === "replace";
      expect(harness.writePng).toHaveBeenCalledTimes(replace ? 1 : 0);
      expect(await readFile(target)).toEqual(
        replace ? png : Buffer.from("other output"),
      );
    },
  );

  it.each([800, 801, 4096])(
    "fits a %i-unit path into the IPC preview without shortening the write path",
    async (length) => {
      const folder = "📚".repeat(40);
      const file = "표지.png";
      const count = Math.floor(
        (length - file.length - 1) / (folder.length + 1),
      );
      const prefix = `${folder}/`.repeat(count);
      const tail = "끝".repeat(length - prefix.length - file.length - 1);
      const sourceRelativePath = `${prefix}${tail}/${file}`;
      const page = { ...makePage("page-1", file), sourceRelativePath };
      const chapter = makeChapter("chapter-1", "One", [page]);
      const harness = makeDependencies(makeLibrary([chapter]), [chapter], {});
      const preview = await preflightPageImageExport(
        {
          workId: "work-1",
          selections: [{ chapterId: chapter.id, mode: "all" }],
          preserveSourceNames: true,
          destinationMode: "fixed",
        },
        harness.dependencies.repository,
      );
      expect(
        pageImageExportIpcContracts.preflightPageImages.result.safeParse(
          preview,
        ).success,
      ).toBe(true);
      expect(preview.hasProtectedOutputNames).toBe(false);
      const full = sourceRelativePath.replaceAll("/", "\\");
      expect(full).toHaveLength(length);
      if (length <= 800) {
        expect(preview.sampleRelativePath).toBe(full);
      } else {
        const parts = preview.sampleRelativePath.split("\\");
        expect(parts[0]).toBe(folder);
        expect(parts.slice(-2)).toEqual([tail, file]);
        expect(parts).toContain("…");
        expect(
          parts.slice(0, -2).every((part) => part === folder || part === "…"),
        ).toBe(true);
      }
      expect(
        resolveManualPageOutputPath({
          outputDir: "",
          page,
          pageIndex: 0,
          outputFormat: "png",
          preserveSourceNames: true,
        }).replaceAll("/", "\\"),
      ).toBe(full);
    },
  );

  it.each([true, false])(
    "reserves edited names and suffixes across chapters with automatic page first=%s",
    async (automaticFirst) => {
      const outputParentDir = await makeTempDir();
      const automatic = makeChapter("chapter-auto", "Auto", [
        { ...makePage("p1", "cover.jpg"), sourceRelativePath: "cover.jpg" },
      ]);
      const edited = makeChapter("chapter-edited", "Edited", [
        {
          ...makePage("p2", "Cover.png"),
          sourceRelativePath: "original.png",
          outputBaseName: "Cover",
        },
        {
          ...makePage("p3", "cover (2).png"),
          sourceRelativePath: "other.png",
          outputBaseName: "cover (2)",
        },
      ]);
      const chapters = automaticFirst
        ? [automatic, edited]
        : [edited, automatic];
      const harness = makeDependencies(makeLibrary(chapters), chapters, {});
      const request = {
        workId: "work-1",
        selections: chapters.map(({ id }) => ({
          chapterId: id,
          mode: "all" as const,
        })),
        outputFormat: "png" as const,
        destinationMode: "fixed" as const,
        preserveSourceNames: true,
      };
      const preview = await preflightPageImageExport(
        request,
        harness.dependencies.repository,
      );
      expect(preview.sampleRelativePath).toBe(
        automaticFirst ? "cover (3).png" : "Cover.png",
      );
      expect(preview.hasProtectedOutputNames).toBe(true);
      await runPageImageExportJob({
        context: makeContext(outputParentDir),
        request,
        outputParentDir,
        id: "reserved-name",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      });
      expect((await readdir(outputParentDir)).sort()).toEqual([
        "Cover.png",
        "cover (2).png",
        "cover (3).png",
      ]);
    },
  );

  it.each([
    { preserveSourceNames: false, ending: " " },
    { preserveSourceNames: false, ending: "." },
    { preserveSourceNames: false, ending: " . " },
    { preserveSourceNames: true, ending: " " },
    { preserveSourceNames: true, ending: "." },
    { preserveSourceNames: true, ending: " . " },
  ])(
    "exports into portable truncated folders: $preserveSourceNames / '$ending' (issue #163)",
    async ({ preserveSourceNames, ending }) => {
      const outputDir = await makeTempDir();
      const safeName = "가".repeat(80 - ending.length);
      const longName = `${safeName}${ending}나머지`;
      const page = {
        ...makePage("page-1", "001.png"),
        sourceFileName: "001.png",
        sourceRelativePath: `${longName}/001.png`,
      };
      const chapter = makeChapter("chapter-1", longName, [page]);
      const png = makeRasterPng(10, 10, [255, 255, 255, 255]);
      const harness = makeDependencies(makeLibrary([chapter]), [chapter], {
        renderPage: async () => png,
      });

      await runPageImageExportJob({
        context: makeContext(outputDir),
        request: {
          workId: "work-1",
          selections: [{ chapterId: chapter.id, mode: "all" }],
          outputFormat: "png",
          preserveSourceNames,
          destinationMode: "fixed",
          collisionPolicy: "replace",
        },
        outputParentDir: outputDir,
        id: "portable-folder-export",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      });

      const folder = preserveSourceNames ? safeName : `001-${safeName}`;
      const file = preserveSourceNames ? "001.png" : "001-001.png";
      expect(await readdir(outputDir)).toEqual([folder]);
      expect(await readdir(join(outputDir, folder))).toEqual([file]);
      expect(await readFile(join(outputDir, folder, file))).toEqual(png);
    },
  );

  it.each(["png", "psd"] as const)(
    "uses exact edited names for %s and preserves legacy numbering",
    async (outputFormat) => {
      const outputParentDir = await makeTempDir();
      const chapter = makeChapter("chapter-1", "One", [
        { ...makePage("page-1", "표지.png"), outputBaseName: "표지" },
        makePage("page-2", "2.png"),
      ]);
      const harness = makeDependencies(makeLibrary([chapter]), [chapter], {
        renderPage: async () => makeRasterPng(10, 10, [255, 255, 255, 255]),
        renderTransparentPage: async () => makeRasterPng(10, 10, [0, 0, 0, 0]),
      });
      const result = await runPageImageExportJob({
        context: makeContext(outputParentDir),
        request: {
          workId: "work-1",
          selections: [{ chapterId: chapter.id, mode: "all" }],
          outputFormat,
          preserveSourceNames: false,
        },
        outputParentDir,
        id: "named-export",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      });
      expect((await readdir(join(result.outputDir, "001-One"))).sort()).toEqual(
        [`002-2.${outputFormat}`, `표지.${outputFormat}`],
      );
    },
  );

  it("preflights the effective write policy and flags protected output names", async () => {
    const page = { ...makePage("page-1", "001.png"), outputBaseName: "custom" };
    const chapter = makeChapter("chapter-1", "One", [page]);
    const harness = makeDependencies(makeLibrary([chapter]), [chapter], {});
    const result = await preflightPageImageExport(
      {
        workId: "work-1",
        selections: [{ chapterId: chapter.id, mode: "all" }],
        destinationMode: "fixed",
        collisionPolicy: "skip",
      },
      harness.dependencies.repository,
    );
    expect(result).toMatchObject({
      outputPolicy: "fixed-folder",
      collisionPolicy: "skip",
      hasProtectedOutputNames: true,
    });
  });

  it("rejects existing exact output names even when overwrite is requested", async () => {
    const outputParentDir = await makeTempDir();
    const chapter = makeChapter("chapter-1", "One", [
      { ...makePage("page-1", "표지.png"), outputBaseName: "표지" },
    ]);
    const harness = makeDependencies(makeLibrary([chapter]), [chapter], {
      fileExists: async () => true,
    });
    await expect(
      runPageImageExportJob({
        context: makeContext(outputParentDir),
        request: {
          workId: "work-1",
          selections: [{ chapterId: chapter.id, mode: "all" }],
          outputFormat: "png",
          collisionPolicy: "replace",
        },
        outputParentDir,
        id: "named-conflict",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      }),
    ).rejects.toThrow();
    expect(harness.writePng).not.toHaveBeenCalled();
  });
  it("rejects duplicate explicit names before exporting any page", async () => {
    const outputParentDir = await makeTempDir();
    const chapter = makeChapter(
      "chapter-1",
      "One",
      ["a", "b"].map((id) => ({
        ...makePage(id, "same.png"),
        outputBaseName: "same",
      })),
    );
    const harness = makeDependencies(makeLibrary([chapter]), [chapter], {});
    const request = {
      workId: "work-1",
      selections: [{ chapterId: chapter.id, mode: "all" as const }],
      outputFormat: "png" as const,
    };
    await expect(
      preflightPageImageExport(request, harness.dependencies.repository),
    ).rejects.toThrow("겹칩니다");
    await expect(
      runPageImageExportJob({
        context: makeContext(outputParentDir),
        request,
        outputParentDir,
        id: "duplicate-name",
        abortController: new AbortController(),
        emit: vi.fn(),
        dependencies: harness.dependencies,
      }),
    ).rejects.toThrow("겹칩니다");
    expect(harness.writePng).not.toHaveBeenCalled();
  });
}
