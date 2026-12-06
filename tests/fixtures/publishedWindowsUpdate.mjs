import { app } from "electron";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [resourcePath, cachePath, from, to] = process.argv.slice(-4);
const resources = resolve(resourcePath);
const cache = resolve(cachePath);
const load = createRequire(join(resources, "app.asar", "package.json"));
const { AppUpdateDownload } = load("./out/main/appUpdateDownload.js");
const { AppUpdateWindows } = load("./out/main/appUpdateWindows.js");
const { findAppUpdate } = load("./out/main/application/appUpdateRelease.js");
const { ElectronHttpExecutor } = load(
  "electron-updater/out/electronHttpExecutor",
);

app.disableHardwareAcceleration();
app.setPath("userData", cache);
app
  .whenReady()
  .then(async () => {
    assert.equal(load("./package.json").version, from);
    const signal = AbortSignal.timeout(5 * 60_000);
    const release = await findAppUpdate(from, "windows", signal);
    assert.equal(release?.version, to);
    let downloaded;
    // Exercise the installed client's code, configuration, HTTPS transport and
    // integrity checks. Keep the cache and any process lifecycle in the fixture.
    const adapter = {
      version: from,
      name: "CarrotMangaTranslator",
      isPackaged: true,
      appUpdateConfigPath: join(resources, "app-update.yml"),
      userDataPath: cache,
      baseCachePath: cache,
      whenReady: () => Promise.resolve(),
      onQuit: () => {},
      quit: () => assert.fail("Unexpected quit during download"),
      relaunch: () => assert.fail("Unexpected relaunch during download"),
    };
    const downloader = new AppUpdateDownload(
      (error) => console.error(error),
      (url) => {
        const updater = new AppUpdateWindows(null, adapter);
        updater.httpExecutor = new ElectronHttpExecutor();
        updater.setFeedURL({ provider: "generic", url });
        updater.on("update-downloaded", (event) => {
          downloaded = event.downloadedFile;
        });
        return updater;
      },
    );
    await downloader.download(release, signal, () => {});
    assert.ok(downloaded, "Missing verified installer");
    await writeFile(
      join(cache, "receipt.json"),
      JSON.stringify({
        from,
        to,
        path: downloaded,
        bytes: release.size,
        sha256: release.sha256,
      }),
    );
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
