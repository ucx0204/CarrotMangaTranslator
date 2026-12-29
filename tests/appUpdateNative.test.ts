import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AppUpdateDownload } from "../src/main/appUpdateDownload";

it("keeps a cancelled download from initializing an updater or exposing an installable path", async () => {
  const release = {
    version: "4.0.0",
    tag: "v4.0.0",
    name: "fixture.exe",
    baseUrl: "https://example.invalid/",
    url: "https://example.invalid/fixture.exe",
    size: 1,
    sha256: "0".repeat(64),
  };
  const download = new AppUpdateDownload(
    (error) => {
      throw error;
    },
    () => {
      throw new Error("Unexpected native updater initialization");
    },
  );
  const error = new Error("cancel before download");
  await expect(
    download.download(release, AbortSignal.abort(error), () => undefined),
  ).rejects.toBe(error);
  await expect(download.install(release)).rejects.toMatchObject({
    code: "install",
  });
});

it.skipIf(process.platform !== "win32")(
  "downloads with Electron, reuses verified cache after restart, replaces corruption and cancels without retry",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "carrot-updater-한글-"));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MGT_UPDATE_TEST_ROOT: root,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(
      require("electron") as string,
      [join(__dirname, "fixtures/appUpdateDownload.mjs")],
      { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    const timeout = setTimeout(() => child.kill(), 25_000);
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      expect(code, output).toBe(0);
      expect(
        JSON.parse(await readFile(join(root, "result.json"), "utf8")),
      ).toMatchObject({
        passed: true,
        downloadRequests: 3,
        cacheReuse: true,
        corruptCacheReplaced: true,
        cancellation: true,
      });
    } finally {
      clearTimeout(timeout);
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
