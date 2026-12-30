import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs: string[] = [];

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

describe("library transaction path safety", () => {
  it.each([
    "",
    ".",
    "..",
    "../outside",
    "foo/../bar",
    "/absolute",
    "C:\\outside",
    "\\\\server\\share",
    "double//slash",
    "nul\u0000path",
  ])("rejects unsafe canonical path %j", async (value) => {
    const { paths } = await loadStandaloneModules();
    expect(() => paths.validateCanonicalRelativePath(value)).toThrow();
  });

  it("rejects .transactions targets, duplicate targets, and ancestor overlaps", async () => {
    const root = await createTempLibrary();
    const { transaction, paths } = await loadModules(root);
    expect(() =>
      paths.resolveLibraryRelativePath(root, ".transactions/active/x"),
    ).toThrow(/\.transactions/);

    await expect(
      transaction.runLibraryTransaction("duplicate-target", async (tx) => {
        await tx.stageJsonReplacement(join(root, "same.json"), { value: 1 });
        await tx.stageJsonReplacement(join(root, "same.json"), { value: 2 });
      }),
    ).rejects.toThrow(/중복되거나 서로 겹칩니다/);

    await expect(
      transaction.runLibraryTransaction("overlap-target", async (tx) => {
        await tx.createPublishedDirectory(join(root, "works", "work-a"));
        await tx.stageJsonReplacement(
          join(root, "works", "work-a", "work.json"),
          { value: 1 },
        );
      }),
    ).rejects.toThrow(/중복되거나 서로 겹칩니다/);
  });

  it("uses canonical segment boundaries for persisted receipts without reordering valid steps", async () => {
    const { validateLibraryTransactionJournalPaths } =
      await import("../src/main/libraryStore/libraryTransactionPaths");
    const { LibraryTransactionJournalSchema } =
      await import("../src/main/libraryStore/libraryTransactionSchema");
    const plan = (targets: string[]) =>
      LibraryTransactionJournalSchema.parse({
        schemaVersion: 1,
        id: "3bd57118-d59e-43fc-a929-39a79937b452",
        kind: "path-order",
        createdAt: new Date().toISOString(),
        sealed: true,
        steps: targets.map((target, index) => ({
          kind: "retire-path",
          target,
          trash: "trash/" + index,
          pathType: "file",
          required: true,
        })),
      });
    const siblings = ["그림/10", "그림-1", "그림/1", "그림.1"];
    const valid = plan(siblings);
    validateLibraryTransactionJournalPaths(valid);
    expect(valid.steps.map((step) => step.target)).toEqual(siblings);
    for (const targets of [
      [...siblings, "그림"],
      ["그림", ...siblings],
      [...siblings, siblings[0]],
    ]) {
      expect(() =>
        validateLibraryTransactionJournalPaths(plan(targets)),
      ).toThrow(/중복되거나 서로 겹칩니다/);
    }
  });

  it.each(["target", "backup"])(
    "stops restart recovery until a linked %s parent is safe again",
    async (kind) => {
      const root = await createTempLibrary();
      const live = join(root, "works", "chapter.json");
      await writeFile(live, "before");
      const { transaction } = await loadModules(root);
      const restore = transaction.setLibraryTransactionCrashInjectorForTests(
        (point) => {
          if (point === "after-replace-step")
            throw new transaction.SimulatedLibraryTransactionCrash(point);
        },
      );
      try {
        await expect(
          transaction.runLibraryTransaction("recover-link", async (tx) => {
            await tx.stageBytesReplacement(live, Buffer.from("after"));
          }),
        ).rejects.toBeInstanceOf(transaction.SimulatedLibraryTransactionCrash);
      } finally {
        restore();
      }
      const active = join(root, ".transactions", "active");
      const [id] = await readdir(active);
      const blocked =
        kind === "target" ? dirname(live) : join(active, id, "backups");
      await simulateLinkedParent(blocked);
      try {
        const cold = await loadModules(root);
        await expect(
          cold.recovery.recoverLibraryTransactions(),
        ).rejects.toThrow(/transaction 복구에 실패했습니다/);
        expect(await readFile(live, "utf8")).toBe("after");
        expect(await readdir(active)).toEqual([id]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
      const repaired = await loadModules(root);
      expect(
        await repaired.recovery.recoverLibraryTransactions(),
      ).toMatchObject({ activeRolledBack: 1 });
      expect(await readFile(live, "utf8")).toBe("before");
      expect(await readdir(active)).toEqual([]);
    },
  );

  it("leaves a committed publication and its receipt intact while the parent reports a link", async () => {
    const root = await createTempLibrary();
    const target = join(root, "works", "published");
    const { transaction } = await loadModules(root);
    const restore = transaction.setLibraryTransactionCrashInjectorForTests(
      (point) => {
        if (point === "after-commit-point")
          throw new transaction.SimulatedLibraryTransactionCrash(point);
      },
    );
    try {
      await expect(
        transaction.runLibraryTransaction("recover-publication", async (tx) => {
          await tx.createPublishedDirectory(target);
        }),
      ).rejects.toBeInstanceOf(transaction.SimulatedLibraryTransactionCrash);
    } finally {
      restore();
    }
    const marker = join(target, transaction.TRANSACTION_OWNER_MARKER);
    const original = await readFile(marker);
    const committed = join(root, ".transactions", "committed");
    await simulateLinkedParent(dirname(target));
    try {
      const cold = await loadModules(root);
      expect(await cold.recovery.recoverLibraryTransactions()).toMatchObject({
        committedCleanupWarnings: 1,
        committedCleaned: 0,
      });
      expect(await readFile(marker)).toEqual(original);
      expect(await readdir(committed)).toHaveLength(1);
    } finally {
      vi.doUnmock("node:fs/promises");
    }
    const repaired = await loadModules(root);
    expect(await repaired.recovery.recoverLibraryTransactions()).toMatchObject({
      committedCleaned: 1,
    });
    expect(await readdir(target)).toEqual([]);
    expect(await readdir(committed)).toEqual([]);
  });

  it("preserves unexpected external content and leaves the active receipt when recovery sees a hash conflict", async () => {
    const root = await createTempLibrary();
    const target = join(root, "target.json");
    await writeFile(target, "old", "utf8");
    const { transaction, recovery } = await loadModules(root);
    const restoreInjector =
      transaction.setLibraryTransactionCrashInjectorForTests((point) => {
        if (point === "after-replace-step") {
          throw new transaction.SimulatedLibraryTransactionCrash(point);
        }
      });
    try {
      await expect(
        transaction.runLibraryTransaction("recovery-conflict", async (tx) => {
          await tx.stageJsonReplacement(target, { value: "new" });
        }),
      ).rejects.toBeInstanceOf(transaction.SimulatedLibraryTransactionCrash);
    } finally {
      restoreInjector();
    }

    await writeFile(target, "external", "utf8");
    await expect(recovery.recoverLibraryTransactions()).rejects.toThrow(
      /transaction 복구에 실패했습니다/,
    );
    expect(await readFile(target, "utf8")).toBe("external");
    expect(await readdir(join(root, ".transactions", "active"))).toHaveLength(
      1,
    );
  });

  it("rejects a metadata symlink without modifying its outside sentinel", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await createTempLibrary();
    const outsideRoot = await mkdtemp(join(tmpdir(), "library-path-sentinel-"));
    tempDirs.push(outsideRoot);
    const sentinel = join(outsideRoot, "sentinel.json");
    const target = join(root, "linked.json");
    await writeFile(sentinel, "outside", "utf8");
    await symlink(sentinel, target, "file");
    const { transaction } = await loadModules(root);

    await expect(
      transaction.runLibraryTransaction("symlink-target", async (tx) => {
        await tx.stageJsonReplacement(target, { value: "new" });
      }),
    ).rejects.toThrow(/symlink/);
    expect(await readFile(sentinel, "utf8")).toBe("outside");
  });

  it("fails startup recovery if the transaction root itself is a symlink", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await createTempLibrary();
    const outsideRoot = await mkdtemp(join(tmpdir(), "library-tx-root-"));
    tempDirs.push(outsideRoot);
    const transactions = join(root, ".transactions");
    await mkdir(dirname(transactions), { recursive: true });
    await symlink(outsideRoot, transactions, "dir");
    const { recovery } = await loadModules(root);

    await expect(recovery.recoverLibraryTransactions()).rejects.toThrow(
      /transaction recovery path가 directory가 아닙니다/,
    );
  });
});

