import { createHash } from "node:crypto";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { editingChapter } from "./mcpEditing.fixture";
import { mcpAppEnvironment } from "./mcpAppEnvironment.fixture";

it("retains the original file and reports both a failed write and a failed temporary cleanup", async () => {
  const env = await mcpAppEnvironment();
  try {
    await mkdir(env.libraryDir, { recursive: true });
    const file = join(env.libraryDir, "write-failed.json");
    await writeFile(file, "before");
    const primary = new Error("temporary write failed");
    const cleanup = new Error("temporary cleanup failed");
    vi.doMock("node:fs/promises", async (original) => ({
      ...(await original<typeof import("node:fs/promises")>()),
      unlink: vi.fn().mockRejectedValueOnce(cleanup),
    }));
    const { writeDurableFile } =
      await import("../src/main/libraryStore/libraryTransactionStorage");
    const probe = await open(file, "r");
    const prototype = Object.getPrototypeOf(probe) as typeof probe;
    await probe.close();
    const failure = vi
      .spyOn(prototype, "writeFile")
      .mockRejectedValueOnce(primary);
    try {
      await expect(
        writeDurableFile(file, Buffer.from("after")),
      ).rejects.toMatchObject({
        name: "AggregateError",
        cause: primary,
        errors: [primary, cleanup],
      });
    } finally {
      failure.mockRestore();
    }
    expect(await readFile(file, "utf8")).toBe("before");
  } finally {
    vi.doUnmock("node:fs/promises");
    await env.close();
  }
});

it("publishes byte-identical multi-chunk JSON including escaped and non-BMP text and a final LF", async () => {
  const env = await mcpAppEnvironment();
  try {
    await mkdir(env.libraryDir, { recursive: true });
    const { runLibraryTransaction } =
      await import("../src/main/libraryStore/libraryTransaction");
    const { sha256File } =
      await import("../src/main/libraryStore/libraryTransactionStorage");
    const file = join(env.libraryDir, "large-json.json");
    const data = {
      art: "data:image/png;base64," + "abcd".repeat(530_000),
      label: "일본어 글자 👀 \n \u0000 \ud800 \udc00 / \udc00",
      ordered: [true, -0, undefined, null, { omitted: undefined }],
    };
    const expected = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8");
    const digest = () => createHash("sha256").update(expected).digest("hex");
    await writeFile(file, "before");
    const staged = vi.fn();
    await runLibraryTransaction("large-json", (tx) =>
      tx.stageJsonReplacement(file, data, staged),
    );
    expect(staged).toHaveBeenCalledExactlyOnceWith(digest());
    expect((await readFile(file)).equals(expected)).toBe(true);
    expect(await sha256File(file)).toBe(digest());
    expect(await sha256File(file, expected.length)).toBe(digest());
    await expect(sha256File(file, expected.length - 1)).rejects.toThrow(
      "byte limit",
    );
    expected[expected.length - 1] = 0x20;
    await writeFile(file, expected);
    expect(await sha256File(file)).toBe(digest());
    await writeFile(file, "");
    expect(await sha256File(file, 0)).toBe(await sha256File(file));
    await expect(sha256File(file, Number.NaN)).rejects.toThrow("invalid");
  } finally {
    await env.close();
  }
});

it("preserves the previous artifact if its companion cannot be serialized", async () => {
  const env = await mcpAppEnvironment();
  try {
    await mkdir(env.libraryDir, { recursive: true });
    const { runLibraryTransaction } =
      await import("../src/main/libraryStore/libraryTransaction");
    const image = join(env.libraryDir, "existing.bin");
    const file = join(env.libraryDir, "unserializable.json");
    await writeFile(image, "previous");
    const staged = vi.fn();
    await expect(
      runLibraryTransaction("unserializable-json", async (tx) => {
        await tx.stageBytesReplacement(image, Buffer.from("replacement"));
        await tx.stageJsonReplacement(
          file,
          { toJSON: () => undefined },
          staged,
        );
      }),
    ).rejects.toThrow(/직렬화/);
    expect(staged).not.toHaveBeenCalled();
    expect(await readFile(image, "utf8")).toBe("previous");
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await env.close();
  }
});

