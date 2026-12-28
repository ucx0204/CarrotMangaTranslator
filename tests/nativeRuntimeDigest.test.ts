import { createHash } from "node:crypto";
import {
  appendFile,
  lstat,
  mkdtemp,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNativeRuntimeDigest } from "../src/main/runtimeSupport/nativeRuntimeDigest";

const reads = vi.hoisted(() => ({
  buffers: new Set<Buffer>(),
  limit: Infinity,
  opened: 0,
  closed: 0,
  afterRead: undefined as (() => Promise<void>) | undefined,
}));

// Keep real file handles and force partial reads and races at exact boundaries.
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      reads.opened++;
      return {
        stat: () => handle.stat(),
        async read(buffer: Buffer, offset: number, length: number) {
          reads.buffers.add(buffer);
          const result = await handle.read(
            buffer,
            offset,
            Math.min(length, reads.limit),
            null,
          );
          const hook = reads.afterRead;
          reads.afterRead = undefined;
          await hook?.();
          return result;
        },
        async close() {
          await handle.close();
          reads.closed++;
        },
      };
    },
  };
});

let root: string;
let file: string;
const checksum = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "runtime-digest-"));
  file = join(root, "library");
  reads.buffers.clear();
  reads.limit = Infinity;
  reads.opened = 0;
  reads.closed = 0;
  reads.afterRead = undefined;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  expect(reads.closed).toBe(reads.opened);
});

it("matches whole-file checksums across zero, exact, partial and multi-buffer boundaries", async () => {
  const hash = createNativeRuntimeDigest();
  const size = 1024 * 1024;
  for (const length of [0, size - 1, size, size + 1, 2 * size + 17]) {
    const bytes = Buffer.alloc(length, 29);
    if (length) bytes[length - 1] = 177;
    await writeFile(file, bytes);
    expect(await hash(file, await lstat(file))).toBe(checksum(bytes));
  }
  expect(reads.buffers.size).toBe(1);
  expect([...reads.buffers][0].byteLength).toBe(size);
});

it("reads every byte after short reads without reusing a stale suffix", async () => {
  const bytes = Buffer.from("abcdefghijklmnopqrstuvwxyz");
  reads.limit = 5;
  await writeFile(file, bytes);
  expect(await createNativeRuntimeDigest()(file, await lstat(file))).toBe(
    checksum(bytes),
  );
});

it("keeps simultaneous checks of two files independent", async () => {
  const hash = createNativeRuntimeDigest();
  reads.limit = 3;
  const contents = [Buffer.alloc(63, 13), Buffer.alloc(58, 119)];
  const results = await Promise.all(
    contents.map(async (bytes, i) => {
      const path = file + i;
      await writeFile(path, bytes);
      return hash(path, await lstat(path));
    }),
  );
  expect(results).toEqual(contents.map(checksum));
});

it.each(["grow", "shrink", "replace", "read error", "abort"])(
  "rejects %s during a read and releases its handle",
  async (kind) => {
    const controller = new AbortController();
    const hash = createNativeRuntimeDigest(controller.signal);
    const bytes = Buffer.alloc(48, 7);
    await writeFile(file, bytes);
    reads.limit = 8;
    reads.afterRead = async () => {
      if (kind === "grow") await appendFile(file, Buffer.from([4]));
      if (kind === "shrink") await truncate(file, 8);
      if (kind === "replace") {
        await rename(file, file + ".old");
        await writeFile(file, bytes);
      }
      if (kind === "read error") throw new Error("I/O failure");
      if (kind === "abort") controller.abort(new Error("cancelled"));
    };
    const result = hash(file, await lstat(file));
    if (kind === "read error")
      await expect(result).rejects.toThrow("I/O failure");
    else if (kind === "abort")
      await expect(result).rejects.toThrow("cancelled");
    else await expect(result).rejects.toThrow(/변경/);
    expect(reads.opened).toBe(1);
  },
);

it("rejects an equal-sized replacement between the directory check and open", async () => {
  await writeFile(file, "abc");
  const metadata = await lstat(file);
  await rename(file, file + ".old");
  await writeFile(file, "abc");
  await expect(createNativeRuntimeDigest()(file, metadata)).rejects.toThrow(
    /변경/,
  );
  expect(reads.buffers.size).toBe(0);
});

it("rejects non-files and pre-aborted operations before opening a handle", async () => {
  const directory = await lstat(root);
  await expect(createNativeRuntimeDigest()(root, directory)).rejects.toThrow(
    /형식/,
  );
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await expect(
    createNativeRuntimeDigest(controller.signal)(root, directory),
  ).rejects.toThrow("cancelled");
  expect(reads.opened).toBe(0);
});
