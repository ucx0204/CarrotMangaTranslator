import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ensureManagedKoharuRunner,
  KOHARU_RUNNER_DIRECTORY,
} from "../src/main/runtimeSupport/koharuRunner";

// Force only the sharing violation. Use real files, metadata and SHA-256 reads.
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, copyFile: vi.fn(fs.copyFile), open: vi.fn(fs.open) };
});

let runtimeDir: string;
let sourcePath: string;
let directory: string;
let target: string;
const executable =
  process.platform === "win32"
    ? "mgt-koharu-inpaint-runner.exe"
    : "mgt-koharu-inpaint-runner";
const busy = Object.assign(new Error("runner in use"), { code: "EBUSY" });

beforeEach(async () => {
  runtimeDir = await mkdtemp(join(tmpdir(), "koharu-runner-"));
  sourcePath = join(runtimeDir, "source");
  directory = join(runtimeDir, KOHARU_RUNNER_DIRECTORY);
  target = join(directory, executable);
  vi.stubEnv("MGT_KOHARU_RUNNER_EXE", sourcePath);
  await writeFile(sourcePath, "binary");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  await rm(runtimeDir, { recursive: true, force: true });
});

it("installs and refreshes the managed runner without hashing a successful copy", async () => {
  const install = () => ensureManagedKoharuRunner({ runtimeDir });
  expect(await install()).toEqual({ path: target, sourcePath });
  expect(await readFile(target, "utf8")).toBe("binary");
  await writeFile(sourcePath, "update");
  await install();
  expect(await readFile(target, "utf8")).toBe("update");
  expect(open).not.toHaveBeenCalled();
});

it("allows simultaneous launches to share an identical busy runner", async () => {
  await mkdir(directory);
  await writeFile(target, "binary");
  vi.mocked(copyFile).mockRejectedValue(busy);
  const install = () => ensureManagedKoharuRunner({ runtimeDir });
  const expected = { path: target, sourcePath };
  expect(await Promise.all([install(), install()])).toEqual([
    expected,
    expected,
  ]);
  expect(open).toHaveBeenCalledTimes(4);
});

it.each([
  "missing",
  "incomplete",
  "changed",
  "empty",
  "hard link",
  "read error",
])("preserves the original sharing violation for a %s runner", async (kind) => {
  await mkdir(directory);
  if (kind === "hard link") await link(sourcePath, target);
  if (kind === "incomplete") await writeFile(target, "bin");
  if (kind === "changed") await writeFile(target, "binard");
  if (kind === "empty") {
    await writeFile(sourcePath, "");
    await writeFile(target, "");
  }
  if (kind === "read error") {
    await writeFile(target, "binary");
    vi.mocked(open).mockRejectedValueOnce(new Error("read failed"));
  }
  vi.mocked(copyFile).mockRejectedValueOnce(busy);
  await expect(ensureManagedKoharuRunner({ runtimeDir })).rejects.toBe(busy);
});

it("does not accept an equal file through a redirected managed directory", async () => {
  const other = join(runtimeDir, "other");
  await mkdir(other);
  await writeFile(join(other, executable), "binary");
  await symlink(other, directory, "junction");
  try {
    vi.mocked(copyFile).mockRejectedValueOnce(busy);
    await expect(ensureManagedKoharuRunner({ runtimeDir })).rejects.toBe(busy);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await unlink(directory);
  }
});

it("leaves ordinary I/O failures intact even when the installed file matches", async () => {
  await mkdir(directory);
  await writeFile(target, "binary");
  const denied = Object.assign(new Error("access denied"), { code: "EACCES" });
  vi.mocked(copyFile).mockRejectedValueOnce(denied);
  await expect(ensureManagedKoharuRunner({ runtimeDir })).rejects.toBe(denied);
  expect(open).not.toHaveBeenCalled();
});

it("retains cancellation while verifying a busy runner", async () => {
  await mkdir(directory);
  await writeFile(target, "binary");
  const controller = new AbortController();
  vi.mocked(copyFile).mockImplementationOnce(async () => {
    controller.abort();
    throw busy;
  });
  await expect(
    ensureManagedKoharuRunner({ runtimeDir, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
});
