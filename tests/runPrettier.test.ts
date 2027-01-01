import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

type RunPrettierModule = {
  assertAuthoritativePaths(paths: string[]): string[];
  buildPathBatches(paths: string[], maximumCharacters?: number): string[][];
  collectPrettierInventory(options: {
    root: string;
    listFiles?: () => string[];
    getFileInfo?: () => Promise<{ ignored: boolean; inferredParser: string }>;
    lstat?: (path: string) => {
      isFile(): boolean;
      isSymbolicLink(): boolean;
    };
  }): Promise<string[]>;
  createPrettierCacheDescriptor(root: string): {
    cachePath: string;
    fingerprint: string;
    configurationPaths: string[];
  };
  isPersonalLocalFile(path: string): boolean;
  parseCliMode(args: string[]): "check" | "write";
  runPrettier(
    mode: "check" | "write",
    paths: string[],
    options: {
      root: string;
      cacheEnabled?: boolean;
      system?: { logicalCpuCount: number; freeMemory: number };
      maximumCharacters?: number;
      spawn?: (
        command: string,
        args: readonly string[],
      ) =>
        | { error?: Error; status: number | null }
        | Promise<{ status: number | null }>;
    },
  ): Promise<number>;
};

const runner = require("../scripts/run-prettier.cjs") as RunPrettierModule;
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("run-prettier inventory", () => {
  it("bounds simultaneous ignore-file reads and checks the last partial batch", async () => {
    const paths = Array.from({ length: 1025 }, (_, i) => `src/file-${i}.ts`);
    let active = 0;
    let peak = 0;
    const files = await runner.collectPrettierInventory({
      root: createGitRepository(),
      listFiles: () => paths,
      lstat: () => ({ isFile: () => true, isSymbolicLink: () => false }),
      getFileInfo: async () => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        return { ignored: false, inferredParser: "typescript" };
      },
    });
    expect(peak).toBeLessThanOrEqual(128);
    expect(files).toEqual([...paths].sort());
  });

  it("includes tracked and non-ignored untracked files only", async () => {
    const root = createGitRepository();
    write(root, ".gitignore", "scratch/\n");
    write(root, ".prettierignore", "docs/generated.md\n");
    write(root, "src/tracked.ts", "export const tracked=1\n");
    write(root, "tests/untracked.ts", "export const untracked=2\n");
    write(root, "docs/generated.md", "# generated\n");
    write(root, "scratch/ignored.ts", "export const ignored=3\n");
    write(root, ".claude/settings.local.json", '{"personal":true}\n');
    write(root, "notes.bin", "not a supported parser\n");
    execFileSync(
      "git",
      ["add", ".gitignore", ".prettierignore", "src/tracked.ts"],
      { cwd: root },
    );

    await expect(runner.collectPrettierInventory({ root })).resolves.toEqual([
      "src/tracked.ts",
      "tests/untracked.ts",
    ]);
  });

  it("fails closed for an eligible file in an unreviewed top-level directory", async () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");
    write(root, "src/tracked.ts", "export const tracked=1\n");
    write(root, "experiment/config.json", "{}\n");
    execFileSync("git", ["add", ".prettierignore", "src/tracked.ts"], {
      cwd: root,
    });

    await expect(runner.collectPrettierInventory({ root })).rejects.toThrow(
      /unreviewed top-level directories:[\s\S]*- experiment/,
    );
  });

  it("fails closed for a dangling worktree symbolic link", async () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");

    await expect(
      runner.collectPrettierInventory({
        root,
        listFiles: () => ["src/linked.ts"],
        lstat: (path) => ({
          isFile: () => false,
          isSymbolicLink: () => path.endsWith("linked.ts"),
        }),
      }),
    ).rejects.toThrow(/refuses symbolic links: src\/linked\.ts/);
  });

  it("fails closed instead of traversing an ancestor junction", async () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");

    await expect(
      runner.collectPrettierInventory({
        root,
        listFiles: () => ["src/linked.ts"],
        lstat: (path) => ({
          isFile: () => path.endsWith("linked.ts"),
          isSymbolicLink: () => path.endsWith("src"),
        }),
      }),
    ).rejects.toThrow(/refuses symbolic links: src\/linked\.ts/);
  });

  it("checks and writes both tracked and non-ignored untracked files", async () => {
    const root = createGitRepository();
    write(root, ".gitignore", "scratch/\n");
    write(root, ".prettierignore", "");
    write(root, "src/tracked.ts", "export const tracked={a:1,b:2}\n");
    write(root, "tests/untracked.ts", "export const untracked = 2;\n");
    execFileSync(
      "git",
      ["add", ".gitignore", ".prettierignore", "src/tracked.ts"],
      { cwd: root },
    );
    const inventory = await runner.collectPrettierInventory({ root });

    expect(await runner.runPrettier("check", inventory, { root })).toBe(1);
    expect(await runner.runPrettier("check", inventory, { root })).toBe(1);
    expect(await runner.runPrettier("write", inventory, { root })).toBe(0);
    expect(await runner.runPrettier("check", inventory, { root })).toBe(0);

    write(root, "tests/untracked.ts", "export const untracked={a:1,b:2}\n");
    expect(await runner.runPrettier("check", inventory, { root })).toBe(1);
  });

  it("retains root files while enforcing reviewed directory ownership", () => {
    expect(
      runner.assertAuthoritativePaths([
        "package.json",
        "src/main/index.ts",
        "third_party/fonts/manifest.json",
      ]),
    ).toEqual([
      "package.json",
      "src/main/index.ts",
      "third_party/fonts/manifest.json",
    ]);
    expect(() =>
      runner.assertAuthoritativePaths(["private/config.json"]),
    ).toThrow(/- private/);
  });

  it("explicitly recognizes machine-local Claude settings", () => {
    expect(runner.isPersonalLocalFile(".claude/settings.local.json")).toBe(
      true,
    );
    expect(runner.isPersonalLocalFile(".claude/settings.json")).toBe(false);
  });
});

