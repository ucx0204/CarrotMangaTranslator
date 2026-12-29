import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { mcpAppEnvironment } from "./mcpAppEnvironment.fixture";

vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
}));

let profile: Awaited<ReturnType<typeof mcpAppEnvironment>>;
let cleanupStartupFiles: typeof import("../src/main/appMaintenance").cleanupStartupFiles;
let fs: typeof import("node:fs/promises");
beforeAll(async () => {
  profile = await mcpAppEnvironment();
  fs = await import("node:fs/promises");
  ({ cleanupStartupFiles } = await import("../src/main/appMaintenance"));
  const { getAppPaths } = await import("../src/main/appPaths");
  expect(getAppPaths().logsDir).toBe(resolve(profile.root, "logs"));
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await profile.close();
});

function scratchRoot() {
  const path = mkdtempSync(join(profile.root, "temp-"));
  for (const key of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(key, path);
  expect(tmpdir()).toBe(path);
  return path;
}

it("continues legacy log cleanup without deleting unreadable layout or library files", async () => {
  const scratch = scratchRoot();
  const job = mkdtempSync(join(scratch, "mgt-layout-v2-2147483647-"));
  writeFileSync(
    join(job, ".layout-owner"),
    JSON.stringify({
      host: hostname(),
      name: basename(job),
      uid: process.getuid?.(),
    }),
  );
  writeFileSync(join(job, "0.bin"), "interrupted");
  const log = join(profile.root, "logs", "runtime");
  const library = join(profile.root, "library");
  mkdirSync(log, { recursive: true });
  mkdirSync(library);
  writeFileSync(join(log, "model.log"), "old");
  writeFileSync(join(profile.root, "logs", "app.log"), "current");
  writeFileSync(join(library, "0.bin"), "original");
  const failure = Object.assign(new Error("access denied"), { code: "EACCES" });
  vi.spyOn(fs, "readFile").mockRejectedValueOnce(failure);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await cleanupStartupFiles();
  expect(warn).toHaveBeenCalledWith(expect.any(String), failure);
  expect(existsSync(log)).toBe(false);
  expect(readFileSync(join(job, "0.bin"), "utf8")).toBe("interrupted");
  await cleanupStartupFiles();
  expect(existsSync(job)).toBe(false);
  expect(readFileSync(join(profile.root, "logs", "app.log"), "utf8")).toBe(
    "current",
  );
  expect(readFileSync(join(library, "0.bin"), "utf8")).toBe("original");
});

it("keeps maintenance available after a missing temporary drive or invalid owner marker", async () => {
  const scratch = scratchRoot();
  const job = mkdtempSync(join(scratch, "mgt-layout-v2-2147483647-"));
  mkdirSync(join(job, ".layout-owner"));
  const failure = Object.assign(new Error("drive not mounted"), {
    code: "ENOENT",
  });
  vi.spyOn(fs, "opendir").mockRejectedValueOnce(failure);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await cleanupStartupFiles();
  expect(warn).toHaveBeenCalledWith(expect.any(String), failure);
  await cleanupStartupFiles();
  expect(readdirSync(job)).toEqual([".layout-owner"]);
  expect(warn).toHaveBeenCalledTimes(1);
});

it("rolls back a scratch folder when the owner marker cannot be committed and allows a fresh write", async () => {
  const scratch = scratchRoot();
  const { LayoutDetectionFiles } =
    await import("../src/main/bubbleLayout/preparedLayoutDetections");
  const store = new LayoutDetectionFiles();
  const signal = new AbortController().signal;
  const failure = Object.assign(new Error("disk full"), { code: "ENOSPC" });
  vi.spyOn(fs, "writeFile").mockRejectedValueOnce(failure);
  try {
    await expect(store.write("page", Buffer.of(1), signal)).rejects.toBe(
      failure,
    );
    expect(readdirSync(scratch)).toEqual([]);
    await store.write("page", Buffer.of(2), signal);
    expect(await store.take("page", signal)).toEqual(Buffer.of(2));
  } finally {
    await store.dispose();
  }
  expect(readdirSync(scratch)).toEqual([]);
});