async function simulateLinkedParent(blocked: string) {
  // Report a changed link state on every platform without creating a junction.
  const fs =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.doMock("node:fs/promises", () => ({
    ...fs,
    lstat: async (path: string) => {
      const info = await fs.lstat(path);
      if (path === blocked) info.isSymbolicLink = () => true;
      return info;
    },
  }));
}

async function createTempLibrary(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "library-path-safety-"));
  tempDirs.push(root);
  await mkdir(join(root, "works"), { recursive: true });
  return root;
}

async function loadStandaloneModules() {
  vi.resetModules();
  const paths =
    await import("../src/main/libraryStore/libraryTransactionPaths");
  return { paths };
}

async function loadModules(root: string) {
  vi.resetModules();
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({
      libraryDir: root,
      logFile: join(root, "app.log"),
    }),
  }));
  // Resolve the queued mock before concurrent imports traverse its dependents.
  expect((await import("../src/main/appPaths")).getAppPaths().libraryDir).toBe(
    root,
  );
  const [transaction, recovery, paths] = await Promise.all([
    import("../src/main/libraryStore/libraryTransaction"),
    import("../src/main/libraryStore/libraryTransactionRecovery"),
    import("../src/main/libraryStore/libraryTransactionPaths"),
  ]);
  return { transaction, recovery, paths };
}