describe("run-prettier command contract", () => {
  it("accepts exactly one write or check mode", () => {
    expect(runner.parseCliMode(["--check"])).toBe("check");
    expect(runner.parseCliMode(["--write"])).toBe("write");
    expect(() => runner.parseCliMode([])).toThrow(/--check\|--write/);
    expect(() => runner.parseCliMode(["--check", "--write"])).toThrow(
      /--check\|--write/,
    );
  });

  it("batches exact paths below a conservative command-line budget", () => {
    expect(
      runner.buildPathBatches(["src/a.ts", "src/b.ts", "tests/c.ts"], 20),
    ).toEqual([["src/a.ts"], ["src/b.ts"], ["tests/c.ts"]]);
  });

  it.each([
    ["check", 16, 16, 3],
    ["check", 3, 16, 2],
    ["check", 16, 3, 1],
    ["write", 16, 16, 1],
  ] as const)(
    "keeps every %s batch ordered within %i CPUs and %i GiB",
    async (mode, logicalCpuCount, gib, expected) => {
      const root = mkdtempSync(join(tmpdir(), "prettier-batches-"));
      temporaryDirectories.push(root);
      const paths = [
        "src/a.ts",
        "src/b.ts",
        "src/c.ts",
        "src/d.ts",
        "src/e.ts",
      ];
      for (const path of paths) write(root, path, "export {};\n");
      const seen: string[] = [];
      let active = 0,
        peak = 0;
      const code = await runner.runPrettier(mode, paths, {
        root,
        cacheEnabled: false,
        maximumCharacters: 12,
        system: { logicalCpuCount, freeMemory: gib * 1024 ** 3 },
        spawn: async (_command, args) => {
          seen.push(...args.slice(args.indexOf("--") + 1));
          peak = Math.max(peak, ++active);
          await new Promise<void>((resolve) => setImmediate(resolve));
          active--;
          return { status: 0 };
        },
      });
      expect(code).toBe(0);
      expect(peak).toBe(expected);
      expect(active).toBe(0);
      expect(seen).toEqual(paths);
    },
  );

  it("collects every failure and caches only successful unchanged bytes", async () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
    for (const path of paths) write(root, path, "export {};\n");
    const options = {
      root,
      cacheEnabled: true,
      maximumCharacters: 8,
      system: { logicalCpuCount: 8, freeMemory: 16 * 1024 ** 3 },
    };
    const seen: string[] = [];
    expect(
      await runner.runPrettier("check", paths, {
        ...options,
        spawn: async (_command, args) => {
          const name = args[args.length - 1];
          seen.push(name);
          if (name === "c.ts")
            write(root, name, "export const changed = true;\n");
          await new Promise<void>((resolve) => setImmediate(resolve));
          return { status: name === "a.ts" ? 1 : name === "d.ts" ? null : 0 };
        },
      }),
    ).toBe(1);
    expect(seen).toEqual(paths);
    const retried: string[] = [];
    expect(
      await runner.runPrettier("check", paths, {
        ...options,
        spawn: (_command, args) => {
          retried.push(...args.slice(args.indexOf("--") + 1));
          return { status: 0 };
        },
      }),
    ).toBe(0);
    expect(retried).toEqual(["a.ts", "c.ts", "d.ts"]);
  });

  it("waits for in-flight children when a process fails to start", async () => {
    const root = mkdtempSync(join(tmpdir(), "prettier-child-"));
    temporaryDirectories.push(root);
    write(root, "b.ts", "export {};\n");
    let finished = false;
    await expect(
      runner.runPrettier("check", ["a.ts", "b.ts"], {
        root,
        cacheEnabled: false,
        maximumCharacters: 8,
        system: { logicalCpuCount: 8, freeMemory: 16 * 1024 ** 3 },
        spawn: async (_command, args) => {
          if (args.includes("a.ts")) throw new Error("launch failed");
          await new Promise<void>((resolve) => setImmediate(resolve));
          finished = true;
          return { status: 0 };
        },
      }),
    ).rejects.toThrow("launch failed");
    expect(finished).toBe(true);
  });

  it("uses a verified content cache and allows a real cold run", async () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");
    write(root, "src/a.ts", "export const value = 1;\n");
    const calls: string[][] = [];
    const spawn = (_command: string, args: readonly string[]) => {
      calls.push([...args]);
      return { status: 0 };
    };

    expect(
      await runner.runPrettier("check", ["src/a.ts"], {
        root,
        spawn,
        cacheEnabled: true,
      }),
    ).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--check");
    expect(calls[0]).not.toContain("--cache");

    expect(
      await runner.runPrettier("check", ["src/a.ts"], {
        root,
        spawn,
        cacheEnabled: true,
      }),
    ).toBe(0);
    expect(calls).toHaveLength(1);

    const originalTimestamps = statSync(join(root, "src/a.ts"));
    write(root, "src/a.ts", "export const value = 2;\n");
    utimesSync(
      join(root, "src/a.ts"),
      originalTimestamps.atime,
      originalTimestamps.mtime,
    );
    expect(
      await runner.runPrettier("check", ["src/a.ts"], {
        root,
        spawn,
        cacheEnabled: true,
      }),
    ).toBe(0);
    expect(calls).toHaveLength(2);

    expect(
      await runner.runPrettier("check", ["src/a.ts"], {
        root,
        spawn,
        cacheEnabled: false,
      }),
    ).toBe(0);
    expect(calls).toHaveLength(3);
  });

  it("invalidates the namespace for configuration and toolchain drift", () => {
    const root = createGitRepository();
    write(root, ".prettierignore", "");
    write(root, "package.json", '{"prettier":{"tabWidth":2}}\n');
    write(root, "package-lock.json", '{"lockfileVersion":3}\n');
    write(root, "src/input.ts", "export const value = 1;\n");
    execFileSync("git", ["add", "."], { cwd: root });

    const initial = runner.createPrettierCacheDescriptor(root);
    write(root, "src/input.ts", "export const value = 2;\n");
    expect(runner.createPrettierCacheDescriptor(root).fingerprint).toBe(
      initial.fingerprint,
    );

    write(root, "package-lock.json", '{"lockfileVersion":3,"changed":true}\n');
    expect(runner.createPrettierCacheDescriptor(root).fingerprint).not.toBe(
      initial.fingerprint,
    );
  });
});

function createGitRepository(): string {
  const root = mkdtempSync(join(tmpdir(), "manga-prettier-test-"));
  temporaryDirectories.push(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  return root;
}

function write(root: string, relativePath: string, contents: string): void {
  const target = join(root, relativePath);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, contents, "utf8");
}