it("stages exact binary bytes without JSON conversion and preserves the original JSON serialization", async () => {
  const env = await mcpAppEnvironment();
  try {
    await mkdir(env.libraryDir, { recursive: true });
    const { runLibraryTransaction } =
      await import("../src/main/libraryStore/libraryTransaction");
    const image = join(env.libraryDir, "native-bytes.bin");
    const metadata = join(env.libraryDir, "native-json.json");
    const bytes = Buffer.from([0, 255, 128, 13, 10, 0]);
    await runLibraryTransaction("native-bytes", async (tx) => {
      await tx.stageBytesReplacement(image, bytes);
      await tx.stageJsonReplacement(metadata, { label: "한글" });
      bytes.fill(7);
      await expect(readFile(image)).rejects.toMatchObject({ code: "ENOENT" });
    });
    expect(await readFile(image)).toEqual(
      Buffer.from([0, 255, 128, 13, 10, 0]),
    );
    expect(await readFile(metadata, "utf8")).toBe(
      JSON.stringify({ label: "한글" }, null, 2) + "\n",
    );
    await expect(
      runLibraryTransaction("duplicate-target", async (tx) => {
        await tx.stageBytesReplacement(image, Buffer.from("first"));
        await tx.stageBytesReplacement(image, Buffer.from("second"));
      }),
    ).rejects.toThrow();
    expect(await readFile(image)).toEqual(
      Buffer.from([0, 255, 128, 13, 10, 0]),
    );
  } finally {
    await env.close();
  }
});

