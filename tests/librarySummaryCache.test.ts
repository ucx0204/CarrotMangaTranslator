import { mkdtempDisposableSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createChapterSummaryCache } from "../src/main/libraryStore/libraryChapterSummaries";
import { readJsonFile } from "../src/main/libraryStore/storage";
import type { LibraryChapterSummary } from "../src/shared/libraryTypes";

const summary: LibraryChapterSummary = {
  id: "chapter",
  workId: "work",
  title: "title",
  status: "idle",
  pageCount: 10,
  createdAt: "now",
  updatedAt: "now",
};

describe("library summary projection cache", () => {
  it("reads multibyte JSON across a chunk boundary and only falls back on ENOENT", async () => {
    using folder = mkdtempDisposableSync(join(tmpdir(), "chapter-json-"));
    const path = join(folder.path, "chapter.json");
    expect(await readJsonFile(path, null)).toBeNull();
    const prefix = '{"name":"';
    const name = "a".repeat(512 * 1024 - prefix.length - 1) + "🖋가나다・あいう";
    await writeFile(path, JSON.stringify({ name, title: "제목" }));
    expect(await readJsonFile(path)).toEqual({ name, title: "제목" });
    await writeFile(path, "{");
    await expect(readJsonFile(path, null)).rejects.toThrow(SyntaxError);
  });

  it("shares simultaneous reads for the same identity and isolates all returned objects", async () => {
    const read = createChapterSummaryCache(async () => "same");
    const load = vi.fn(async () => ({ ...summary }));
    const [a, b] = await Promise.all([
      read("chapter", load),
      read("chapter", load),
    ]);
    if (!a || !b) throw new Error("Expected the chapter in both lists");
    a.title = "new title";
    expect(b.title).toBe(summary.title);
    b.title = "changed again";
    expect(await read("chapter", load)).toEqual(summary);
    expect(load).toHaveBeenCalledOnce();
  });

  it("does not join a replacement onto an older read or evict a newer pending request", async () => {
    let stamp = "old";
    const read = createChapterSummaryCache(async () => stamp);
    let finishOld!: (value: LibraryChapterSummary) => void;
    let finishNew!: (value: LibraryChapterSummary) => void;
    const old = new Promise<LibraryChapterSummary>((resolve) => {
      finishOld = resolve;
    });
    const newer = new Promise<LibraryChapterSummary>((resolve) => {
      finishNew = resolve;
    });
    const first = read("chapter", () => old);
    stamp = "replacement";
    const updated = read("chapter", () => newer);
    finishOld(summary);
    expect(await first).toEqual(summary);
    const useExisting = vi.fn(async () => null);
    const joined = read("chapter", useExisting);
    finishNew({ ...summary, title: "replacement" });
    expect((await updated)?.title).toBe("replacement");
    expect((await joined)?.title).toBe("replacement");
    expect((await read("chapter", useExisting))?.title).toBe("replacement");
    expect(useExisting).not.toHaveBeenCalled();
  });

  it("revokes an older read across observed deletion, even when a file identity reappears", async () => {
    let stamp: string | null = "stable";
    const read = createChapterSummaryCache(async () => stamp);
    let release!: (value: LibraryChapterSummary) => void;
    const previous = new Promise<LibraryChapterSummary>((resolve) => {
      release = resolve;
    });
    const pending = read("chapter", () => previous);
    stamp = null;
    expect(await read("chapter", async () => null)).toBeNull();
    stamp = "stable";
    release(summary);
    expect(await pending).toEqual(summary);
    const restored = await read("chapter", async () => ({
      ...summary,
      title: "restored",
    }));
    expect(restored?.title).toBe("restored");
  });

  it("limits cold reads across works, serves hot hits and frees every failed slot", async () => {
    const read = createChapterSummaryCache(async () => "stable");
    await read("cached", async () => summary);
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: number[] = [];
    const requests = Array.from({ length: 16 }, (_, index) =>
      read(String(index), async () => {
        started.push(index);
        await wait;
        if (index < 4) throw new Error("damaged file");
        return summary;
      }),
    );
    expect(await read("cached", async () => null)).toEqual(summary);
    expect(started).toEqual([0, 1, 2, 3]);
    release();
    const results = await Promise.allSettled(requests);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(4);
    expect(started).toHaveLength(16);
    expect(await read("0", async () => summary)).toEqual(summary);
  });

  it("reuses only unchanged file identities and does not expose mutable cached objects", async () => {
    let stamp: string | null = "first";
    const read = createChapterSummaryCache(async () => stamp);
    const load = vi.fn(async () => ({ ...summary }));
    const first = await read("chapter.json", load);
    if (!first) throw new Error("Expected the cached chapter summary");
    first.title = "renderer changed this";
    expect((await read("chapter.json", load))?.title).toBe("title");
    expect(load).toHaveBeenCalledOnce();
    stamp = "atomic replacement";
    await read("chapter.json", load);
    expect(load).toHaveBeenCalledTimes(2);
    stamp = null;
    expect(await read("chapter.json", async () => null)).toBeNull();
  });
  it("does not cache a racing publication or hide a new corrupt file", async () => {
    let stamp = "before";
    const read = createChapterSummaryCache(async () => stamp);
    const load = vi.fn(async () => {
      stamp = "after";
      return { ...summary };
    });
    await read("chapter.json", load);
    await read("chapter.json", load);
    expect(load).toHaveBeenCalledTimes(2);
    stamp = "corrupt";
    await expect(
      read("chapter.json", async () => {
        throw new Error("invalid chapter");
      }),
    ).rejects.toThrow("invalid chapter");
  });
  it("bounds retained summaries and evicts least recently read entries", async () => {
    const read = createChapterSummaryCache(async () => "same", 2);
    const load = vi.fn(async () => ({ ...summary }));
    await read("a", load);
    await read("b", load);
    await read("a", load);
    await read("c", load);
    await read("b", load);
    expect(load).toHaveBeenCalledTimes(4);
  });
});
