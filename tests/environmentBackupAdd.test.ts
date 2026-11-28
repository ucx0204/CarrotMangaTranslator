import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as appPaths from "../src/main/appPaths";
import { listLibrary } from "../src/main/library/libraryReadFacade";
import { EnvironmentBackupStore } from "../src/main/environmentBackup/store";
import {
  createBackupStage,
  recoverEnvironmentRestore,
  scheduleEnvironmentRestore,
} from "../src/main/environmentBackup/transaction";
import { createPageRevision } from "../src/shared/pageRevision";
import {
  paths,
  temp,
  put,
  fixture,
  fixtureWorkId,
  fixtureChapterId,
  fixturePageId,
  fixtureWork,
  fixtureChapter,
  chapterPath,
  signal,
  progress,
} from "./fixtures/environmentBackup";
const renameFault = vi.hoisted(() => ({
  target: "",
  source: "",
  remaining: 0,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      if (
        renameFault.remaining &&
        args[1] === renameFault.target &&
        (!renameFault.source || args[0] === renameFault.source)
      ) {
        renameFault.remaining--;
        throw Object.assign(new Error("Temporary Windows sharing violation"), {
          code: "EPERM",
        });
      }
      return fs.renameSync(...args);
    },
  };
});
vi.mock("electron", () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^sealed:/, ""),
  },
}));
// Keep settings, ZIP bytes and restore transactions real; GPU discovery is host I/O.
// A stalled cached hardware query otherwise blocks all three archive round trips.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: vi.fn((_file: string, ...args: unknown[]) => {
    const callback = args.at(-1) as (
      error: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    queueMicrotask(() => callback(null, "", ""));
    return {};
  }),
}));
it("adds only selected works from a real ZIP, preserving both versions of a matching work through cancel, retry, replacement and recovery", async () => {
  const source = await temp(),
    target = await temp(),
    archive = join(await temp(), "backup.zip");
  await fixture(source);
  await fixture(target);
  const second = randomUUID();
  const work = JSON.parse(
    await readFile(join(source, fixtureWork, "work.json"), "utf8"),
  );
  await put(source, "library/index.json", {
    workOrder: [fixtureWorkId, second],
  });
  await put(source, `library/works/${second}/work.json`, {
    ...work,
    id: second,
    title: "빈 작품",
    chapterOrder: [],
  });
  await put(
    target,
    fixtureChapter + "/pages/source.png",
    "newer local artwork",
  );
  const settings = await readFile(paths(target).settingsPath);
  const currentChapter = await readFile(join(target, chapterPath));
  const memory = {
    schemaVersion: 1,
    workId: fixtureWorkId,
    chapterId: fixtureChapterId,
    updatedAt: work.updatedAt,
    pages: [
      {
        pageId: fixturePageId,
        pageName: "원본",
        pageIndex: 0,
        sourceDigest: "",
        translatedDigest: "",
        summary: "이전 대사",
        updatedAt: work.updatedAt,
      },
    ],
  };
  await put(source, fixtureChapter + "/story-memory.json", memory);
  await put(source, fixtureWork + "/style-guide.json", {
    schemaVersion: 1,
    workId: fixtureWorkId,
    glossary: [],
    characters: [],
    rules: {
      honorifics: "preserve",
      sfxMode: "preserve",
      defaultTone: "natural_korean",
    },
    createdAt: work.createdAt,
    updatedAt: work.updatedAt,
  });
  await new EnvironmentBackupStore(paths(source), "3.9.1").export(
    archive,
    {},
    signal(),
    progress,
  );
  const store = new EnvironmentBackupStore(paths(target), "3.9.1");
  const getPaths = vi
    .spyOn(appPaths, "getAppPaths")
    .mockReturnValue(paths(target));
  try {
    const preview = await store.previewWithRecovery(
      archive,
      signal(),
      progress,
    );
    expect(preview.libraryWorks?.map((item) => item.id)).toEqual([
      fixtureWorkId,
      second,
    ]);
    const add = (ids: string[]) =>
      store.addWorks(preview.id, ids, signal(), progress, () => {});
    await expect(add([])).rejects.toThrow("selection");
    await expect(add([second, second])).rejects.toThrow("selection");
    await expect(add([randomUUID()])).rejects.toThrow("selection");
    const cancel = new AbortController(),
      sealed = vi.fn();
    await expect(
      store.addWorks(
        preview.id,
        [fixtureWorkId],
        cancel.signal,
        (_n, _total, phase) => {
          if (phase === "backup-copying") cancel.abort();
        },
        sealed,
      ),
    ).rejects.toThrow();
    expect(sealed).not.toHaveBeenCalled();
    expect((await listLibrary()).works.map((w) => w.id)).toEqual([
      fixtureWorkId,
    ]);
    await add([fixtureWorkId]);
    const [original, copy] = (await listLibrary()).works;
    expect(original.id).toBe(fixtureWorkId);
    expect(copy.id).not.toBe(fixtureWorkId);
    expect(copy.title).toBe(work.title + " (1)");
    const imported = copy.chapters[0];
    expect(imported.id).not.toBe(fixtureChapterId);
    const folder = join(
      paths(target).libraryDir,
      "works",
      copy.id,
      "chapters",
      imported.id,
    );
    const saved = JSON.parse(
      await readFile(join(folder, "chapter.json"), "utf8"),
    );
    const page = saved.pages[0];
    expect(saved.pageOrder).toEqual([page.id]);
    expect(page.id).not.toBe(fixturePageId);
    expect(await readFile(page.imagePath, "utf8")).toBe("original bytes");
    expect(await readFile(page.inpaintedImagePath, "utf8")).toBe(
      "inpainted bytes",
    );
    expect(saved.workId).toBe(copy.id);
    expect(
      JSON.parse(await readFile(join(folder, "story-memory.json"), "utf8")),
    ).toMatchObject({
      workId: copy.id,
      chapterId: saved.id,
      pages: [{ pageId: page.id, summary: "이전 대사" }],
    });
    expect(
      JSON.parse(await readFile(join(folder, "../../style-guide.json"), "utf8"))
        .workId,
    ).toBe(copy.id);
    expect(page.blocks).toEqual(
      JSON.parse(currentChapter.toString()).pages[0].blocks,
    );
    const checkpoint = await readFile(
      join(folder, page.translationCheckpoint.artifactPath),
    );
    expect(JSON.parse(checkpoint.toString())).toMatchObject({
      pageId: page.id,
      inputRevision: createPageRevision(page),
    });
    expect(createHash("sha256").update(checkpoint).digest("hex")).toBe(
      page.translationCheckpoint.sha256,
    );
    expect(await readFile(join(target, chapterPath))).toEqual(currentChapter);
    expect(
      await readFile(
        join(target, fixtureChapter + "/pages/source.png"),
        "utf8",
      ),
    ).toBe("newer local artwork");
    expect(await readFile(paths(target).settingsPath)).toEqual(settings);
    expect((await store.status()).recoveries).toEqual([]);
    const next = await store.previewWithRecovery(archive, signal(), progress);
    const stopped = new AbortController();
    await expect(
      store.schedule(next.id, {}, stopped.signal, () => stopped.abort()),
    ).rejects.toThrow();
    expect((await listLibrary()).works.map((w) => w.id)).toEqual([
      original.id,
      copy.id,
    ]);
    await store.schedule(next.id, {});
    if (process.platform === "win32") {
      renameFault.target = join(target, ".settings-pairs");
      renameFault.remaining = 2;
    }
    recoverEnvironmentRestore(target);
    expect(renameFault.remaining).toBe(0);
    expect((await listLibrary()).works.map((w) => w.id)).toEqual([
      fixtureWorkId,
      second,
    ]);
    const previous = await store.previewRecovery(next.id, signal(), progress);
    expect(previous.libraryWorks?.map((w) => w.id)).toEqual([
      fixtureWorkId,
      copy.id,
    ]);
    await store.addWorks(
      previous.id,
      [fixtureWorkId],
      signal(),
      progress,
      () => {},
    );
    const recovered = (await listLibrary()).works.at(-1);
    if (!recovered) throw new Error("Missing recovered work");
    const record = JSON.parse(
      await readFile(
        join(
          paths(target).libraryDir,
          "works",
          recovered.id,
          "chapters",
          recovered.chapters[0].id,
          "chapter.json",
        ),
        "utf8",
      ),
    );
    expect(await readFile(record.pages[0].imagePath, "utf8")).toBe(
      "newer local artwork",
    );
  } finally {
    getPaths.mockRestore();
  }
}, 60_000);

it("restores the current settings if the replacement stays locked, then allows a fresh attempt", async () => {
  const root = await temp(),
    id = randomUUID();
  const stage = createBackupStage(root, id);
  await put(root, "settings.json", "current");
  await put(stage, "settings.json", "backup");
  scheduleEnvironmentRestore(root, id);
  renameFault.target = join(root, "settings.json");
  renameFault.source = join(stage, "settings.json");
  renameFault.remaining = 20;
  try {
    expect(() => recoverEnvironmentRestore(root)).toThrow(
      "previous environment was recovered",
    );
    expect(await readFile(renameFault.target, "utf8")).toBe("current");
    expect(await readFile(renameFault.source, "utf8")).toBe("backup");
    expect(renameFault.remaining).toBeGreaterThan(0);
  } finally {
    renameFault.remaining = 0;
    renameFault.source = "";
  }
  scheduleEnvironmentRestore(root, id);
  recoverEnvironmentRestore(root);
  expect(await readFile(join(root, "settings.json"), "utf8")).toBe("backup");
});