it.each(["after-replace-step", "after-commit-point"] as const)(
  "recovers native binary replacement and creation together after %s",
  async (point) => {
    const env = await mcpAppEnvironment();
    let release: (() => void) | undefined;
    try {
      await mkdir(env.libraryDir, { recursive: true });
      const tx = await import("../src/main/libraryStore/libraryTransaction");
      const { recoverLibraryTransactions } =
        await import("../src/main/libraryStore/libraryTransactionRecovery");
      const existing = join(env.libraryDir, "existing.bin"),
        added = join(env.libraryDir, "added.bin");
      await writeFile(existing, Buffer.from([255, 0, 255]));
      let injected = false;
      release = tx.setLibraryTransactionCrashInjectorForTests((actual) => {
        if (!injected && actual === point) {
          injected = true;
          throw new tx.SimulatedLibraryTransactionCrash(actual);
        }
      });
      await expect(
        tx.runLibraryTransaction("binary-crash", async (transaction) => {
          await transaction.stageBytesReplacement(
            existing,
            Buffer.from([1, 2]),
          );
          await transaction.stageBytesReplacement(added, Buffer.from([3, 4]));
        }),
      ).rejects.toBeInstanceOf(tx.SimulatedLibraryTransactionCrash);
      release();
      release = undefined;
      expect(injected).toBe(true);
      await recoverLibraryTransactions();
      if (point === "after-commit-point") {
        expect(await readFile(existing)).toEqual(Buffer.from([1, 2]));
        expect(await readFile(added)).toEqual(Buffer.from([3, 4]));
      } else {
        expect(await readFile(existing)).toEqual(Buffer.from([255, 0, 255]));
        await expect(readFile(added)).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      release?.();
      await env.close();
    }
  },
);

async function letteringChapter(root: string) {
  const tx = await import("../src/main/libraryStore/libraryTransaction");
  const { stageChapterFile } =
    await import("../src/main/libraryStore/libraryTransactionFiles");
  const { LibraryChapterFileSchema } = await import("../src/shared/ipcSchemas");
  const seed = editingChapter();
  const { dataUrl: _data, ...page } = seed.pages[0];
  const dir = join(root, "works", seed.workId, "chapters", seed.id);
  await mkdir(join(dir, "pages"), { recursive: true });
  const path = join(dir, "chapter.json");
  const images = ["A", "Z"].map(
    (letter) => "data:image/png;base64," + (letter + "+/0").repeat(34000),
  );
  const blocks = page.blocks.map((block, i) => ({
    ...block,
    backgroundColor: "#ffffff",
    generatedLettering: { ...block.generatedLettering, dataUrl: images[i] },
  }));
  const record = {
    ...page,
    blocks,
    imagePath: join(dir, "pages", "page.png"),
    inpaintedImagePath: undefined,
    inpaintMaskPath: undefined,
    maskProvenance: undefined,
  };
  const next = LibraryChapterFileSchema.parse({
    ...seed,
    title: '한글 "🖋" \\ \ud800',
    pageOrder: ["second", page.id],
    pages: [
      record,
      {
        ...record,
        id: "second",
        blocks: [{ ...blocks[0], generatedLettering: undefined }],
        blockOrder: undefined,
      },
    ],
  });
  // The backup is an exact file, including repeated keys and original CRLF.
  const prior = Buffer.from(
    '{"title":"older",' +
      JSON.stringify({ ...next, title: "final" }).slice(1) +
      "\r\n",
  );
  await writeFile(path, prior);
  const image = next.pages[0].blocks[0].generatedLettering;
  if (!image) throw new Error("Expected a generated PNG for chapter staging");
  return { tx, stageChapterFile, path, prior, next, images, image };
}

it("keeps generated PNGs, Unicode and order byte-exact across delayed staging and history publication", async () => {
  const env = await mcpAppEnvironment();
  try {
    const { tx, stageChapterFile, path, next, images, image } =
      await letteringChapter(env.libraryDir);
    const { withLibraryChapterHistory } =
      await import("../src/main/libraryStore/libraryChapterHistory");
    const expected = Buffer.from(JSON.stringify(next, null, 2) + "\n");
    const originalTitle = next.title;
    let history = false;
    await withLibraryChapterHistory(
      async (_transaction, snapshot) => {
        history = true;
        expect(snapshot.title).toBe(originalTitle);
        expect(
          snapshot.pages[0].blocks.map((b) => b.generatedLettering?.dataUrl),
        ).toEqual(images);
      },
      () =>
        tx.runLibraryTransaction("chapter-lettering", async (transaction) => {
          const pending = stageChapterFile(transaction, next);
          next.title = "later edit";
          image.dataUrl = images[1];
          await pending;
        }),
    );
    expect(history).toBe(true);
    expect((await readFile(path)).equals(expected)).toBe(true);
    next.title = "!CarrotGeneratedPNG!";
    next.pages[0].blocks[0].translatedText =
      "일반 글자와 !CarrotGeneratedPNG! 충돌";
    await tx.runLibraryTransaction("literal-marker", (transaction) =>
      stageChapterFile(transaction, next),
    );
    expect(
      (await readFile(path)).equals(
        Buffer.from(JSON.stringify(next, null, 2) + "\n"),
      ),
    ).toBe(true);
  } finally {
    await env.close();
  }
});

it("checks the complete data URL before staging and aborts when a UTF-8 write is short", async () => {
  const env = await mcpAppEnvironment();
  try {
    const { tx, stageChapterFile, path, next, images, prior, image } =
      await letteringChapter(env.libraryDir);
    const stage = () =>
      tx.runLibraryTransaction("incomplete-chapter", (transaction) =>
        stageChapterFile(transaction, next),
      );
    for (const invalid of ['"', "\\", "\u0000", "_", "あ"]) {
      image.dataUrl = images[0] + invalid;
      await expect(stage()).rejects.toThrow(/dataUrl/);
    }
    image.dataUrl = images[0];
    const write = Buffer.prototype.write;
    let attempted = false;
    const short = vi
      .spyOn(Buffer.prototype, "write")
      .mockImplementation(function (this: Buffer, ...args: unknown[]) {
        const count = Number(Reflect.apply(write, this, args));
        if (args[0] !== images[0]) return count;
        attempted = true;
        return count - 1;
      });
    try {
      await expect(stage()).rejects.toThrow(/직렬화/);
    } finally {
      short.mockRestore();
    }
    expect(attempted).toBe(true);
    expect((await readFile(path)).equals(prior)).toBe(true);
  } finally {
    await env.close();
  }
});

it("restores exact duplicate-key chapter bytes on an interrupted save and refuses later conflicting edits", async () => {
  const env = await mcpAppEnvironment();
  try {
    const { tx, stageChapterFile, path, next, prior } = await letteringChapter(
      env.libraryDir,
    );
    const restore = tx.setLibraryTransactionCrashInjectorForTests((point) => {
      if (point === "after-replace-step")
        throw new tx.SimulatedLibraryTransactionCrash(point);
    });
    try {
      await expect(
        tx.runLibraryTransaction("interrupted-png-save", (transaction) =>
          stageChapterFile(transaction, next),
        ),
      ).rejects.toBeInstanceOf(tx.SimulatedLibraryTransactionCrash);
    } finally {
      restore();
    }
    expect(
      (await readFile(path)).equals(
        Buffer.from(JSON.stringify(next, null, 2) + "\n"),
      ),
    ).toBe(true);
    const { recoverLibraryTransactions } =
      await import("../src/main/libraryStore/libraryTransactionRecovery");
    await recoverLibraryTransactions();
    expect((await readFile(path)).equals(prior)).toBe(true);
    const changed = Buffer.from(
      JSON.stringify({ ...next, title: "external edit" }),
    );
    await expect(
      tx.runLibraryTransaction("concurrent-png-edit", async (transaction) => {
        await stageChapterFile(transaction, next);
        await writeFile(path, changed);
      }),
    ).rejects.toMatchObject({
      errors: [
        expect.objectContaining({
          message: expect.stringContaining("hash conflict"),
        }),
        expect.objectContaining({
          message: expect.stringContaining("hash conflict"),
        }),
      ],
    });
    expect((await readFile(path)).equals(changed)).toBe(true);
  } finally {
    await env.close();
  }
});
